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
	it('turns the whole arena about one full turn, then comes to rest', () => {
		const state = match();
		const start = state.arena.shape.offset;
		useSpin(state, 0);
		const dir = state.powerups.effects[0].dir!;
		run(state, 4);
		expect(Math.sign(state.arena.shape.offset - start)).toBe(dir);
		expect(state.shape).toBe(state.arena.shape);

		run(state, 6); // past the 8s effect, plus time to coast to a stop
		const turned = Math.abs(state.arena.shape.offset - start);
		expect(turned).toBeGreaterThan(Math.PI * 1.5);
		expect(turned).toBeLessThan(Math.PI * 2.5);
		expect(state.powerups.spin.velocity).toBe(0);
		expect(state.powerups.spin.angle).toBe(0); // camera can ease back
		expect(state.powerups.effects).toEqual([]);
	});

	it('speeds up and slows down smoothly (no sudden jumps)', () => {
		const state = match();
		useSpin(state, 0);
		let last = 0;
		for (let i = 0; i < 12 / DT; i++) {
			tick(state, DT);
			expect(Math.abs(state.powerups.spin.velocity - last)).toBeLessThanOrEqual(2.5 * DT + 1e-9);
			last = state.powerups.spin.velocity;
		}
	});

	it('using it again while spinning reverses the direction and restarts the timer', () => {
		const state = match();
		useSpin(state, 0);
		const first = state.powerups.effects[0].dir!;
		run(state, 3);
		expect(Math.sign(state.powerups.spin.velocity)).toBe(first);

		const events = useSpin(state, 2);
		expect(events).toEqual([{ type: 'powerupUsed', player: 2, kind: 'spinArena', reversed: true }]);
		expect(state.powerups.effects.filter((e) => e.kind === 'spinArena')).toHaveLength(1);
		expect(state.powerups.effects[0].dir).toBe(-first);
		expect(state.powerups.effects[0].elapsed).toBe(0);

		run(state, 2);
		expect(Math.sign(state.powerups.spin.velocity)).toBe(-first); // now turning the other way
		expect(state.powerups.spin.angle).not.toBe(0); // still the same spin as far as the camera's concerned
	});

	it('bubbles turn with the arena and stay in the open area', () => {
		const state = match(6);
		state.powerups.bubbles.push({ id: 1, kind: 'shrinkOpponents', x: 0.35, y: 0, age: 0 });
		useSpin(state, 0);
		state.ball.x = 9; // keep the ball out of the way of the area check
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
