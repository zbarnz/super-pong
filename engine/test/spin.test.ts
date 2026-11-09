import { describe, expect, it } from 'vitest';
import { canSpawnAt, createMatch, tick, usePowerup, type MatchEvent, type MatchState } from '../src';
import { DT, run, simulate } from './helpers';

function match(players = 4): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id })), seed: 5 });
}

function useSpin(state: MatchState, id: number): MatchEvent[] {
	state.players.get(id)!.held = { kind: 'spinArena', heldFor: 0 };
	return usePowerup(state, id);
}

describe('Spin Arena', () => {
	/** Run until the spin finishes (or `max` seconds), returning the events. */
	function untilRest(state: MatchState, max = 30): MatchEvent[] {
		const events: MatchEvent[] = [];
		for (let i = 0; i < max / DT && state.powerups.effects.some((e) => e.kind === 'spinArena'); i++) events.push(...tick(state, DT));
		return events;
	}

	it('turns the whole arena exactly one full turn and lands back where it started', () => {
		const state = match();
		const start = state.arena.shape.offset;
		useSpin(state, 0);
		const dir = state.powerups.effects[0].dir!;
		run(state, 3);
		expect(Math.sign(state.arena.shape.offset - start)).toBe(dir);
		expect(state.shape).toBe(state.arena.shape);

		const events = untilRest(state);
		expect(events).toContainEqual({ type: 'effectEnded', kind: 'spinArena', owner: 0 });
		expect(state.arena.shape.offset - start).toBeCloseTo(dir * 2 * Math.PI, 9); // exactly one turn
		expect(state.powerups.spin).toEqual({ velocity: 0, angle: 0, target: 0 });
		expect(state.powerups.effects).toEqual([]);
	});

	it('speeds up and slows down smoothly, settling gently on the start position', () => {
		const state = match();
		useSpin(state, 0);
		let last = 0;
		for (let i = 0; i < 12 / DT; i++) {
			tick(state, DT);
			const v = state.powerups.spin.velocity;
			// Never changes faster than the spin's acceleration, except the final settle from a crawl.
			const limit = v === 0 ? 0.1 : 2.5 * DT + 1e-9;
			expect(Math.abs(v - last)).toBeLessThanOrEqual(limit);
			last = v;
		}
	});

	it('reversed in the first half of a turn: goes back past the start and all the way round the other way', () => {
		const state = match();
		const start = state.arena.shape.offset;
		useSpin(state, 0);
		const first = state.powerups.effects[0].dir!;
		run(state, 2); // well under half a turn
		expect(Math.abs(state.powerups.spin.angle)).toBeLessThan(Math.PI);

		expect(useSpin(state, 2)).toEqual([{ type: 'powerupUsed', player: 2, kind: 'spinArena', reversed: true }]);
		expect(state.powerups.effects.filter((e) => e.kind === 'spinArena')).toHaveLength(1);
		run(state, 2);
		expect(Math.sign(state.powerups.spin.velocity)).toBe(-first); // now turning the other way

		untilRest(state);
		expect(state.arena.shape.offset - start).toBeCloseTo(-first * 2 * Math.PI, 9); // a full turn the other way
		expect(state.powerups.spin.angle).toBe(0);
	});

	it('reversed after half a turn: unwinds back to where it started and stops', () => {
		const state = match();
		const start = state.arena.shape.offset;
		useSpin(state, 0);
		const first = state.powerups.effects[0].dir!;
		run(state, 5.5); // past half a turn
		expect(Math.abs(state.powerups.spin.angle)).toBeGreaterThan(Math.PI);

		useSpin(state, 2);
		run(state, 2);
		expect(Math.sign(state.powerups.spin.velocity)).toBe(-first);

		untilRest(state);
		expect(state.arena.shape.offset).toBeCloseTo(start, 9); // back exactly where it began
		expect(state.powerups.spin.angle).toBe(0);
	});

	it('any number of reversals still ends on the starting position', () => {
		const state = match();
		const start = state.arena.shape.offset;
		useSpin(state, 0);
		for (const wait of [1.5, 3, 0.8, 4]) {
			run(state, wait);
			useSpin(state, (wait * 10) % 4);
		}
		untilRest(state, 60);
		const turns = (state.arena.shape.offset - start) / (2 * Math.PI);
		expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-9);
	});

	it('bubbles turn with the arena and stay in the open area', () => {
		const state = match(6);
		state.powerups.bubbles.push({ id: 1, kind: 'shrinkOpponents', x: 0.35, y: 0, age: 0 });
		useSpin(state, 0);
		state.serveIn = 999; // no ball in play, so nothing collects the bubble
		state.ball.x = 9; // and keep it out of the way of the area check
		run(state, 3);
		const b = state.powerups.bubbles[0];
		expect(Math.hypot(b.x, b.y)).toBeCloseTo(0.35, 9); // same distance from the center
		expect(Math.atan2(b.y, b.x)).not.toBeCloseTo(0, 2); // but moved around it
		state.powerups.bubbles = [];
		state.ball.x = 9;
		expect(canSpawnAt(state, b)).toBe(true);
	});
});

// Matches where every bubble is a spin and bots use them almost at once, so the arena is turning
// (and reversing) most of the time.
describe.each([2, 3, 6, 12])('%i-player match with constant spinning', (n) => {
	const stats = simulate(n, 10 * 60, 40 + n, {
		powerups: { kinds: ['spinArena'], spawnEvery: [1, 2], botUseDelay: [0.2, 0.5] }
	});

	it('the ball never escapes, goes NaN, gets trapped or changes speed', () => {
		expect(stats.escapes).toBe(0);
		expect(stats.nans).toBe(0);
		expect(stats.speedError).toBeLessThan(1e-9);
		expect(stats.worstHitRate).toBeLessThan(4);
	});

	it('the game still plays: goals get scored', () => {
		expect(stats.goals).toBeGreaterThan(0);
	});
});
