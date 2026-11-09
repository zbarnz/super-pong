import {
	ballSpeedAt,
	createArena,
	createMatch,
	tick,
	vertices,
	worldSides,
	type Arena,
	type CreateMatchOptions,
	type MatchState,
	type Point,
	type Shape
} from '../src';

export const DT = 1 / 60;
const ORIGIN = { x: 0, y: 0 };

/** True if two shapes put every vertex in the same place. */
export function sameShape(a: Shape, b: Shape, eps = 1e-6): boolean {
	const va = vertices(a, ORIGIN, 1);
	const vb = vertices(b, ORIGIN, 1);
	return va.length === vb.length && va.every((p, i) => Math.hypot(p.x - vb[i].x, p.y - vb[i].y) < eps);
}

export function isRegular(shape: Shape, eps = 1e-9): boolean {
	const lengths = worldSides(shape).map((s) => s.length);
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

export function arenaOf(players: number): Arena<number> {
	return createArena(Array.from({ length: players }, (_, i) => i));
}

export function aiMatch(players: number, seed = 1, options: Omit<CreateMatchOptions, 'players' | 'seed'> = {}): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id, ai: true })), seed, ...options });
}

/** Tick a match for `seconds`, returning nothing; for setting up state in tests. */
export function run(state: MatchState, seconds: number) {
	for (let i = 0; i < Math.round(seconds / DT); i++) tick(state, DT);
}

export interface SimStats {
	goals: number;
	paddleHits: number;
	bumperHits: number;
	wallHits: number;
	/** The ball got well outside the arena without scoring. */
	escapes: number;
	nans: number;
	/** Highest paddle-hit rate seen in any rally over 10s long; a trapped ball shows up as 10+/s. */
	worstHitRate: number;
	/** Largest difference between the ball's speed and the speed it should have. */
	speedError: number;
	/** Goals whose `lastTouch` wasn't the most recent paddle hit (should be 0; single-ball rallies only). */
	wrongLastTouch: number;
	/** Most balls in play at once (Extra Ball). */
	mostBalls: number;
}

/** Computer-vs-computer match through the real match loop. */
export function simulate(
	players: number,
	seconds: number,
	seed = 1,
	options: Omit<CreateMatchOptions, 'players' | 'seed'> = {}
): SimStats {
	const state = aiMatch(players, seed, options);
	const stats: SimStats = {
		goals: 0,
		paddleHits: 0,
		bumperHits: 0,
		wallHits: 0,
		escapes: 0,
		nans: 0,
		worstHitRate: 0,
		speedError: 0,
		wrongLastTouch: 0,
		mostBalls: 1
	};
	let rallyHits = 0;
	let lastHitter: number | string | undefined;
	/** Extra balls were in play this rally: paddle hits no longer map to a single ball's last touch. */
	let multiBall = false;
	/** Most balls in play at once. */
	let mostBalls = 1;

	for (let frame = 0; frame < seconds / DT; frame++) {
		for (const e of tick(state, DT)) {
			if (e.type === 'paddleHit') {
				stats.paddleHits++;
				rallyHits++;
				lastHitter = e.player;
			} else if (e.type === 'bumperHit') stats.bumperHits++;
			else if (e.type === 'wallHit') stats.wallHits++;
			else if (e.type === 'serve') {
				lastHitter = undefined;
				multiBall = false;
			} else if (e.type === 'goal') {
				stats.goals++;
				rallyHits = 0;
				if (!multiBall && e.lastTouch !== lastHitter) stats.wrongLastTouch++;
			}
		}
		if (state.extraBalls.length) multiBall = true;
		mostBalls = Math.max(mostBalls, 1 + state.extraBalls.length);
		const { ball } = state;
		const balls = [ball, ...state.extraBalls];
		if (balls.some((b) => !Number.isFinite(b.x + b.y + b.vx + b.vy))) {
			stats.nans++;
			break;
		}
		if (balls.some((b) => Math.hypot(b.x, b.y) > 1.3)) {
			stats.escapes++;
			break;
		}
		if (state.ballLive) {
			stats.speedError = Math.max(stats.speedError, Math.abs(Math.hypot(ball.vx, ball.vy) - ballSpeedAt(state.rallyTime)));
			if (state.rallyTime > 10) stats.worstHitRate = Math.max(stats.worstHitRate, rallyHits / state.rallyTime);
		}
	}
	stats.mostBalls = mostBalls;
	return stats;
}
