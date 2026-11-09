/**
 * Computer opponents.
 */
import type { Side } from './geometry';
import { alongOf, depthOf, paddleHalf, paddleTravel, type GoalEnds, type PaddlePose } from './paddle';
import type { Ball } from './physics';
import { DEFAULT_TUNING, type Tuning } from './tuning';

export interface AiInput {
	side: Side;
	ends: GoalEnds;
	pose: PaddlePose;
	ball: Ball;
	dt: number;
	/**
	 * Where on its paddle it tries to meet the ball, -1..1. Off-center hits send the ball back at an
	 * angle; an AI that always hit dead-center would rally forever in even-sided arenas. Pick a new
	 * random aim after every paddle hit.
	 */
	aim?: number;
	tuning?: Tuning;
}

/**
 * When the ball is heading toward this goal, slide toward where it is along the goal; otherwise
 * drift back to the middle. Moves at `tuning.aiSkill` of full paddle speed. Returns the new offset.
 */
export function aiOffset({ side, ends, pose, ball, dt, aim = 0, tuning = DEFAULT_TUNING }: AiInput): number {
	const travel = paddleTravel(side, ends, pose, tuning);
	if (travel < 1e-6) return 0;
	const incoming = ball.vx * side.normal.x + ball.vy * side.normal.y < 0;
	const half = paddleHalf(side, pose, tuning);
	const ballAlong = (ball.x - side.mid.x) * side.tangent.x + (ball.y - side.mid.y) * side.tangent.y;
	const target = incoming ? Math.max(-1, Math.min(1, (ballAlong - aim * half) / travel)) : 0;
	const maxStep = (tuning.paddleSpeed * tuning.aiSkill * dt) / travel;
	return pose.offset + Math.max(-maxStep, Math.min(maxStep, target - pose.offset));
}

export interface RoamInput extends AiInput {
	/** Deepest this paddle may go right now (see `maxDepth`). */
	maxDepth: number;
}

/** How far ahead (seconds) a roaming bot looks along the ball's path for somewhere to meet it. */
const ROAM_LOOKAHEAD = 2;
const ROAM_STEP = 1 / 30;
/** While the ball heads away, a roaming bot waits this fraction of the way to its deepest spot. */
const ROAM_READY = 0.4;

/**
 * Computer player with Free Roam: it can leave its goal line, so it goes to meet the ball.
 *
 *  - Ball heading its way: follow the ball's straight-line path ahead and pick the earliest point
 *    the paddle can reach in time, at a depth it's allowed to be. Meeting the ball early gives
 *    opponents less time to react, and lets it cut off balls headed for a neighbour's goal.
 *    It only meets balls coming at the paddle's face, so it never knocks one into its own goal.
 *  - Ball heading away: move partway out and track it sideways, ready to pounce.
 *  - Ball got behind the paddle: retreat to the goal line and defend normally.
 *
 * Paths are re-planned every tick, so bounces off walls or other paddles are picked up as they happen.
 * Returns the paddle's new offset and depth.
 */
export function aiFreeRoam({ side, ends, pose, ball, dt, aim = 0, tuning = DEFAULT_TUNING, maxDepth }: RoamInput): {
	offset: number;
	depth: number;
} {
	const speed = tuning.paddleSpeed * tuning.aiSkill;
	const inset = tuning.paddleInset;
	const half = paddleHalf(side, pose, tuning);
	const travelAt = (depth: number) => paddleTravel(side, ends, { ...pose, depth }, tuning);
	const currentAlong = pose.offset * travelAt(pose.depth);
	/** Paddle-center depth that puts its face against a ball at depth `d`. */
	const meet = (d: number) => d - tuning.ballRadius - tuning.paddleRadius;

	const ballDepth = depthOf(side, ball);
	const incoming = ball.vx * side.normal.x + ball.vy * side.normal.y < 0;
	let target = { depth: inset + (maxDepth - inset) * ROAM_READY, along: alongOf(side, ball) };

	if (meet(ballDepth) < pose.depth) {
		// The ball is level with or behind the paddle: get back and defend the goal.
		target = { depth: inset, along: alongOf(side, ball) - aim * half };
	} else if (incoming) {
		target = { depth: inset, along: alongOf(side, ball) - aim * half }; // fallback: classic defense
		for (let t = ROAM_STEP; t <= ROAM_LOOKAHEAD; t += ROAM_STEP) {
			const p = { x: ball.x + ball.vx * t, y: ball.y + ball.vy * t };
			const depth = meet(depthOf(side, p));
			if (depth < inset) break; // it'll reach the goal line first; the fallback covers that
			if (depth > maxDepth) continue; // still too far out to reach
			const along = alongOf(side, p) - aim * half;
			if (Math.abs(along) > travelAt(depth)) continue; // outside the room at that depth
			const needed = Math.max(Math.abs(depth - pose.depth), Math.abs(along - currentAlong)) / speed;
			if (needed <= t) {
				target = { depth, along };
				break;
			}
		}
	}

	const step = speed * dt;
	const depth = pose.depth + Math.max(-step, Math.min(step, Math.min(maxDepth, Math.max(inset, target.depth)) - pose.depth));
	const travel = travelAt(depth);
	const along = currentAlong + Math.max(-step, Math.min(step, target.along - currentAlong));
	const offset = travel > 1e-6 ? Math.max(-1, Math.min(1, along / travel)) : 0;
	return { offset, depth };
}
