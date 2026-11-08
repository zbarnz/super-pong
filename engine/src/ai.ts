/**
 * Computer opponents.
 */
import type { Side } from './geometry';
import { paddleHalf, paddleTravel, type GoalEnds, type PaddlePose } from './paddle';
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
