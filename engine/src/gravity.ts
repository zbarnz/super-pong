/**
 * Gravity Well: a point on the arena that pulls balls toward it, bending their paths.
 *
 * Two guarantees:
 *  - It never changes a ball's speed. The pull only ever acts sideways to the ball's direction of
 *    travel (and the ball is held at the rally speed anyway).
 *  - It can never capture a ball. Holding a ball in a circle of radius r around the well takes a
 *    sideways pull of speed²/r. The pull here is capped below that (`GRAVITY.captureLimit` of it) at
 *    every distance, so a ball can only bend around the well and swing back out, never orbit or
 *    spiral in. (With the pull below that, the angle between the ball's path and "straight out
 *    from the well" can only ever shrink, so it always ends up heading away.)
 */
import type { Ball } from './physics';

export interface GravityWell {
	x: number;
	y: number;
	/** 0..1: fades in when placed and out before it ends. */
	strength: number;
}

export const GRAVITY = Object.freeze({
	/** Pull strength: sideways acceleration is `pull / distance²` (before the capture cap). */
	pull: 0.06,
	/** Fraction of the orbit-holding pull it can ever reach (must stay below 1 to never capture). */
	captureLimit: 0.6,
	/** Wells this close to the ball are ignored for one step (avoids a singularity right on top). */
	minDistance: 0.02,
	/** Wells within this distance of the ball share one well's worth of pull. */
	crowdRadius: 0.6
});

/**
 * Bend `ball`'s velocity toward the wells over `dt` seconds, keeping its speed. The total sideways
 * pull is capped so the ball can't be captured by the nearest well.
 */
export function applyGravity(ball: Ball, wells: GravityWell[], dt: number): void {
	if (!wells.length) return;
	const speed = Math.hypot(ball.vx, ball.vy);
	if (speed < 1e-9) return;
	const dirX = ball.vx / speed;
	const dirY = ball.vy / speed;

	let ax = 0;
	let ay = 0;
	let nearest = Infinity;
	for (const w of wells) {
		if (w.strength <= 0) continue;
		const dx = w.x - ball.x;
		const dy = w.y - ball.y;
		const r = Math.hypot(dx, dy);
		if (r < GRAVITY.minDistance) continue;
		nearest = Math.min(nearest, r);
		const pull = Math.min(GRAVITY.pull / (r * r), (GRAVITY.captureLimit * speed * speed) / r) * w.strength;
		// Only the part of the pull that's sideways to the ball's travel: it turns the ball, never speeds it up.
		const fx = (dx / r) * pull;
		const fy = (dy / r) * pull;
		const along = fx * dirX + fy * dirY;
		ax += fx - along * dirX;
		ay += fy - along * dirY;
	}
	if (nearest === Infinity) return;

	// Several wells together still can't out-pull the capture limit of the nearest one, and a cluster
	// of wells shares that limit (otherwise they can hand the ball around between them for a while).
	const crowd = Math.max(1, wells.filter((w) => w.strength > 0 && Math.hypot(w.x - ball.x, w.y - ball.y) < GRAVITY.crowdRadius).length);
	const limit = (GRAVITY.captureLimit * speed * speed) / nearest / crowd;
	const a = Math.hypot(ax, ay);
	if (a > limit) {
		ax *= limit / a;
		ay *= limit / a;
	}

	const vx = ball.vx + ax * dt;
	const vy = ball.vy + ay * dt;
	const v = Math.hypot(vx, vy);
	ball.vx = (vx / v) * speed;
	ball.vy = (vy / v) * speed;
}
