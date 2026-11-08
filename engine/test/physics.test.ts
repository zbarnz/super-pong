import { describe, expect, it } from 'vitest';
import {
	BALL_SPEED,
	ballSpeedAt,
	goalEnds,
	MAX_SPEED_MULTIPLIER,
	PADDLE_RADIUS,
	paddleFor,
	stepBall,
	vertices,
	worldSides,
	type Ball,
	type StepResult
} from '../src';
import { arenaOf, segmentGap, simulate } from './helpers';

const PLAYER_COUNTS = [2, 3, 4, 5, 6, 8, 10, 12];

describe('ball speed', () => {
	it('holds steady for the first minute, then creeps up slowly to a cap', () => {
		expect(ballSpeedAt(0)).toBe(BALL_SPEED);
		expect(ballSpeedAt(60)).toBe(BALL_SPEED);
		expect(ballSpeedAt(120) / BALL_SPEED).toBeCloseTo(1.15, 9);
		expect(ballSpeedAt(60 * 60) / BALL_SPEED).toBe(MAX_SPEED_MULTIPLIER);
	});
});

describe('paddles', () => {
	it.each(PLAYER_COUNTS.filter((n) => n > 2))(
		'%i players: neighbours pushed into a shared corner meet without crossing',
		(n) => {
			const arena = arenaOf(n);
			const sides = worldSides(arena.shape);
			for (let i = 0; i < n; i++) {
				const j = (i + 1) % n;
				const a = paddleFor(sides[i], goalEnds(arena.sides, i), 1);
				const b = paddleFor(sides[j], goalEnds(arena.sides, j), -1);
				const gap = segmentGap(a, b) - 2 * PADDLE_RADIUS;
				expect(gap).toBeGreaterThan(-1e-3); // never overlapping
				expect(gap).toBeLessThan(0.01); // and close enough to seal the corner
			}
		}
	);

	it.each(PLAYER_COUNTS)('%i players: a paddle can cover most of its goal', (n) => {
		const arena = arenaOf(n);
		const sides = worldSides(arena.shape);
		const goal = arena.sides.findIndex((k) => k.type === 'goal');
		const ends = goalEnds(arena.sides, goal);
		const low = paddleFor(sides[goal], ends, -1);
		const high = paddleFor(sides[goal], ends, 1);
		const covered = Math.hypot(high.b.x - low.a.x, high.b.y - low.a.y) + 2 * PADDLE_RADIUS;
		expect(covered / sides[goal].length).toBeGreaterThan(0.85);
	});
});

describe('bumpers', () => {
	it('a ball fired straight into a corner bounces off the bumper instead of scoring', () => {
		const arena = arenaOf(4);
		const corner = vertices(arena.shape, { x: 0, y: 0 }, 1)[1];
		const ball: Ball = { x: 0, y: 0, vx: corner.x, vy: corner.y };
		let result: StepResult = { hits: [] };
		let bumped = false;
		const world = { shape: arena.shape, kinds: arena.sides, paddles: arena.sides.map(() => undefined), speed: BALL_SPEED };
		for (let i = 0; i < 120 && result.goal === undefined; i++) {
			result = stepBall(ball, 1 / 60, world);
			bumped ||= result.hits.some((h) => h.kind === 'bumper');
		}
		expect(bumped).toBe(true);
		expect(ball.vx * corner.x + ball.vy * corner.y).toBeLessThan(0); // heading back in
	});
});

// Computer-vs-computer matches through the real match loop, seeded so they're repeatable.
// These caught every physics bug so far: endless dead-center rallies, paddles crossing in sharp
// corners, and balls wedged between paddles and bumpers.
describe.each(PLAYER_COUNTS)('%i-player simulated match', (n) => {
	// 15 minutes: at base speed computer players can rally for several minutes, so shorter
	// windows sometimes see no goals at all.
	const stats = simulate(n, 15 * 60, n);

	it('the ball never escapes, goes NaN or changes speed on a bounce', () => {
		expect(stats.escapes).toBe(0);
		expect(stats.nans).toBe(0);
		expect(stats.speedError).toBeLessThan(1e-9);
	});

	it('goals get scored, credited to the last paddle touch, and the ball never gets trapped', () => {
		expect(stats.goals).toBeGreaterThan(0);
		expect(stats.wrongLastTouch).toBe(0);
		expect(stats.paddleHits).toBeGreaterThan(0);
		expect(stats.worstHitRate).toBeLessThan(4);
	});

	// Bumper hits are rare in a match (paddles nearly seal the corners), so bumper bounces are
	// checked directly above; here we just make sure nothing hits a surface that shouldn't exist.
	it(n === 2 ? 'bounces off the walls, never a bumper' : 'never hits a wall', () => {
		if (n === 2) {
			expect(stats.wallHits).toBeGreaterThan(0);
			expect(stats.bumperHits).toBe(0);
		} else {
			expect(stats.wallHits).toBe(0);
		}
	});
});
