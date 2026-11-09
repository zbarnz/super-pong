import { describe, expect, it } from 'vitest';
import {
	activeWells,
	createMatch,
	eliminate,
	inPowerupArea,
	placeWell,
	randomFn,
	stepBall,
	tick,
	usePowerup,
	WELL_PLACE_TIME,
	worldSides,
	type GravityWell,
	type MatchEvent,
	type MatchState
} from '../src';
import { DT, run, simulate } from './helpers';

function match(players = 4, ai = false): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id, ai })), seed: 8, powerups: { enabled: false } });
}

function startWell(state: MatchState, id: number) {
	state.players.get(id)!.held = { kind: 'gravityWell', heldFor: 0 };
	return usePowerup(state, id);
}

/** Fly a ball through open space past `wells` (no walls), tracking how it behaves. */
function fly(ball: { x: number; y: number; vx: number; vy: number }, wells: GravityWell[], speed: number, seconds: number) {
	let worstSpeed = 0;
	let longestNear = 0;
	let near = 0;
	for (let i = 0; i < seconds / DT; i++) {
		stepBall(ball, DT, { colliders: [], speed, wells });
		worstSpeed = Math.max(worstSpeed, Math.abs(Math.hypot(ball.vx, ball.vy) - speed));
		const r = Math.min(...wells.map((w) => Math.hypot(ball.x - w.x, ball.y - w.y)));
		near = r < 0.3 ? near + DT : 0;
		longestNear = Math.max(longestNear, near);
	}
	const away = Math.min(...wells.map((w) => Math.hypot(ball.x - w.x, ball.y - w.y)));
	return { worstSpeed, longestNear, away };
}

describe('gravity physics', () => {
	it('bends a passing ball toward the well', () => {
		const ball = { x: -1.2, y: 0.25, vx: 0.85, vy: 0 };
		fly(ball, [{ x: 0, y: 0, strength: 1 }], 0.85, 3);
		expect(ball.vy).toBeLessThan(-0.3); // turned down, toward the well below its path
	});

	it.each([1, 2, 3])('never captures a ball and never changes its speed (%i wells, hundreds of shots)', (count) => {
		const random = randomFn({ rng: 17 + count });
		for (let shot = 0; shot < 150; shot++) {
			const wells = Array.from({ length: count }, () => ({ x: (random() - 0.5) * 0.6, y: (random() - 0.5) * 0.6, strength: 1 }));
			const speed = [0.85, 1.5, 2.1][shot % 3];
			const angle = random() * Math.PI * 2;
			// Start anywhere close to the wells, heading anywhere: the hardest case for escaping.
			const start = { x: (random() - 0.5) * 1.2, y: (random() - 0.5) * 1.2 };
			const ball = { ...start, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed };
			const r = fly(ball, wells, speed, 12);
			expect(r.worstSpeed).toBeLessThan(1e-9);
			expect(r.longestNear).toBeLessThan(2); // never lingers: no orbiting
			expect(r.away).toBeGreaterThan(1.5); // always ends up flying away
		}
	});
});

describe('placing a Gravity Well', () => {
	it('you click a spot in the powerup area; then it pulls for 8 seconds', () => {
		const state = match();
		startWell(state, 0);
		expect(activeWells(state)).toEqual([]); // nothing until placed
		const edge = worldSides(state.shape)[2];
		const inFront = { x: edge.mid.x + edge.normal.x * 0.1, y: edge.mid.y + edge.normal.y * 0.1 };
		expect(placeWell(state, 0, inFront)).toEqual([]); // right in front of a goal: not allowed
		expect(placeWell(state, 0, { x: 0.1, y: -0.1 })).toEqual([{ type: 'wellPlaced', player: 0, x: 0.1, y: -0.1 }]);
		expect(placeWell(state, 0, { x: 0, y: 0 })).toEqual([]); // already placed
		run(state, 1);
		expect(activeWells(state)).toEqual([{ x: 0.1, y: -0.1, strength: 1 }]);
		run(state, 7.5);
		expect(activeWells(state)).toEqual([]);
	});

	it("drops in the middle if you don't place it in time", () => {
		const state = match();
		startWell(state, 0);
		run(state, WELL_PLACE_TIME + DT);
		expect(activeWells(state).map((w) => ({ x: w.x, y: w.y }))).toEqual([{ x: 0, y: 0 }]);
	});

	it('fades in and out', () => {
		const state = match();
		startWell(state, 0);
		placeWell(state, 0, { x: 0, y: 0 });
		tick(state, DT);
		expect(activeWells(state)[0].strength).toBeLessThan(0.1);
		run(state, 7.8);
		expect(activeWells(state)[0].strength).toBeLessThan(0.5);
	});

	it('turns with the arena during a spin, and goes away when the arena changes shape', () => {
		const state = match(5);
		startWell(state, 0);
		placeWell(state, 0, { x: 0.25, y: 0 });
		state.players.get(1)!.held = { kind: 'spinArena', heldFor: 0 };
		usePowerup(state, 1);
		run(state, 2);
		const w = activeWells(state)[0];
		expect(Math.hypot(w.x, w.y)).toBeCloseTo(0.25, 9);
		expect(Math.abs(w.y)).toBeGreaterThan(0.01);
		eliminate(state, 3);
		expect(activeWells(state)).toEqual([]);
	});

	it('bots place theirs in the powerup area, out toward an enemy goal', () => {
		for (let seed = 1; seed <= 8; seed++) {
			const state = createMatch({ players: Array.from({ length: 5 }, (_, id) => ({ id, ai: id === 1 })), seed, powerups: { enabled: false } });
			startWell(state, 1);
			const [w] = activeWells(state).length ? activeWells(state) : [{ ...state.powerups.effects[0].well!, strength: 0 }];
			expect(w).toBeDefined();
			expect(inPowerupArea(worldSides(state.shape), state.arena.sides, state.tuning, state.powerupConfig, w)).toBe(true);
			expect(Math.hypot(w.x, w.y)).toBeGreaterThan(0.1); // out from the middle
		}
	});

	it('the ball curves around it in a real match', () => {
		const state = match();
		run(state, state.config.serveDelay + DT);
		startWell(state, 0);
		placeWell(state, 0, { x: 0, y: 0.15 });
		run(state, 1);
		Object.assign(state.ball, { x: -0.6, y: 0, vx: state.tuning.ballSpeed, vy: 0 });
		const events: MatchEvent[] = [];
		for (let i = 0; i < 40; i++) events.push(...tick(state, DT));
		expect(state.ball.vy).toBeGreaterThan(0.1); // pulled toward the well
	});
});

describe.each([2, 4, 8])('%i-player match where every powerup is Gravity Well', (n) => {
	const stats = simulate(n, 8 * 60, 50 + n, { powerups: { kinds: ['gravityWell'], spawnEvery: [1, 2], botUseDelay: [0.2, 0.5] } });
	it('the ball never escapes, goes NaN, gets trapped or changes speed, and goals still happen', () => {
		expect(stats.escapes).toBe(0);
		expect(stats.nans).toBe(0);
		expect(stats.speedError).toBeLessThan(1e-9);
		expect(stats.worstHitRate).toBeLessThan(4);
		expect(stats.goals).toBeGreaterThan(0);
	});
});
