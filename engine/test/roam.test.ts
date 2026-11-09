import { describe, expect, it } from 'vitest';
import {
	createMatch,
	depthOf,
	eliminate,
	goalIndex,
	paddlesFor,
	roamContextFor,
	roamValid,
	setInput,
	stepBall,
	tick,
	usePowerup,
	worldSides,
	type LaneInput,
	type MatchEvent,
	type MatchState
} from '../src';
import { aiMatch, DT, run } from './helpers';

function match(players = 4): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id })), seed: 9, powerups: { enabled: false } });
}

function roam(state: MatchState, id: number, duration = 30) {
	state.players.get(id)!.held = { kind: 'freeRoam', heldFor: 0 };
	usePowerup(state, id);
	state.powerups.effects.at(-1)!.duration = duration;
}

/** Hold some controls for `seconds`. */
function hold(state: MatchState, id: number, seconds: number, lane: LaneInput, depth: LaneInput, turn: LaneInput = 0) {
	setInput(state, id, lane, depth, turn);
	run(state, seconds);
	setInput(state, id, 0, 0, 0);
}

const pose = (state: MatchState, id: number) => state.players.get(id)!.paddle;

describe('Free Roam: moving anywhere', () => {
	it('can cross the whole arena, stopping short of the enemy goal opposite', () => {
		const state = match(4);
		roam(state, 0);
		hold(state, 0, 4, 0, 1);
		const side = worldSides(state.shape)[0];
		const opposite = worldSides(state.shape)[2];
		const p = paddlesFor(state, state.arena.sides)[0]!;
		// Square: the opposite goal is ~1.41 away. It gets all the way across to that goal's zone.
		expect(pose(state, 0).depth).toBeGreaterThan(1.1);
		expect(Math.min(depthOf(opposite, p.a), depthOf(opposite, p.b))).toBeGreaterThanOrEqual(state.tuning.roamEnemyZone - 1e-9);
		expect(Math.min(depthOf(opposite, p.a), depthOf(opposite, p.b))).toBeLessThan(state.tuning.roamEnemyZone + 0.03);
		expect(depthOf(side, p.center)).toBeCloseTo(pose(state, 0).depth, 9);
	});

	it('depth controls do nothing without Free Roam', () => {
		const state = match(4);
		hold(state, 0, 1, 0, 1, 1);
		expect(pose(state, 0).depth).toBe(state.tuning.paddleInset);
		expect(pose(state, 0).angle).toBe(0);
	});

	it.each([2, 3, 4, 6, 12])('%i players: random driving never breaks the rules', (n) => {
		const state = match(n);
		roam(state, 0, 1e9);
		const mine = goalIndex(state.arena.sides, 0);
		let seed = n;
		const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 3 - 1.5;
		const sign = (x: number) => (Math.round(x) as LaneInput) ?? 0;
		let maxDepth = 0;
		for (let i = 0; i < 1500; i++) {
			if (i % 20 === 0) setInput(state, 0, sign(rnd()), sign(rnd() + 0.3), sign(rnd()));
			tick(state, DT);
			expect(roamValid(roamContextFor(state, mine), pose(state, 0))).toBe(true);
			maxDepth = Math.max(maxDepth, pose(state, 0).depth);
		}
		expect(maxDepth).toBeGreaterThan(0.3); // it really got out there
	});
});

