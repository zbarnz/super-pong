import { describe, expect, it } from 'vitest';
import {
	ballSpeedAt,
	buildColliders,
	DEFAULT_TUNING,
	paddlesFor,
	stepBall,
	vertices,
	worldSides,
	type Ball,
	type StepResult
} from '../src';
import { aiMatch, segmentGap, simulate } from './helpers';

const PLAYER_COUNTS = [2, 3, 4, 5, 6, 8, 10, 12];
const T = DEFAULT_TUNING;

describe('ball speed', () => {
	it('holds steady for the first minute, then creeps up slowly to a cap', () => {
		expect(ballSpeedAt(0)).toBe(T.ballSpeed);
		expect(ballSpeedAt(60)).toBe(T.ballSpeed);
		expect(ballSpeedAt(120) / T.ballSpeed).toBeCloseTo(1.15, 9);
		expect(ballSpeedAt(60 * 60) / T.ballSpeed).toBe(T.maxSpeedMultiplier);
	});
});

describe('paddles', () => {
	it.each(PLAYER_COUNTS.filter((n) => n > 2))(
		'%i players: neighbours pushed into a shared corner meet without crossing',
		(n) => {
			for (let i = 0; i < n; i++) {
				const j = (i + 1) % n;
				const state = aiMatch(n);
				state.players.get(i)!.paddle.offset = 1;
				state.players.get(j)!.paddle.offset = -1;
				const paddles = paddlesFor(state, state.arena.sides);
				const gap = segmentGap(paddles[i]!, paddles[j]!) - 2 * T.paddleRadius;
				expect(gap).toBeGreaterThan(-1e-3); // never overlapping
				expect(gap).toBeLessThan(0.01); // and close enough to seal the corner
			}
		}
	);

	it.each(PLAYER_COUNTS)('%i players: a paddle can cover most of its goal', (n) => {
		const state = aiMatch(n);
		const goal = state.arena.sides.findIndex((k) => k.type === 'goal');
		const pose = state.players.get(0)!.paddle;
		pose.offset = -1;
		const low = paddlesFor(state, state.arena.sides)[goal]!;
		pose.offset = 1;
		const high = paddlesFor(state, state.arena.sides)[goal]!;
		const covered = Math.hypot(high.b.x - low.a.x, high.b.y - low.a.y) + 2 * T.paddleRadius;
		expect(covered / worldSides(state.shape)[goal].length).toBeGreaterThan(0.85);
	});
});

describe('bumpers', () => {
	it('a ball fired straight into a corner bounces off the bumper instead of scoring', () => {
		const state = aiMatch(4);
		const corner = vertices(state.shape, { x: 0, y: 0 }, 1)[1];
		const colliders = buildColliders(state).filter((c) => c.tag.type !== 'paddle');
		const ball: Ball = { x: 0, y: 0, vx: corner.x, vy: corner.y };
		let result: StepResult = { hits: [] };
		let bumped = false;
		for (let i = 0; i < 120 && result.goal === undefined; i++) {
			result = stepBall(ball, 1 / 60, { colliders, speed: T.ballSpeed });
			bumped ||= result.hits.some((h) => h.type === 'bumper');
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
