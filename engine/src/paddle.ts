/**
 * Paddle geometry. A paddle guards one goal. Normally it slides along a lane in front of the goal
 * (`offset`, -1..1 of the lane). With Free Roam it can go anywhere (`along`, in world units), and
 * turn (`angle`). Everything is measured in the frame of its own goal, so it moves with the arena
 * when the arena spins.
 */
import type { SideKind } from './arena';
import type { Point, Side } from './geometry';
import { DEFAULT_TUNING, type Tuning } from './tuning';

export interface PaddlePose {
	/** Position along the goal, -1..1 (positive = toward the side's end vertex). */
	offset: number;
	/** 1 = normal length. */
	lengthScale: number;
	/** Distance from the goal line to the paddle's center. */
	depth: number;
	/** Turn relative to the goal line, radians (0 = parallel to it). */
	angle: number;
	/**
	 * Free placement (Free Roam): distance of the center along the goal from its middle, in world
	 * units. When set, it replaces `offset` and the lane limits.
	 */
	along?: number;
}

export function defaultPose(tuning: Tuning = DEFAULT_TUNING): PaddlePose {
	return { offset: 0, lengthScale: 1, depth: tuning.paddleInset, angle: 0 };
}

export interface Paddle {
	a: Point;
	b: Point;
	center: Point;
	/** Half the segment length (not counting the rounded caps). */
	half: number;
	/** Direction from a to b, and the direction the paddle's face points (into the arena). */
	tangent: Point;
	normal: Point;
}

/** What's at each end of a goal: another goal or a wall, and the bumper radius there (0 = none). */
export interface GoalEnds {
	neighbourA: 'goal' | 'wall';
	neighbourB: 'goal' | 'wall';
	bumperA: number;
	bumperB: number;
}

/**
 * Describe the ends of goal `i`. `bumperRadius(v)` gives the bumper radius at vertex v
 * (0 where there's none); the match supplies it so powerups can resize or remove bumpers.
 */
export function goalEnds<P>(kinds: SideKind<P>[], i: number, bumperRadius: (vertex: number) => number): GoalEnds {
	const n = kinds.length;
	return {
		neighbourA: nearestSide(kinds, i - 1, -1),
		neighbourB: nearestSide(kinds, i + 1, 1),
		bumperA: bumperRadius(i),
		bumperB: bumperRadius((i + 1) % n)
	};
}

/** First side from `start` stepping by `step`, skipping sides that are mid-collapse ('none'). */
function nearestSide<P>(kinds: SideKind<P>[], start: number, step: 1 | -1): 'goal' | 'wall' {
	const n = kinds.length;
	for (let k = 0; k < n; k++) {
		const s = kinds[(((start + step * k) % n) + n) % n];
		if (s.type !== 'none') return s.type;
	}
	return 'wall';
}

/**
 * How close (along the goal) a paddle's segment end may get to a corner.
 *  - Next to a wall: right up to it, like classic pong, so the ball can't slip past.
 *  - Next to another goal: as far as possible without crossing the neighbour's paddle lane
 *    (two paddles pushed into the same corner meet cap to cap and seal it off), and never
 *    touching the bumper in that corner.
 */
function cornerClearance(angle: number, neighbour: 'goal' | 'wall', bumper: number, depth: number, radius: number): number {
	if (neighbour === 'wall') return radius + 0.012;
	const half = Math.max(angle, 0.3) / 2;
	// Distance from the corner (along the goal) to where the two paddle lanes cross.
	const lanesMeet = depth / Math.tan(half);
	// Two paddle ends `d` past that crossing are 2·d·sin(half) apart, so their rounded caps
	// just touch when d = r / sin(half).
	const d = radius / Math.sin(half) + 0.002;
	// Keep the paddle's cap off the bumper. With the default sizes the lane already passes in
	// front of the bumper, so this only matters for deep paddles or big bumpers.
	const reach = bumper + radius;
	const clearBumper = depth < reach ? Math.sqrt(reach * reach - depth * depth) : 0;
	return Math.max(lanesMeet + d, clearBumper);
}

export function paddleHalf(side: Side, pose: PaddlePose, tuning: Tuning = DEFAULT_TUNING): number {
	return (side.length * tuning.paddleFraction * pose.lengthScale) / 2;
}

/** How far a paddle's center can travel from the middle of its goal, in world units. */
export function paddleTravel(side: Side, ends: GoalEnds, pose: PaddlePose, tuning: Tuning = DEFAULT_TUNING): number {
	const half = paddleHalf(side, pose, tuning);
	const r = tuning.paddleRadius;
	const clearance = Math.max(
		cornerClearance(side.angleA, ends.neighbourA, ends.bumperA, pose.depth, r),
		cornerClearance(side.angleB, ends.neighbourB, ends.bumperB, pose.depth, r)
	);
	return Math.max(0, side.length / 2 - half - clearance);
}

/** Where the paddle's center is along its goal, in world units from the goal's middle. */
export function alongPosition(side: Side, ends: GoalEnds, pose: PaddlePose, tuning: Tuning = DEFAULT_TUNING): number {
	return pose.along ?? Math.max(-1, Math.min(1, pose.offset)) * paddleTravel(side, ends, pose, tuning);
}

export function paddleFor(side: Side, ends: GoalEnds, pose: PaddlePose, tuning: Tuning = DEFAULT_TUNING): Paddle {
	const half = paddleHalf(side, pose, tuning);
	const along = alongPosition(side, ends, pose, tuning);
	const center = {
		x: side.mid.x + side.tangent.x * along + side.normal.x * pose.depth,
		y: side.mid.y + side.tangent.y * along + side.normal.y * pose.depth
	};
	const c = Math.cos(pose.angle);
	const s = Math.sin(pose.angle);
	const tangent = { x: side.tangent.x * c - side.tangent.y * s, y: side.tangent.x * s + side.tangent.y * c };
	const normal = { x: side.normal.x * c - side.normal.y * s, y: side.normal.x * s + side.normal.y * c };
	return {
		a: { x: center.x - tangent.x * half, y: center.y - tangent.y * half },
		b: { x: center.x + tangent.x * half, y: center.y + tangent.y * half },
		center,
		half,
		tangent,
		normal
	};
}

/** Distance of `p` in front of the goal line (into the arena). */
export function depthOf(side: Side, p: Point): number {
	return (p.x - side.a.x) * side.normal.x + (p.y - side.a.y) * side.normal.y;
}

/** Position of `p` along the goal, measured from its middle (positive = toward the side's end vertex). */
export function alongOf(side: Side, p: Point): number {
	return (p.x - side.mid.x) * side.tangent.x + (p.y - side.mid.y) * side.tangent.y;
}
