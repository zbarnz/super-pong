/**
 * Paint: draw walls on the arena.
 *
 * Using it gives the player a few seconds and a bar of ink. Each stroke they drag across the
 * powerup area (zone.ts) becomes thin walls the ball bounces off; ink runs down with the length
 * painted. Paint outside the area doesn't appear: the pen lifts and a new stroke starts when it
 * comes back in. Paint fades away `PAINT.lifetime` seconds after it's laid down.
 *
 * Bots paint a shield in front of their own goal, across where the ball is heading, one stroke at
 * a time so you can watch it appear.
 */
import type { MatchEvent, MatchState, PlayerId } from './match';
import { alongOf, depthOf } from './paddle';
import type { CapsuleCollider } from './physics';
import type { Point } from './geometry';
import { worldSides } from './physics';
import { inPowerupArea } from './zone';

export const PAINT = Object.freeze({
	/** Total length of line a player can paint per use (world units; the arena is 2 across). */
	ink: 1.5,
	/** Half the thickness of a painted line. */
	penRadius: 0.012,
	/** Shorter moves than this are skipped, to keep the number of segments down. */
	minSegment: 0.03,
	/** Seconds a painted segment lasts. */
	lifetime: 12,
	/** Seconds over which it fades out at the end (it still blocks until it's gone). */
	fade: 1,
	/** How fast bots move their pen (world units per second). */
	botPenSpeed: 1.2
});

export interface PaintSegment {
	id: number;
	owner: PlayerId;
	a: Point;
	b: Point;
	/** Match time (`MatchState.time`) when it disappears. */
	expires: number;
}

/** A painter's progress, kept on their active Paint effect. */
export interface PaintProgress {
	/** Ink left (world units of line). */
	ink: number;
	/** Where the pen is, if it's down. */
	pen?: Point;
	/** Bots: the shield they're drawing, in their own goal's frame. */
	plan?: { fromAlong: number; toAlong: number; depth: number; drawn: number };
}

function activePaint(state: MatchState, id: PlayerId) {
	return state.powerups.effects.find((e) => e.kind === 'paint' && e.owner === id && e.paint);
}

/** Whether a dot of paint centered at `p` is allowed. */
export function canPaintAt(state: MatchState, p: Point): boolean {
	return inPowerupArea(worldSides(state.shape), state.arena.sides, state.tuning, state.powerupConfig, p, PAINT.penRadius);
}

/**
 * Move `id`'s pen to `p` (or lift it with `null`). While the pen is down, the line from the last
 * point to this one is painted, as far as their ink allows. Does nothing unless they're painting.
 */
export function paint(state: MatchState, id: PlayerId, p: Point | null): MatchEvent[] {
	const effect = activePaint(state, id);
	const progress = effect?.paint;
	if (!progress || progress.ink <= 0) return [];
	if (!p || !canPaintAt(state, p)) {
		progress.pen = undefined;
		return [];
	}
	if (!progress.pen) {
		progress.pen = { x: p.x, y: p.y };
		return [];
	}

	const from = progress.pen;
	let to = { x: p.x, y: p.y };
	let length = Math.hypot(to.x - from.x, to.y - from.y);
	if (length < PAINT.minSegment) return [];
	if (length > progress.ink) {
		// Out of ink partway: paint as far as it goes.
		const k = progress.ink / length;
		to = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
		length = progress.ink;
	}
	// Never paint across the ball (it would end up inside the wall).
	const clearance = state.tuning.ballRadius + PAINT.penRadius;
	if (segmentDistance(state.ball, from, to) < clearance) {
		progress.pen = undefined;
		return [];
	}

	const segment: PaintSegment = {
		id: state.powerups.nextId++,
		owner: id,
		a: from,
		b: to,
		expires: state.time + PAINT.lifetime
	};
	state.powerups.paint.push(segment);
	progress.ink = Math.max(0, progress.ink - length);
	progress.pen = to;
	return [{ type: 'painted', player: id, id: segment.id }];
}

/** Painted walls as colliders for the ball. */
export function paintColliders(state: MatchState): CapsuleCollider[] {
	return state.powerups.paint.map((s) => ({
		shape: 'capsule',
		tag: { type: 'obstacle', id: `paint:${s.id}` },
		a: s.a,
		b: s.b,
		radius: PAINT.penRadius
	}));
}

/** Expire old paint and let bots draw. */
export function stepPaint(state: MatchState, dt: number): MatchEvent[] {
	state.powerups.paint = state.powerups.paint.filter((s) => s.expires > state.time);
	const events: MatchEvent[] = [];
	for (const effect of state.powerups.effects) {
		if (effect.kind !== 'paint' || !effect.paint) continue;
		const player = state.players.get(effect.owner);
		if (player?.ai) events.push(...botPaint(state, effect.owner, effect.paint, dt));
	}
	return events;
}

/**
 * Bot painting: a straight shield parallel to its own goal, just inside the powerup area, centered
 * where the ball is heading (or where it is), as long as the ink allows. Drawn progressively.
 */
function botPaint(state: MatchState, id: PlayerId, progress: PaintProgress, dt: number): MatchEvent[] {
	const kinds = state.arena.sides;
	const mine = kinds.findIndex((k) => k.type === 'goal' && k.player === id);
	if (mine < 0 || progress.ink <= 0) return [];
	const side = worldSides(state.shape)[mine];
	const toWorld = (along: number, depth: number) => ({
		x: side.mid.x + side.tangent.x * along + side.normal.x * depth,
		y: side.mid.y + side.tangent.y * along + side.normal.y * depth
	});

	if (!progress.plan) {
		// Closest line to our goal that's still paintable.
		let depth = 0;
		while (depth < 1.5 && !canPaintAt(state, toWorld(0, depth))) depth += 0.01;
		depth += 0.02;
		// Where will the ball cross that line? Otherwise, wherever it is now.
		let center = alongOf(side, state.ball);
		const vn = state.ball.vx * side.normal.x + state.ball.vy * side.normal.y;
		if (vn < 0) {
			const t = (depthOf(side, state.ball) - depth) / -vn;
			if (t > 0) center = alongOf(side, { x: state.ball.x + state.ball.vx * t, y: state.ball.y + state.ball.vy * t });
		}
		// As wide as the ink allows, but only where it's paintable.
		const half = progress.ink / 2;
		let from = center - half;
		let to = center + half;
		while (from < to && !canPaintAt(state, toWorld(from, depth))) from += 0.01;
		while (to > from && !canPaintAt(state, toWorld(to, depth))) to -= 0.01;
		progress.plan = { fromAlong: from, toAlong: to, depth, drawn: 0 };
	}

	const plan = progress.plan;
	const length = plan.toAlong - plan.fromAlong;
	if (length <= 0 || plan.drawn >= length) return [];
	plan.drawn = Math.min(length, plan.drawn + PAINT.botPenSpeed * dt);
	return paint(state, id, toWorld(plan.fromAlong + plan.drawn, plan.depth));
}

/** Remove all paint (e.g. when the arena changes shape). */
export function clearPaint(state: MatchState): void {
	state.powerups.paint = [];
	for (const e of state.powerups.effects) if (e.paint) e.paint.pen = undefined;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy;
	const k = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
	return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}
