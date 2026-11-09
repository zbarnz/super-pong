import { describe, expect, it } from 'vitest';
import {
	addPlayer,
	createMatch,
	eliminate,
	goalCount,
	goalIndex,
	morphProgress,
	setInput,
	tick,
	worldSides,
	type MatchEvent
} from '../src';
import { aiMatch, DT, isRegular, run } from './helpers';

function snapshot(state: ReturnType<typeof aiMatch>) {
	return {
		ball: { ...state.ball },
		conceded: [...state.players.values()].map((p) => p.conceded),
		offsets: [...state.players.values()].map((p) => p.paddle.offset),
		rng: state.rng
	};
}

describe('determinism', () => {
	it('the same seed plays out identically; a different seed does not', () => {
		const a = aiMatch(6, 7);
		const b = aiMatch(6, 7);
		const c = aiMatch(6, 8);
		run(a, 120);
		run(b, 120);
		run(c, 120);
		expect(snapshot(a)).toEqual(snapshot(b));
		expect(snapshot(a)).not.toEqual(snapshot(c));
	});
});

describe('serving', () => {
	it('waits for the serve delay, then serves at base speed with a serve event', () => {
		const state = aiMatch(4);
		const events: MatchEvent[] = [];
		const delayFrames = Math.ceil(state.config.serveDelay / DT);
		for (let i = 0; i < delayFrames - 1; i++) events.push(...tick(state, DT));
		expect(state.ballLive).toBe(false);
		expect(events).toEqual([]);

		events.push(...tick(state, DT), ...tick(state, DT));
		expect(state.ballLive).toBe(true);
		expect(events.filter((e) => e.type === 'serve')).toHaveLength(1);
	});
});

describe('serve direction', () => {
	/** The direction of the first serve for a given seed. */
	function firstServe(players: number, seed: number) {
		const state = createMatch({ players: Array.from({ length: players }, (_, id) => ({ id })), seed });
		run(state, state.config.serveDelay + DT);
		return { angle: Math.atan2(state.ball.vy, state.ball.vx), state };
	}

	it('goes any which way (all directions turn up)', () => {
		const octants = new Set<number>();
		for (let seed = 1; seed <= 80; seed++) {
			const { angle } = firstServe(5, seed);
			octants.add(Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 8) % 8);
		}
		expect(octants.size).toBe(8);
	});

	it('on the 2-player court, never nearly straight at a wall, and toward both goals', () => {
		const toward = new Set<unknown>();
		for (let seed = 1; seed <= 80; seed++) {
			const { angle, state } = firstServe(2, seed);
			const sides = worldSides(state.shape);
			for (const [i, kind] of state.arena.sides.entries()) {
				if (kind.type !== 'wall') continue;
				const into = -(Math.cos(angle) * sides[i].normal.x + Math.sin(angle) * sides[i].normal.y);
				expect(into).toBeLessThanOrEqual(Math.cos((30 * Math.PI) / 180) + 1e-9);
			}
			toward.add(Math.cos(angle) > 0 ? 'right' : 'left');
		}
		expect(toward.size).toBe(2);
	});
});

describe('human input', () => {
	it('moves the paddle along its goal and stops at the ends', () => {
		const state = createMatch({ players: [{ id: 'me' }, { id: 'b', ai: true }, { id: 'c', ai: true }] });
		const me = state.players.get('me')!;
		setInput(state, 'me', 1);
		tick(state, 0.1);
		expect(me.paddle.offset).toBeGreaterThan(0);
		run(state, 3);
		expect(me.paddle.offset).toBe(1);
		setInput(state, 'me', -1);
		run(state, 6);
		expect(me.paddle.offset).toBe(-1);
	});
});

describe('goals', () => {
	it('count against the goal it went through, credit the last touch, and start a fresh rally', () => {
		const state = createMatch({ players: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
		run(state, state.config.serveDelay + 0.1); // serve
		const side = worldSides(state.shape)[goalIndex(state.arena.sides, 'a')];
		// Paddle pushed to one end; ball heading out through the other end of the goal.
		state.players.get('a')!.paddle.offset = -1;
		Object.assign(state.ball, {
			x: side.mid.x + side.tangent.x * side.length * 0.4 + side.normal.x * 0.1,
			y: side.mid.y + side.tangent.y * side.length * 0.4 + side.normal.y * 0.1,
			vx: -side.normal.x,
			vy: -side.normal.y
		});
		state.lastTouch = 'c';
		state.rallyTime = 30;

		const events: MatchEvent[] = [];
		for (let i = 0; i < 60 && !events.some((e) => e.type === 'goal'); i++) events.push(...tick(state, DT));

		expect(events).toContainEqual({ type: 'goal', against: 'a', lastTouch: 'c' });
		expect(state.players.get('a')!.conceded).toBe(1);
		expect(state.ballLive).toBe(false);
		expect(state.rallyTime).toBe(0);
		expect(state.lastTouch).toBeUndefined();
	});
});

describe('eliminating and adding players', () => {
	it('elimination collapses the goal over the morph, then removes the player', () => {
		const state = aiMatch(5);
		run(state, 3);
		expect(eliminate(state, 2)).toEqual([{ type: 'morphStart', kind: 'remove', player: 2 }]);
		expect(state.ballLive).toBe(false);

		// Mid-morph: still 5 sides, shape changing, other commands refused.
		tick(state, state.config.morphDuration / 2);
		expect(morphProgress(state)).toBeGreaterThan(0);
		expect(morphProgress(state)).toBeLessThan(1);
		expect(eliminate(state, 3)).toEqual([]);
		expect(addPlayer(state, 99)).toEqual([]);

		const events = tick(state, state.config.morphDuration);
		expect(events).toEqual([{ type: 'morphEnd', kind: 'remove', player: 2 }]);
		expect(goalCount(state.arena)).toBe(4);
		expect(state.players.has(2)).toBe(false);
		expect(isRegular(state.shape)).toBe(true);
	});

	it('adding grows a new goal and the new player joins', () => {
		const state = aiMatch(3);
		expect(addPlayer(state, 'new', { ai: true })).toEqual([{ type: 'morphStart', kind: 'add', player: 'new' }]);
		run(state, state.config.morphDuration + DT);
		expect(goalCount(state.arena)).toBe(4);
		expect(goalIndex(state.arena.sides, 'new')).toBeGreaterThanOrEqual(0);
		expect(state.players.get('new')?.ai).toBe(true);
	});

	it('cannot go below the minimum or add a duplicate player', () => {
		const state = aiMatch(2);
		expect(eliminate(state, 0)).toEqual([]);
		expect(addPlayer(state, 1)).toEqual([]);
	});
});
