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
	type BotPaintStyle,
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
	/** A 4-player match with one bot (id 1) that's been handed Paint in `style`, ball in play. */
	function botPainting(style?: BotPaintStyle, seed = 2, ballAcrossMiddle = false, ballAtBot = false) {
		const state = createMatch({ players: Array.from({ length: 4 }, (_, id) => ({ id, ai: id === 1 })), seed, powerups: { enabled: false } });
		run(state, state.config.serveDelay + 0.3);
		// Optionally put the ball on a path straight across the middle, where there's room to block it.
		if (ballAcrossMiddle) Object.assign(state.ball, { x: -0.55, y: 0.05, vx: state.tuning.ballSpeed, vy: 0 });
		if (ballAtBot) {
			// Ball heading straight for the middle of the bot's goal.
			const side = worldSides(state.shape)[state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === 1)];
			Object.assign(state.ball, { x: 0, y: 0, vx: -side.normal.x * state.tuning.ballSpeed, vy: -side.normal.y * state.tuning.ballSpeed });
		}
		state.players.get(1)!.held = { kind: 'paint', heldFor: 0 };
		usePowerup(state, 1);
		const effect = state.powerups.effects.find((e) => e.kind === 'paint')!;
		if (style) effect.paint!.style = style;
		const ball = { ...state.ball };
		run(state, 4);
		const points = state.powerups.paint.flatMap((s) => [s.a, s.b]);
		return { state, effect, ball, points };
	}

	const centroid = (pts: Point[]) => ({ x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length });

	it.each(['shield', 'block', 'smiley', 'scribble'] as BotPaintStyle[])('%s: stays inside the paint area and within its ink', (style) => {
		const { state, effect, points } = botPainting(style);
		// Block falls back to a shield when no ring fits in the ball's path in time.
		expect(style === 'block' ? ['block', 'shield'] : [style]).toContain(effect.paint!.plan!.style);
		expect(points.length).toBeGreaterThan(4);
		expect(painted(state)).toBeLessThanOrEqual(PAINT.ink + 1e-9);
		for (const p of points) expect(canPaintAt(state, p)).toBe(true);
	});

	it('shield: a straight wall in front of its own goal', () => {
		const { state, points } = botPainting('shield', 2, false, true);
		const mine = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === 1);
		const side = worldSides(state.shape)[mine];
		const depths = points.map((p) => (p.x - side.a.x) * side.normal.x + (p.y - side.a.y) * side.normal.y);
		expect(Math.max(...depths)).toBeLessThan(0.5); // close to its own goal
		expect(Math.max(...depths) - Math.min(...depths)).toBeLessThan(1e-6); // parallel to it
		expect(painted(state)).toBeGreaterThan(0.5);
	});

	it("block: a half circle across the ball's path, bulging away from the ball", () => {
		const { state, ball, effect } = botPainting('block', 2, true);
		expect(effect.paint!.plan!.style).toBe('block');
		const segs = state.powerups.paint;
		const pts = [segs[0].a, ...segs.map((s) => s.b)];
		const length = painted(state);
		const first = pts[0];
		const last = pts[pts.length - 1];
		// A half circle: the chord across its ends is 2r against an arc of πr.
		expect(Math.hypot(last.x - first.x, last.y - first.y) / length).toBeCloseTo(2 / Math.PI, 1);
		// Its middle sits on the line the ball was travelling, ahead of it...
		let d = length / 2;
		let mid = pts[0];
		for (let k = 1; k < pts.length; k++) {
			const l = Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
			if (d <= l) {
				mid = { x: pts[k - 1].x + ((pts[k].x - pts[k - 1].x) * d) / l, y: pts[k - 1].y + ((pts[k].y - pts[k - 1].y) * d) / l };
				break;
			}
			d -= l;
		}
		const speed = Math.hypot(ball.vx, ball.vy);
		expect(Math.abs((mid.x - ball.x) * ball.vy - (mid.y - ball.y) * ball.vx) / speed).toBeLessThan(0.03);
		expect((mid.x - ball.x) * ball.vx + (mid.y - ball.y) * ball.vy).toBeGreaterThan(0);
		// ...and bulges away from the ball (a cup): the middle is further from the ball than the ends are.
		const ends = { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 };
		expect(Math.hypot(mid.x - ball.x, mid.y - ball.y)).toBeGreaterThan(Math.hypot(ends.x - ball.x, ends.y - ball.y));
	});

	it('smiley: two eyes and a big smile near the middle, no circle round it', () => {
		const { effect, points } = botPainting('smiley');
		expect(effect.paint!.plan!.strokes).toHaveLength(3); // left eye, right eye, smile
		const c = centroid(points);
		expect(Math.hypot(c.x, c.y)).toBeLessThan(0.3); // middle, give or take the random offset
		// Big: the face spans a good chunk of the arena (the old one with a head was ~0.3 across).
		const span = Math.max(...points.map((p) => Math.hypot(p.x - c.x, p.y - c.y))) * 2;
		expect(span).toBeGreaterThan(0.3);
	});

	it('smiley: turned a different way each time', () => {
		const turns = new Set<number>();
		for (let seed = 1; seed <= 12; seed++) {
			const { effect } = botPainting('smiley', seed);
			const [leftEye, rightEye, smile] = effect.paint!.plan!.strokes;
			// Direction from between the eyes down to the middle of the smile = which way the face is turned.
			const eyes = { x: (leftEye[0].x + rightEye[0].x) / 2, y: (leftEye[0].y + rightEye[0].y) / 2 };
			const mouth = smile[Math.floor(smile.length / 2)];
			const angle = Math.atan2(mouth.y - eyes.y, mouth.x - eyes.x);
			turns.add(Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 4) % 4);
		}
		expect(turns.size).toBeGreaterThanOrEqual(3); // spread across most quarter-turns
	});

	it('scribble: a wandering line using most of the ink', () => {
		const { state, points } = botPainting('scribble');
		expect(painted(state)).toBeGreaterThan(PAINT.ink * 0.6);
		const xs = points.map((p) => p.x);
		const ys = points.map((p) => p.y);
		expect(Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))).toBeGreaterThan(0.15);
	});

	it('pick all four styles at random over many uses', () => {
		const seen = new Set<string>();
		for (let seed = 1; seed <= 40 && seen.size < 4; seed++) seen.add(botPainting(undefined, seed, true).effect.paint!.plan!.style);
		expect([...seen].sort()).toEqual(['block', 'scribble', 'shield', 'smiley']);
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
