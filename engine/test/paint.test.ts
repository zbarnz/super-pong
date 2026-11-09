import { describe, expect, it } from 'vitest';
import {
	buildColliders,
	canPaintAt,
	createMatch,
	eliminate,
	inPowerupArea,
	PAINT,
	paint,
	powerupAreaPolygon,
	tick,
	usePowerup,
	worldSides,
	type MatchEvent,
	type MatchState,
	type Point
} from '../src';
import { DT, run, simulate } from './helpers';

function match(players = 4): MatchState {
	const state = createMatch({ players: Array.from({ length: players }, (_, id) => ({ id })), seed: 4, powerups: { enabled: false } });
	state.ball.x = 5; // park the ball out of the way unless a test needs it
	return state;
}

function startPainting(state: MatchState, id: number) {
	state.players.get(id)!.held = { kind: 'paint', heldFor: 0 };
	return usePowerup(state, id);
}

const inkLeft = (state: MatchState, id: number) => state.powerups.effects.find((e) => e.owner === id && e.paint)?.paint?.ink ?? 0;
const painted = (state: MatchState) => state.powerups.paint.reduce((sum, s) => sum + Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y), 0);

/** Drag the pen through `points`, in small steps. */
function drag(state: MatchState, id: number, points: Point[]) {
	for (let i = 1; i < points.length; i++) {
		for (let k = 0; k <= 10; k++) {
			const t = k / 10;
			paint(state, id, { x: points[i - 1].x + (points[i].x - points[i - 1].x) * t, y: points[i - 1].y + (points[i].y - points[i - 1].y) * t });
		}
	}
	paint(state, id, null);
}

describe('where you can paint', () => {
	it.each([2, 3, 4, 6, 12])('%i players: the paint area is the powerup area, clear of every player zone', (n) => {
		const state = match(n);
		const poly = powerupAreaPolygon(worldSides(state.shape), state.arena.sides, state.tuning, state.powerupConfig, PAINT.penRadius);
		expect(poly.length).toBeGreaterThanOrEqual(3);
		for (const p of poly) {
			// Corners of the polygon sit on the boundary; nudge inward to test inside.
			const inner = { x: p.x * 0.98, y: p.y * 0.98 };
			expect(canPaintAt(state, inner)).toBe(true);
		}
		const sides = worldSides(state.shape);
		sides.forEach((s, i) => {
			if (state.arena.sides[i].type !== 'goal') return;
			const inFront = { x: s.mid.x + s.normal.x * 0.15, y: s.mid.y + s.normal.y * 0.15 };
			expect(canPaintAt(state, inFront)).toBe(false); // right in front of a paddle
		});
	});
});

describe('painting', () => {
	it('lays down walls along the drag, using ink by length, and nothing without the powerup', () => {
		const state = match();
		drag(state, 0, [{ x: -0.3, y: 0 }, { x: 0.3, y: 0 }]);
		expect(state.powerups.paint).toEqual([]); // not painting yet

		startPainting(state, 0);
		drag(state, 0, [{ x: -0.3, y: 0.1 }, { x: 0.3, y: 0.1 }]);
		expect(painted(state)).toBeCloseTo(0.6, 1);
		expect(inkLeft(state, 0)).toBeCloseTo(PAINT.ink - painted(state), 9);
		expect(state.powerups.paint.every((s) => s.owner === 0)).toBe(true);
	});

	it('stops when the ink runs out, partway through a stroke', () => {
		const state = match();
		startPainting(state, 0);
		drag(state, 0, [{ x: -0.35, y: -0.35 }, { x: 0.35, y: -0.35 }, { x: 0.35, y: 0.35 }, { x: -0.35, y: 0.35 }, { x: -0.35, y: -0.3 }]);
		expect(painted(state)).toBeCloseTo(PAINT.ink, 9);
		expect(inkLeft(state, 0)).toBe(0);
	});

	it('lifts the pen outside the area, so no paint ever crosses into a player zone', () => {
		const state = match();
		startPainting(state, 0);
		const sides = worldSides(state.shape);
		const goal = sides[2];
		// Drag from the middle straight at an enemy goal and back out.
		const near = { x: goal.mid.x + goal.normal.x * 0.05, y: goal.mid.y + goal.normal.y * 0.05 };
		drag(state, 0, [{ x: 0, y: 0 }, near, { x: 0, y: 0.1 }]);
		expect(state.powerups.paint.length).toBeGreaterThan(0);
		for (const s of state.powerups.paint) {
			for (const p of [s.a, s.b]) expect(inPowerupArea(sides, state.arena.sides, state.tuning, state.powerupConfig, p, PAINT.penRadius)).toBe(true);
		}
	});

	it('never paints across the ball', () => {
		const state = match();
		Object.assign(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });
		startPainting(state, 0);
		drag(state, 0, [{ x: -0.3, y: 0 }, { x: 0.3, y: 0 }]);
		const clear = state.tuning.ballRadius + PAINT.penRadius;
		for (const s of state.powerups.paint) expect(Math.min(Math.hypot(s.a.x, s.a.y), Math.hypot(s.b.x, s.b.y))).toBeGreaterThan(clear - 1e-9);
	});

	it('stops when the time is up, and the paint fades away later', () => {
		const state = match();
		startPainting(state, 0);
		drag(state, 0, [{ x: -0.2, y: 0.2 }, { x: 0.2, y: 0.2 }]);
		const count = state.powerups.paint.length;
		run(state, 9); // past the 8s drawing window
		drag(state, 0, [{ x: -0.2, y: -0.2 }, { x: 0.2, y: -0.2 }]);
		expect(state.powerups.paint.length).toBe(count);
		run(state, PAINT.lifetime);
		expect(state.powerups.paint).toEqual([]);
	});
});

