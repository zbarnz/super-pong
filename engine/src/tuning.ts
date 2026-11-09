/**
 * Every physics number in one place. A match carries its own copy (`MatchState.tuning`), so
 * powerups and game modes change data rather than code. Sizes are in world units, where the
 * arena's circumradius is 1; speeds are radii per second.
 */
export interface Tuning {
	ballRadius: number;
	/** Ball speed for the first part of every rally. */
	ballSpeed: number;
	/** Seconds into a rally before the ball starts speeding up. */
	speedupAfter: number;
	/** Extra speed per second after that, as a fraction of `ballSpeed`. */
	speedupPerSecond: number;
	maxSpeedMultiplier: number;
	/** Steepest angle (from straight back out) a paddle sends the ball when hit on its tip. */
	maxBounceAngle: number;

	/** Paddle length as a fraction of its goal. */
	paddleFraction: number;
	/** Default distance from the goal line to the paddle's center line. */
	paddleInset: number;
	/** Paddles are capsules: a segment with rounded ends of this radius. */
	paddleRadius: number;
	paddleSpeed: number;
	/** Free Roam: how far in front of each enemy goal is off limits to a roaming paddle. */
	roamEnemyZone: number;
	/** Free Roam: how fast a paddle turns (rad/s) and how far it can turn either way from its goal line. */
	roamTurnSpeed: number;
	roamMaxAngle: number;

	bumperRadius: number;

	/**
	 * A paddle hit this soon after the previous one is a pinch (the ball wedged between two
	 * neighbouring paddles), not a return. Those bounce off cleanly instead of being aimed, and a
	 * ball bouncing off clean surfaces always works its way out of a corner.
	 */
	reboundWindow: number;
	/**
	 * Safety net: a ball that collides more than `jamLimit` times in quick succession (a leaky
	 * count with a `jamMemory`-second memory) is wedged somewhere and gets sent back toward the center.
	 */
	jamLimit: number;
	jamMemory: number;

	/** Computer players move at this fraction of full paddle speed. */
	aiSkill: number;
}

export const DEFAULT_TUNING: Readonly<Tuning> = Object.freeze({
	ballRadius: 0.019,
	ballSpeed: 0.85,
	speedupAfter: 60,
	speedupPerSecond: 0.0025, // +15% per minute
	maxSpeedMultiplier: 2.5,
	maxBounceAngle: (55 * Math.PI) / 180,

	paddleFraction: 0.28,
	paddleInset: 0.047,
	paddleRadius: 0.013,
	paddleSpeed: 1.3,
	roamEnemyZone: 0.16,
	roamTurnSpeed: 3,
	roamMaxAngle: (75 * Math.PI) / 180,

	bumperRadius: 0.031,

	reboundWindow: 0.2,
	jamLimit: 8,
	jamMemory: 0.3,

	aiSkill: 0.7
});

/** Ball speed `elapsed` seconds into a rally: steady at first, then creeping up to a cap. */
export function ballSpeedAt(elapsed: number, tuning: Tuning = DEFAULT_TUNING): number {
	const extra = Math.max(0, elapsed - tuning.speedupAfter) * tuning.speedupPerSecond;
	return tuning.ballSpeed * Math.min(1 + extra, tuning.maxSpeedMultiplier);
}
