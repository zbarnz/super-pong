/**
 * Computer opponents.
 */
import type { Point, Side } from './geometry';
import { alongOf, depthOf, paddleHalf, paddleTravel, type GoalEnds, type PaddlePose } from './paddle';
import { roamValid, type RoamContext } from './roam';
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

/** An enemy goal a roaming bot might aim at, and where that enemy's paddle is. */
export interface AimTarget {
	side: Side;
	paddleCenter?: Point;
}

export interface RoamAiInput {
	ctx: RoamContext;
	pose: PaddlePose;
	ball: Ball;
	targets: AimTarget[];
}

/**
 * How roaming bots play, tuned by simulation: a bot with these settings concedes fewer goals than a
 * normal bot at every arena size from 2 to 12 players, and sets up more goals in most. Bolder
 * settings (waiting further out, meeting the ball deeper, turning harder to aim) all did worse,
 * mostly in crowded arenas where the ball changes direction often.
 */
export const ROAM_AI = {
	/** How far ahead (seconds) it looks along the ball's path for somewhere to meet it. */
	lookahead: 2,
	step: 1 / 30,
	/** While the ball heads away, it waits this far out from its goal line. */
	readyDepth: 0.047,
	/** It won't go further than this from its goal line to meet the ball. */
	maxInterceptDepth: 0.2,
	/**
	 * It turns at most this far (radians, ~14°) to aim a return. Turning hard shrinks how much of
	 * the ball's path the paddle covers, which costs goals.
	 */
	maxAimAngle: 0.25
};

/**
 * Where a computer player with Free Roam wants its paddle (along, depth and angle in its goal's
 * frame). The match moves it there at paddle speed, sliding along the roam limits.
 *
 *  - Ball heading its way: follow the ball's straight-line path ahead and pick the earliest point
 *    it can reach in time where the paddle would be legal. Meeting the ball early gives opponents
 *    less time to react, and lets it cut off balls headed for a neighbour's goal.
 *  - It turns the paddle (a little) so a dead-center hit sends the ball toward the most open enemy
 *    goal: the one whose paddle is furthest from the spot it aims at.
 *  - Ball heading away: wait at `readyDepth`, tracking it sideways.
 *  - Ball behind the paddle: retreat to the goal line and defend normally.
 *
 * Re-planned every tick, so bounces are picked up as they happen.
 */
export function aiRoamTarget({ ctx, pose, ball, targets }: RoamAiInput): { along: number; depth: number; angle: number } {
	const { tuning } = ctx;
	const side = ctx.sides[ctx.mine];
	const speed = tuning.paddleSpeed * tuning.aiSkill;
	const reach = tuning.ballRadius + tuning.paddleRadius;
	const along = pose.along ?? 0;
	const ballAlong = alongOf(side, ball);
	const defend = { along: ballAlong, depth: tuning.paddleInset, angle: 0 };

	if (depthOf(side, ball) - reach < pose.depth) return defend; // the ball got behind us
	const incoming = ball.vx * side.normal.x + ball.vy * side.normal.y < 0;
	if (!incoming) return { along: ballAlong, depth: ROAM_AI.readyDepth, angle: 0 };

	for (let t = ROAM_AI.step; t <= ROAM_AI.lookahead; t += ROAM_AI.step) {
		const p = { x: ball.x + ball.vx * t, y: ball.y + ball.vy * t };
		if (depthOf(side, p) - reach < tuning.paddleInset) break; // reaches the goal line first: defend

		// Face the paddle toward where we want the ball to go, then put its center so the ball hits dead on.
		const goal = bestAim(p, targets);
		const angle = goal ? faceAngle(side, goal, p, Math.min(tuning.roamMaxAngle, ROAM_AI.maxAimAngle)) : 0;
		const nx = side.normal.x * Math.cos(angle) - side.normal.y * Math.sin(angle);
		const ny = side.normal.x * Math.sin(angle) + side.normal.y * Math.cos(angle);
		const center = { x: p.x - nx * reach, y: p.y - ny * reach };
		const candidate: PaddlePose = { ...pose, along: alongOf(side, center), depth: depthOf(side, center), angle };
		if (candidate.depth > ROAM_AI.maxInterceptDepth || !roamValid(ctx, candidate)) continue;

		const moveTime = Math.max(Math.abs(candidate.along! - along), Math.abs(candidate.depth - pose.depth)) / speed;
		const turnTime = Math.abs(angle - pose.angle) / tuning.roamTurnSpeed;
		if (Math.max(moveTime, turnTime) <= t) return { along: candidate.along!, depth: candidate.depth, angle };
	}
	return defend;
}

/** The spot on an enemy goal furthest from that enemy's paddle, across all enemies. */
function bestAim(from: Point, targets: AimTarget[]): Point | undefined {
	let best: Point | undefined;
	let bestGap = -Infinity;
	for (const { side, paddleCenter } of targets) {
		const paddleAlong = paddleCenter ? alongOf(side, paddleCenter) : 0;
		// Aim at the far end of the goal from their paddle (but not right into the corner).
		const aimAlong = (paddleAlong > 0 ? -1 : 1) * side.length * 0.3;
		const gap = Math.abs(aimAlong - paddleAlong);
		const point = { x: side.mid.x + side.tangent.x * aimAlong, y: side.mid.y + side.tangent.y * aimAlong };
		// Prefer open goals; slightly prefer nearer ones (less time for them to react).
		const score = gap - 0.2 * Math.hypot(point.x - from.x, point.y - from.y);
		if (score > bestGap) {
			bestGap = score;
			best = point;
		}
	}
	return best;
}

/** Paddle angle (relative to our goal line) whose face points from `from` toward `to`, within ±max. */
function faceAngle(side: Side, to: Point, from: Point, max: number): number {
	const want = Math.atan2(to.y - from.y, to.x - from.x);
	const base = Math.atan2(side.normal.y, side.normal.x);
	const diff = Math.atan2(Math.sin(want - base), Math.cos(want - base));
	return Math.max(-max, Math.min(max, diff));
}