describe('paint in play', () => {
	it('the ball bounces off painted walls', () => {
		const state = match();
		startPainting(state, 0);
		drag(state, 0, [{ x: 0.3, y: -0.3 }, { x: 0.3, y: 0.3 }]);
		run(state, state.config.serveDelay + DT);
		Object.assign(state.ball, { x: 0, y: 0, vx: 1, vy: 0 });
		state.lastTouch = undefined;
		const events: MatchEvent[] = [];
		for (let i = 0; i < 60; i++) events.push(...tick(state, DT));
		expect(events.some((e) => e.type === 'obstacleHit' && e.id.startsWith('paint:'))).toBe(true);
		expect(state.ball.vx).toBeLessThan(0);
		expect(buildColliders(state).filter((c) => c.tag.type === 'obstacle').length).toBe(state.powerups.paint.length);
	});

	it('turns with the arena during a spin, and is cleared when the arena changes shape', () => {
		const state = match(5);
		startPainting(state, 0);
		drag(state, 0, [{ x: 0, y: -0.2 }, { x: 0, y: 0.2 }]);
		const before = { ...state.powerups.paint[0].a };
		state.players.get(1)!.held = { kind: 'spinArena', heldFor: 0 };
		usePowerup(state, 1);
		run(state, 1);
		const after = state.powerups.paint[0].a;
		expect(Math.hypot(after.x, after.y)).toBeCloseTo(Math.hypot(before.x, before.y), 9);
		expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(0.01);

		eliminate(state, 3);
		expect(state.powerups.paint).toEqual([]);
	});
});

describe('bots', () => {
	it('paint a shield in front of their own goal, inside the area', () => {
		const state = createMatch({ players: Array.from({ length: 4 }, (_, id) => ({ id, ai: id === 1 })), seed: 2, powerups: { enabled: false } });
		run(state, state.config.serveDelay + 0.5);
		startPainting(state, 1);
		run(state, 3);
		const mine = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === 1);
		const side = worldSides(state.shape)[mine];
		expect(painted(state)).toBeGreaterThan(0.5);
		for (const s of state.powerups.paint) {
			expect(s.owner).toBe(1);
			for (const p of [s.a, s.b]) {
				expect(canPaintAt(state, p)).toBe(true);
				// closer to its own goal than to the middle of the arena
				const depth = (p.x - side.a.x) * side.normal.x + (p.y - side.a.y) * side.normal.y;
				expect(depth).toBeLessThan(0.5);
			}
		}
	});
});

describe.each([2, 4, 8])('%i-player match where every powerup is Paint', (n) => {
	const stats = simulate(n, 8 * 60, 70 + n, { powerups: { kinds: ['paint'], spawnEvery: [1, 2], botUseDelay: [0.2, 0.5] } });
	it('the ball never escapes, goes NaN, gets trapped or changes speed, and goals still happen', () => {
		expect(stats.escapes).toBe(0);
		expect(stats.nans).toBe(0);
		expect(stats.speedError).toBeLessThan(1e-9);
		expect(stats.worstHitRate).toBeLessThan(4);
		expect(stats.goals).toBeGreaterThan(0);
	});
});
