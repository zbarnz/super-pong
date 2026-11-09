import { describe, expect, it } from 'vitest';
import {
	createMatch,
	MAX_BALLS,
	paddlesFor,
	pickWeighted,
	POWERUP_KINDS,
	tick,
	usePowerup,
	worldSides,
	type MatchEvent,
	type MatchState
} from '../src';
import { DT, run, simulate } from './helpers';

const length = (p: { a: { x: number; y: number }; b: { x: number; y: number } }) => Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);

function match(players = 4, lives?: number, ai = false): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id, ai })), seed: 6, powerups: { enabled: false }, config: { lives } });
}

function give(state: MatchState, id: number, kind: 'extraBall' | 'growPaddle' | 'shrinkOpponents') {
	state.players.get(id)!.held = { kind, heldFor: 0 };
	return usePowerup(state, id);
}

/** Aim a ball straight at the middle of `id`'s goal from just in front, with their paddle moved aside. */
function aimAtGoal(state: MatchState, ball: { x: number; y: number; vx: number; vy: number }, id: number) {
	const i = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === id);
	const side = worldSides(state.shape)[i];
	state.players.get(id)!.paddle.offset = 1;
	Object.assign(ball, {
		x: side.mid.x - side.tangent.x * side.length * 0.3 + side.normal.x * 0.12,
		y: side.mid.y - side.tangent.y * side.length * 0.3 + side.normal.y * 0.12,
		vx: -side.normal.x,
		vy: -side.normal.y
	});
}

describe('Extra Ball', () => {
	it('splits off the original ball and heads the opposite way, credited to the user', () => {
		const state = match();
		run(state, state.config.serveDelay + 0.3);
		const before = { ...state.ball };
		expect(give(state, 2, 'extraBall')).toEqual([{ type: 'powerupUsed', player: 2, kind: 'extraBall' }]);
		expect(state.extraBalls).toHaveLength(1);
		const extra = state.extraBalls[0];
		expect(extra.x).toBe(before.x);
		expect(extra.y).toBe(before.y);
		expect(extra.vx).toBe(-before.vx);
		expect(extra.vy).toBe(-before.vy);
		expect(extra.lastTouch).toBe(2);
		run(state, 0.3);
		expect(Math.hypot(extra.x - state.ball.x, extra.y - state.ball.y)).toBeGreaterThan(0.4); // flying apart
	});

	it('waits in your slot while there is no ball in play, and stops at the ball limit', () => {
		const state = match();
		expect(give(state, 0, 'extraBall')).toEqual([]); // still waiting to serve
		expect(state.players.get(0)!.held?.kind).toBe('extraBall');
		run(state, state.config.serveDelay + 0.1);
		for (let i = 0; i < MAX_BALLS + 2; i++) give(state, i % 4, 'extraBall');
		expect(1 + state.extraBalls.length).toBe(MAX_BALLS);
	});

	it('an extra ball scoring counts against that goal and leaves play; the rally goes on', () => {
		const state = match();
		run(state, state.config.serveDelay + 0.1);
		give(state, 1, 'extraBall');
		aimAtGoal(state, state.extraBalls[0], 3);
		const events: MatchEvent[] = [];
		for (let i = 0; i < 30 && !events.some((e) => e.type === 'goal'); i++) events.push(...tick(state, DT));
		expect(events).toContainEqual({ type: 'goal', against: 3, lastTouch: 1 });
		expect(state.players.get(3)!.conceded).toBe(1);
		expect(state.extraBalls).toEqual([]);
		expect(state.ballLive).toBe(true); // the original is still in play
	});

	it('if the original scores first, an extra ball takes over and the rally goes on', () => {
		const state = match();
		run(state, state.config.serveDelay + 0.1);
		give(state, 1, 'extraBall');
		const extraId = state.extraBalls[0].id;
		aimAtGoal(state, state.ball, 3);
		state.lastTouch = 0;
		const events: MatchEvent[] = [];
		for (let i = 0; i < 30 && !events.some((e) => e.type === 'goal'); i++) events.push(...tick(state, DT));
		expect(events).toContainEqual({ type: 'goal', against: 3, lastTouch: 0 });
		expect(state.ballLive).toBe(true);
		expect(state.extraBalls.find((b) => b.id === extraId)).toBeUndefined();
		expect(state.lastTouch).toBe(1); // the promoted ball keeps its own last touch
	});

	it('with lives on, an extra ball goal knocks the player out and the next rally has one ball', () => {
		const state = match(4, 1);
		run(state, state.config.serveDelay + 0.1);
		give(state, 1, 'extraBall');
		give(state, 2, 'extraBall');
		aimAtGoal(state, state.extraBalls[0], 3);
		const events: MatchEvent[] = [];
		for (let i = 0; i < 30 && !events.some((e) => e.type === 'goal'); i++) events.push(...tick(state, DT));
		expect(events).toContainEqual({ type: 'knockedOut', player: 3 });
		expect(state.extraBalls).toEqual([]);
	});

	it('an extra ball collects bubbles for whoever last touched it', () => {
		const state = match();
		run(state, state.config.serveDelay + 0.1);
		give(state, 2, 'extraBall');
		const extra = state.extraBalls[0];
		Object.assign(extra, { x: -0.2, y: 0.3, vx: 1, vy: 0 });
		state.powerups.bubbles.push({ id: 99, kind: 'growPaddle', x: 0, y: 0.3, age: 0 });
		state.lastTouch = 0;
		run(state, 0.4);
		expect(state.players.get(2)!.held?.kind).toBe('growPaddle');
		expect(state.players.get(0)!.held).toBeUndefined();
	});

	it('bots defend against the ball that will reach them first', () => {
		const state = match(4, undefined, true);
		run(state, state.config.serveDelay + 0.1);
		give(state, 0, 'extraBall');
		const i = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === 2);
		const side = worldSides(state.shape)[i];
		// Main ball heading away from bot 2; the extra heading for the far end of its goal.
		Object.assign(state.ball, { x: 0, y: 0, vx: side.normal.x, vy: side.normal.y });
		const target = { x: side.mid.x + side.tangent.x * side.length * 0.3, y: side.mid.y + side.tangent.y * side.length * 0.3 };
		Object.assign(state.extraBalls[0], { x: target.x + side.normal.x * 0.6, y: target.y + side.normal.y * 0.6, vx: -side.normal.x * 0.85, vy: -side.normal.y * 0.85 });
		state.players.get(2)!.aim = 0;
		run(state, 0.4);
		const paddle = paddlesFor(state, state.arena.sides)[i]!;
		const along = (paddle.center.x - side.mid.x) * side.tangent.x + (paddle.center.y - side.mid.y) * side.tangent.y;
		expect(along).toBeGreaterThan(0.1); // moved toward where the extra ball is coming in
	});

	it('spawns half as often as a normal powerup', () => {
		const counts = new Map<string, number>();
		const n = 20000;
		for (let k = 0; k < n; k++) {
			const kind = pickWeighted(POWERUP_KINDS, (k + 0.5) / n);
			counts.set(kind, (counts.get(kind) ?? 0) + 1);
		}
		const normal = counts.get('shrinkOpponents')!;
		expect(counts.get('extraBall')! / normal).toBeCloseTo(0.5, 2);
		for (const k of POWERUP_KINDS) if (k !== 'extraBall') expect(counts.get(k)! / normal).toBeCloseTo(1, 2);
	});
});

