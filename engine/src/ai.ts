/**
 * Computer opponents.
 */
import type { Side } from './geometry';
import { PADDLE_FRACTION, PADDLE_SPEED, paddleTravel, type Ball, type GoalEnds } from './physics';

export interface AiInput {
	side: Side;
	ends: GoalEnds;
	/** Current paddle position along the goal, -1..1. */
	offset: number;
	ball: Ball;
	dt: number;
	/**
	 * Where on its paddle it tries to meet the ball, -1..1. Off-center hits send the ball back at an
	 * angle; an AI that always hit dead-center would rally forever in even-sided arenas. Pick a new
	 * random aim after every paddle hit.
	 */
	aim?: number;
	/** Fraction of full paddle speed it moves at. Below 1 so a human can beat it. */
	skill?: number;
}

/**
 * When the ball is heading toward this goal, slide toward where it is along the goal; otherwise
 * drift back to the middle. Returns the new paddle offset.
 */
export function aiOffset({ side, ends, offset, ball, dt, aim = 0, skill = 0.7 }: AiInput): number {
	const travel = paddleTravel(side, ends);
	if (travel < 1e-6) return 0;
	const incoming = ball.vx * side.normal.x + ball.vy * side.normal.y < 0;
	const half = (side.length * PADDLE_FRACTION) / 2;
	const ballAlong = (ball.x - side.mid.x) * side.tangent.x + (ball.y - side.mid.y) * side.tangent.y;
	const target = incoming ? Math.max(-1, Math.min(1, (ballAlong - aim * half) / travel)) : 0;
	const maxStep = (PADDLE_SPEED * skill * dt) / travel;
	return offset + Math.max(-maxStep, Math.min(maxStep, target - offset));
}
