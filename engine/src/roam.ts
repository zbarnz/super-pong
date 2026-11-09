/**
 * Free Roam movement rules, shared by the server simulation and client-side prediction.
 *
 * A roaming paddle can go anywhere in the arena and turn, as long as it stays:
 *  - inside the arena (clear of every side),
 *  - out of the zone directly in front of each enemy goal: `tuning.roamEnemyZone` deep, across the
 *    middle `ENEMY_ZONE_WIDTH` of the goal (the corners between goals stay open),
 *  - off the bumpers,
 * It can turn all the way round (both faces of a paddle aim the ball).
 * Moves that would break a rule slide along it instead, the way a character slides along a wall.
 */
import type { SideKind } from './arena';
import type { Point, Side } from './geometry';
import { alongOf, alongPosition, depthOf, goalEnds, paddleFor, paddleTravel, type GoalEnds, type PaddlePose } from './paddle';
import type { Tuning } from './tuning';

export interface RoamContext {
	sides: Side[];
	kinds: SideKind<unknown>[];
	/** Index of the roaming player's own goal. */
	mine: number;
	ends: GoalEnds;
	tuning: Tuning;
	/** Bumper radius at each vertex (0 = none). */
	bumpers: number[];
}

export function roamContext<P>(
	sides: Side[],
	kinds: SideKind<P>[],
	mine: number,
	tuning: Tuning,
	bumperRadius: (vertex: number) => number
): RoamContext {
	return {
		sides,
		kinds,
		mine,
		ends: goalEnds(kinds, mine, bumperRadius),
		tuning,
		bumpers: sides.map((_, v) => bumperRadius(v))
	};
}

/** A small extra gap so paddles never sit exactly on a limit. */
const SKIN = 0.004;
/** The enemy zone covers this fraction of the enemy goal's width, centered. */
const ENEMY_ZONE_WIDTH = 0.8;
/** Points sampled along the paddle when checking it against enemy zones. */
const SAMPLES = 8;

/** Whether a roaming paddle at `pose` breaks no rules. */
export function roamValid(ctx: RoamContext, pose: PaddlePose): boolean {
	const { tuning } = ctx;
	const p = paddleFor(ctx.sides[ctx.mine], ctx.ends, pose, tuning);
	const r = tuning.paddleRadius;

	for (let j = 0; j < ctx.sides.length; j++) {
		const kind = ctx.kinds[j];
		if (kind.type === 'none') continue;
		const s = ctx.sides[j];
		// Inside the arena: sides are straight lines, so checking both ends covers the whole paddle.
		if (Math.min(depthOf(s, p.a), depthOf(s, p.b)) < r + SKIN) return false;
		// Out of the zone in front of an enemy goal.
		if (kind.type === 'goal' && j !== ctx.mine) {
			const halfWidth = (s.length / 2) * ENEMY_ZONE_WIDTH;
			for (let k = 0; k <= SAMPLES; k++) {
				const q = { x: p.a.x + ((p.b.x - p.a.x) * k) / SAMPLES, y: p.a.y + ((p.b.y - p.a.y) * k) / SAMPLES };
				if (depthOf(s, q) < tuning.roamEnemyZone && Math.abs(alongOf(s, q)) < halfWidth + r) return false;
			}
		}
	}
	for (let v = 0; v < ctx.bumpers.length; v++) {
		const radius = ctx.bumpers[v];
		if (radius > 0 && segmentDistance(ctx.sides[v].a, p.a, p.b) < radius + r + SKIN) return false;
	}
	return true;
}

/** How a roaming paddle wants to move this tick, in its own goal's frame (world units and radians). */
export interface RoamDelta {
	along: number;
	depth: number;
	angle: number;
}

/**
 * Move a roaming paddle by up to `delta`. If the full move breaks a rule, try the parts of it
 * that don't (so it slides along limits). If it's somehow already out of bounds (the arena just
 * changed shape), it heads back toward its goal line until it's legal again.
 */
export function roamStep(ctx: RoamContext, pose: PaddlePose, delta: RoamDelta): PaddlePose {
	const { tuning } = ctx;
	const along = pose.along ?? alongPosition(ctx.sides[ctx.mine], ctx.ends, pose, tuning);
	const base: PaddlePose = { ...pose, along };
	if (!roamValid(ctx, base)) return recover(ctx, base, Math.max(Math.abs(delta.along), Math.abs(delta.depth)));

	const clampAngle = wrapAngle;
	const tries: [number, number, number][] = [
		[1, 1, 1],
		[1, 1, 0],
		[1, 0, 1],
		[0, 1, 1],
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1]
	];
	for (const [a, d, t] of tries) {
		if (!a && !d && !t) continue;
		const next: PaddlePose = {
			...base,
			along: along + delta.along * a,
			depth: base.depth + delta.depth * d,
			angle: clampAngle(base.angle + delta.angle * t)
		};
		if ((a && delta.along) || (d && delta.depth) || (t && delta.angle)) {
			if (roamValid(ctx, next)) return next;
		}
	}
	return base;
}

/**
 * The lane position a roaming paddle returns to: on its goal line, straight, as close as the lane
 * allows. "Straight" is whichever of 0 or half a turn is nearer: a paddle looks and plays the same
 * either way round, so it never spins further than a quarter turn to get home.
 */
export function homePose(ctx: RoamContext, pose: PaddlePose): { along: number; depth: number; angle: number } {
	const { tuning } = ctx;
	const lane: PaddlePose = { ...pose, depth: tuning.paddleInset, angle: 0, along: undefined };
	const travel = paddleTravel(ctx.sides[ctx.mine], ctx.ends, lane, tuning);
	const along = pose.along ?? 0;
	const straight = Math.round(pose.angle / Math.PI) * Math.PI;
	return { along: Math.max(-travel, Math.min(travel, along)), depth: tuning.paddleInset, angle: straight };
}

/** An angle in (-π, π]. */
export function wrapAngle(a: number): number {
	return Math.atan2(Math.sin(a), Math.cos(a));
}

/** Step `pose` toward `target` by at most `step` (world units) and `turn` (radians). Ignores the roam rules. */
export function glide(pose: PaddlePose, target: { along: number; depth: number; angle: number }, step: number, turn: number): PaddlePose {
	const toward = (from: number, to: number, max: number) => from + Math.max(-max, Math.min(max, to - from));
	return {
		...pose,
		along: toward(pose.along ?? 0, target.along, step),
		depth: toward(pose.depth, target.depth, step),
		angle: toward(pose.angle, target.angle, turn)
	};
}

/** Head for the middle of our own goal line, which is always legal. */
function recover(ctx: RoamContext, pose: PaddlePose, step: number): PaddlePose {
	const s = Math.max(step, ctx.tuning.paddleSpeed / 60);
	return glide(pose, { along: 0, depth: ctx.tuning.paddleInset, angle: 0 }, s, s * 3);
}

function segmentDistance(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy;
	const k = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
	return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}