describe('Grow Paddle', () => {
	it("makes the user's paddle longer for its duration, and stacks with Shrink Opponents", () => {
		const state = match();
		const lengths = () => paddlesFor(state, state.arena.sides).map((p) => length(p!));
		const before = lengths();
		give(state, 1, 'growPaddle');
		run(state, 1);
		const grown = lengths();
		expect(grown[1]).toBeCloseTo(before[1] * 1.6, 6);
		for (const i of [0, 2, 3]) expect(grown[i]).toBeCloseTo(before[i], 9);

		give(state, 2, 'shrinkOpponents');
		run(state, 1);
		expect(lengths()[1]).toBeCloseTo(before[1] * 1.6 * 0.55, 6);

		run(state, 10);
		lengths().forEach((l, i) => expect(l).toBeCloseTo(before[i], 9));
	});

	it('using it again while yours is still going refreshes it instead of doubling up', () => {
		const state = match();
		const before = length(paddlesFor(state, state.arena.sides)[1]!);
		give(state, 1, 'growPaddle');
		run(state, 6);
		give(state, 1, 'growPaddle');
		run(state, 1);
		expect(length(paddlesFor(state, state.arena.sides)[1]!)).toBeCloseTo(before * 1.6, 6); // not 2.56x
		run(state, 5); // 12s after the first use: still going, thanks to the refresh
		expect(length(paddlesFor(state, state.arena.sides)[1]!)).toBeCloseTo(before * 1.6, 6);
	});
});

describe.each([2, 4, 8])('%i-player match where every powerup is Extra Ball', (n) => {
	const stats = simulate(n, 6 * 60, 30 + n, { powerups: { kinds: ['extraBall'], spawnEvery: [1, 2], botUseDelay: [0.2, 0.5] } });
	it('several balls end up in play, and none escape, go NaN, get trapped or change speed', () => {
		expect(stats.mostBalls).toBeGreaterThanOrEqual(3);
		expect(stats.escapes).toBe(0);
		expect(stats.nans).toBe(0);
		expect(stats.speedError).toBeLessThan(1e-9);
		expect(stats.worstHitRate).toBeLessThan(6);
		expect(stats.goals).toBeGreaterThan(0);
	});
});
