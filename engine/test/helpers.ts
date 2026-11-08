import {
	ballSpeedAt,
	createArena,
	goalEnds,
	aiOffset,
	paddleFor,
	serve,
	stepBall,
	vertices,
	worldSides,
	type Arena,
	type Ball,
	type Point,
	type Shape
} from '../src';

/** Small seeded PRNG (mulberry32) so simulations are repeatable. */
export function seededRandom(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const ORIGIN = { x: 0, y: 0 };

/** True if two shapes put every vertex in the same place. */
export function sameShape(a: Shape, b: Shape, eps = 1e-6): boolean {
	const va = vertices(a, ORIGIN, 1);
	const vb = vertices(b, ORIGIN, 1);
	return va.length === vb.length && va.every((p, i) => Math.hypot(p.x - vb[i].x, p.y - vb[i].y) < eps);
}

export function sideLengths(shape: Shape): number[] {
	return worldSides(shape).map((s) => s.length);
}

export function isRegular(shape: Shape, eps = 1e-9): boolean {
	const lengths = sideLengths(shape);
	return lengths.every((l) => Math.abs(l - lengths[0]) < eps);
}

/** Shortest distance between two segments, by sampling (good enough for tests). */
export function segmentGap(p: { a: Point; b: Point }, q: { a: Point; b: Point }, samples = 80): number {
	let best = Infinity;
	for (let i = 0; i <= samples; i++) {
		const ax = p.a.x + ((p.b.x - p.a.x) * i) / samples;
		const ay = p.a.y + ((p.b.y - p.a.y) * i) / samples;
		for (let j = 0; j <= samples; j++) {
			const bx = q.a.x + ((q.b.x - q.a.x) * j) / samples;
			const by = q.a.y + ((q.b.y - q.a.y) * j) / samples;
			best = Math.min(best, Math.hypot(ax - bx, ay - by));
		}
	}
	return best;
}

export interface SimStats {
	goals: number;
	paddleHits: number;
	bumperHits: number;
	wallHits: number;
	/** Ball left the arena somewhere that isn't a goal, or got far outside it. */
	escapes: number;
	nans: number;
	/** Highest paddle-hit rate seen in any rally over 10s long; a trapped ball shows up as 10+/s. */
	worstHitRate: number;
	/** Largest difference between the ball's speed and the speed it should have. */
	speedError: number;
}

/**
 * Computer-vs-computer match on a fixed arena, the same way the test page runs it:
 * every paddle is AI-driven, aims are re-rolled after each paddle hit, and the rally clock
 * resets after each goal.
 */
export function simulate(arena: Arena<number>, seconds: number, seed = 1): SimStats {
	const random = seededRandom(seed);
	const dt = 1 / 60;
	const sides = worldSides(arena.shape);
	const ends = arena.sides.map((_, i) => goalEnds(arena.sides, i));
	const goals = arena.sides.flatMap((k, i) => (k.type === 'goal' ? [i] : []));
	const offsets = new Map<number, number>();
	const aims = new Map<number, number>();
	const ball: Ball = { x: 0, y: 0, vx: 0, vy: 0 };
	const stats: SimStats = {
		goals: 0,
		paddleHits: 0,
		bumperHits: 0,
		wallHits: 0,
		escapes: 0,
		nans: 0,
		worstHitRate: 0,
		speedError: 0
	};

	let serves = 0;
	let rally = 0;
	let rallyHits = 0;
	serve(ball, sides[goals[0]], ballSpeedAt(0), random);

	for (let frame = 0; frame < seconds / dt; frame++) {
		rally += dt;
		const speed = ballSpeedAt(rally);
		arena.sides.forEach((k, i) => {
			if (k.type !== 'goal') return;
			const id = k.player;
			offsets.set(id, aiOffset(sides[i], ends[i], offsets.get(id) ?? 0, ball, dt, aims.get(id) ?? 0));
		});
		const paddles = arena.sides.map((k, i) =>
			k.type === 'goal' ? paddleFor(sides[i], ends[i], offsets.get(k.player) ?? 0) : undefined
		);

		const result = stepBall(ball, dt, arena.shape, arena.sides, paddles, speed);

		if (!Number.isFinite(ball.x + ball.y + ball.vx + ball.vy)) {
			stats.nans++;
			break;
		}
		stats.speedError = Math.max(stats.speedError, Math.abs(Math.hypot(ball.vx, ball.vy) - speed));
		if (result.hit === 'bumper') stats.bumperHits++;
		if (result.hit === 'wall') stats.wallHits++;
		if (result.hit === 'paddle') {
			stats.paddleHits++;
			rallyHits++;
			for (const k of arena.sides) if (k.type === 'goal') aims.set(k.player, (random() * 2 - 1) * 0.8);
		}
		if (rally > 10) stats.worstHitRate = Math.max(stats.worstHitRate, rallyHits / rally);

		if (result.goal !== undefined) {
			if (arena.sides[result.goal].type !== 'goal') stats.escapes++;
			stats.goals++;
			rally = 0;
			rallyHits = 0;
			serve(ball, sides[goals[++serves % goals.length]], ballSpeedAt(0), random);
		} else if (Math.hypot(ball.x, ball.y) > 1.3) {
			stats.escapes++;
			serve(ball, sides[goals[0]], ballSpeedAt(0), random);
		}
	}
	return stats;
}

export function arenaOf(players: number): Arena<number> {
	return createArena(Array.from({ length: players }, (_, i) => i));
}