describe('Free Roam: turning (Q/E)', () => {
	it('turns the paddle up to the limit, and the ball comes off its face at that angle', () => {
		const state = match(4);
		roam(state, 0);
		hold(state, 0, 0.3, 0, 1); // out a bit so there's room to turn
		hold(state, 0, 1, 0, 0, 1);
		expect(pose(state, 0).angle).toBeCloseTo(state.tuning.roamMaxAngle, 9);
		hold(state, 0, 0.2, 0, 0, -1);
		const angle = pose(state, 0).angle;
		expect(angle).toBeLessThan(state.tuning.roamMaxAngle);

		// Fire the ball straight at the middle of the turned paddle: it leaves along the paddle's face normal.
		const p = paddlesFor(state, state.arena.sides)[0]!;
		const ball = { x: p.center.x + p.normal.x * 0.3, y: p.center.y + p.normal.y * 0.3, vx: -p.normal.x, vy: -p.normal.y };
		const colliders = [{ shape: 'capsule' as const, tag: { type: 'paddle' as const, side: 0 }, a: p.a, b: p.b, radius: state.tuning.paddleRadius, aim: { center: p.center, half: p.half, normal: p.normal, tangent: p.tangent } }];
		for (let i = 0; i < 30; i++) stepBall(ball, DT, { colliders, speed: 1 });
		const out = Math.atan2(ball.vy, ball.vx);
		expect(Math.abs(Math.atan2(Math.sin(out - Math.atan2(p.normal.y, p.normal.x)), Math.cos(out - Math.atan2(p.normal.y, p.normal.x))))).toBeLessThan(0.05);
	});

	it('when it ends, the paddle glides home: back on its goal line and straight', () => {
		const state = match(4);
		roam(state, 0, 2);
		hold(state, 0, 1, 1, 1, 1);
		expect(pose(state, 0).along).toBeDefined();
		run(state, 4);
		expect(pose(state, 0).along).toBeUndefined();
		expect(pose(state, 0).depth).toBeCloseTo(state.tuning.paddleInset, 9);
		expect(pose(state, 0).angle).toBe(0);
		expect(Math.abs(pose(state, 0).offset)).toBeLessThanOrEqual(1);
	});

	it('stays legal when the arena changes shape mid-roam', () => {
		const state = match(5);
		roam(state, 0, 1e9);
		hold(state, 0, 2, 1, 1, 1);
		state.players.get(3)!.held = undefined;
		eliminate(state, 3);
		run(state, state.config.morphDuration + 1);
		const mine = goalIndex(state.arena.sides, 0);
		expect(roamValid(roamContextFor(state, mine), pose(state, 0))).toBe(true);
	});
});

describe('Free Roam bots', () => {
	const play = (seed: number, withRoam: boolean) => {
		const state = aiMatch(4, seed, { powerups: { enabled: false }, tuning: { ballSpeed: 1.5, maxSpeedMultiplier: 1 } });
		if (withRoam) state.powerups.effects.push({ id: 1, kind: 'freeRoam', owner: 0, elapsed: 0, duration: 1e9 });
		const r = { conceded: 0, setUp: 0, out: 0, turned: 0, escapes: 0, frames: 0 };
		for (let i = 0; i < 300 / DT; i++) {
			for (const e of tick(state, DT) as MatchEvent[]) {
				if (e.type === 'goal' && e.against === 0) r.conceded++;
				if (e.type === 'goal' && e.against !== 0 && e.lastTouch === 0) r.setUp++;
			}
			const p = state.players.get(0)!.paddle;
			if (p.depth > 0.1) r.out++;
			if (Math.abs(p.angle) > 0.1) r.turned++;
			if (Math.hypot(state.ball.x, state.ball.y) > 1.3) r.escapes++;
			r.frames++;
		}
		return r;
	};

	it('roam out, turn to aim, and concede fewer goals than without it', { timeout: 180_000 }, () => {
		const total = { on: { conceded: 0, setUp: 0 }, off: { conceded: 0, setUp: 0 } };
		for (const seed of [1, 2, 3, 4]) {
			const on = play(seed, true);
			const off = play(seed, false);
			expect(on.escapes).toBe(0);
			expect(on.out / on.frames).toBeGreaterThan(0.08); // measured ~16-18%
			expect(on.turned / on.frames).toBeGreaterThan(0.08);
			total.on.conceded += on.conceded;
			total.on.setUp += on.setUp;
			total.off.conceded += off.conceded;
			total.off.setUp += off.setUp;
		}
		expect(total.on.conceded).toBeLessThan(total.off.conceded);
	});
});
