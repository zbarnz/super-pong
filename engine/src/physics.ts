/**
 * Ball and paddle physics for any arena shape.
 *
 * World units: the arena's circumradius is 1 and its center is the origin. Everything that needs
 * a size is a fraction of that radius, so the same rules work at any screen size (and on the server).
 */
import { BUMPER_RADIUS, hasBumper, type SideKind } from './arena';
import { sides as sideGeometry, vertices, type Point, type Shape, type Side } from './geometry';

export const BALL_RADIUS = 0.019;
/** Steepest angle (from straight back out) a paddle can send the ball when hit on its tip. */
export const MAX_BOUNCE_ANGLE = (55 * Math.PI) / 180;

/**
 * Ball speed. It stays constant for the first minute of a match (powerups are meant to be what
 * knocks players out), then creeps up very slowly so stalemates eventually end.
 */
export const BALL_SPEED = 0.85; // radii per second
export const SPEEDUP_AFTER = 60; // seconds of play before the ball starts speeding up
export const SPEEDUP_PER_SECOND = 0.0025; // +0.25% of base speed per second (+15% per minute)
export const MAX_SPEED_MULTIPLIER = 2.5;

/** Ball speed after `elapsed` seconds of play. */
export function ballSpeedAt(elapsed: number): number {
	const extra = Math.max(0, elapsed - SPEEDUP_AFTER) * SPEEDUP_PER_SECOND;
	return BALL_SPEED * Math.min(1 + extra, MAX_SPEED_MULTIPLIER);
}

/** Paddle length as a fraction of its goal. */
export const PADDLE_FRACTION = 0.28;
/** Distance from the goal line to the paddle's center line. */
export const PADDLE_INSET = 0.047;
/** Paddles are capsules: a segment with rounded ends of this radius. */
export const PADDLE_RADIUS = 0.013;
export const PADDLE_SPEED = 1.3; // radii per second

export interface Ball {
	x: number;
	y: number;
	vx: number;
	vy: number;
	/** Seconds since the ball last bounced off a paddle. */
	sincePaddle?: number;
	/** Recent collision count, decaying over time; see JAM_LIMIT. */
	jam?: number;
}

/**
 * A paddle hit this soon after the previous one is a pinch (e.g. the ball wedged between two
 * neighbouring paddles in a corner), not a return. Those bounce off cleanly instead of being
 * aimed, and a ball bouncing off clean surfaces always works its way out of a corner.
 */
export const REBOUND_WINDOW = 0.2;

/**
 * Safety net: a ball that collides this many times in quick succession (a leaky count with a
 * ~0.3s memory) is wedged somewhere. It gets sent back toward the center rather than freezing
 * the game.
 */
const JAM_LIMIT = 8;
const JAM_MEMORY = 0.3;

export interface Paddle {
	a: Point;
	b: Point;
	center: Point;
	/** Half the segment length (not counting the rounded caps). */
	half: number;
}

const ORIGIN: Point = { x: 0, y: 0 };
const dot = (ax: number, ay: number, bx: number, by: number) => ax * bx + ay * by;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** World-space sides of a shape (unit circumradius, centered on the origin). */
export function worldSides(shape: Shape): Side[] {
	return sideGeometry(shape, ORIGIN, 1);
}

/** What sits at each end of a goal: a bumper (another goal next door) or a wall. */
export interface GoalEnds {
	bumperA: boolean;
	bumperB: boolean;
}

export function goalEnds<P>(kinds: SideKind<P>[], i: number): GoalEnds {
	return { bumperA: hasBumper(kinds, i), bumperB: hasBumper(kinds, (i + 1) % kinds.length) };
}

/**
 * How close (along the goal) a paddle's segment end may get to a corner.
 *  - Next to a wall: right up to it, like classic pong, so the ball can't slip past.
 *  - Next to another goal: as far as possible without crossing the neighbour's paddle. Two
 *    paddles pushed into the same corner meet cap to cap and seal it off.
 */
function cornerClearance(angle: number, bumper: boolean): number {
	if (!bumper) return PADDLE_RADIUS + 0.012;
	const half = Math.max(angle, 0.3) / 2;
	// Distance from the corner (along the goal) to where the two paddle lanes cross.
	const lanesMeet = PADDLE_INSET / Math.tan(half);
	// Two paddle ends `d` past that crossing are 2·d·sin(half) apart, so their rounded caps
	// just touch when d = r / sin(half).
	const d = PADDLE_RADIUS / Math.sin(half) + 0.002;
	// No separate bumper limit is needed: the paddle lane passes in front of the bumper
	// (PADDLE_INSET > BUMPER_RADIUS + PADDLE_RADIUS), so a paddle can never touch it.
	return lanesMeet + d;
}

/** How far a paddle's center can travel from the middle of its goal, in world units. */
export function paddleTravel(side: Side, ends: GoalEnds): number {
	const half = (side.length * PADDLE_FRACTION) / 2;
	const clearance = Math.max(cornerClearance(side.angleA, ends.bumperA), cornerClearance(side.angleB, ends.bumperB));
	return Math.max(0, side.length / 2 - half - clearance);
}

/** Paddle for a goal, `offset` in -1..1 along the goal (positive = toward the side's end vertex). */
export function paddleFor(side: Side, ends: GoalEnds, offset: number): Paddle {
	const half = (side.length * PADDLE_FRACTION) / 2;
	const along = clamp(offset, -1, 1) * paddleTravel(side, ends);
	const center = {
		x: side.mid.x + side.tangent.x * along + side.normal.x * PADDLE_INSET,
		y: side.mid.y + side.tangent.y * along + side.normal.y * PADDLE_INSET
	};
	return {
		a: { x: center.x - side.tangent.x * half, y: center.y - side.tangent.y * half },
		b: { x: center.x + side.tangent.x * half, y: center.y + side.tangent.y * half },
		center,
		half
	};
}

/** Launch the ball from the center toward the middle of side `target`, give or take 20°. */
export function serve(ball: Ball, target: Side, speed = BALL_SPEED, random: () => number = Math.random): void {
	const base = Math.atan2(target.mid.y, target.mid.x);
	const angle = base + (random() - 0.5) * ((40 * Math.PI) / 180);
	ball.x = 0;
	ball.y = 0;
	ball.sincePaddle = Infinity;
	ball.jam = 0;
	ball.vx = Math.cos(angle) * speed;
	ball.vy = Math.sin(angle) * speed;
}

/** Reflect `ball`'s velocity off a surface with normal (nx, ny), if it's moving into it. */
function reflect(ball: Ball, nx: number, ny: number) {
	const vn = dot(ball.vx, ball.vy, nx, ny);
	if (vn < 0) {
		ball.vx -= 2 * vn * nx;
		ball.vy -= 2 * vn * ny;
	}
}

/** Something the ball bounced off during a step. */
export interface Hit {
	kind: 'paddle' | 'bumper' | 'wall';
	/** Side index for paddles (the goal it guards) and walls; vertex index for bumpers. */
	index: number;
}

export interface StepResult {
	/** Index of the goal side the ball went through, if any. */
	goal?: number;
	/** Every bounce this step, in order. */
	hits: Hit[];
}

/** Everything the ball can collide with, plus how it should move. */
export interface BallWorld<P> {
	shape: Shape;
	kinds: SideKind<P>[];
	/** `paddles[i]` guards side i (undefined for walls and empty sides). */
	paddles: (Paddle | undefined)[];
	/** Speed the ball travels at (see `ballSpeedAt`). Bounces change its direction, never its speed. */
	speed: number;
	/** Random source for the stuck-ball rescue. Pass a seeded one for repeatable matches. */
	random?: () => number;
}

/**
 * Advance the ball by `dt` seconds. Sub-steps keep a fast ball from tunnelling through thin
 * paddles. Stops early (returning `goal`) as soon as the ball is fully past a goal line.
 */
export function stepBall<P>(ball: Ball, dt: number, world: BallWorld<P>): StepResult {
	const { shape, kinds, paddles, speed, random = Math.random } = world;
	const sides = worldSides(shape);
	const bumpers = vertices(shape, ORIGIN, 1).flatMap((c, i) => (hasBumper(kinds, i) ? [{ c, i }] : []));
	const r = BALL_RADIUS;
	const current = Math.hypot(ball.vx, ball.vy);
	if (current > 1e-9) {
		ball.vx *= speed / current;
		ball.vy *= speed / current;
	}
	const steps = Math.max(1, Math.ceil((speed * dt) / (r * 0.5)));
	const h = dt / steps;
	const hits: Hit[] = [];

	for (let s = 0; s < steps; s++) {
		ball.sincePaddle = (ball.sincePaddle ?? Infinity) + h;
		ball.jam = (ball.jam ?? 0) * Math.exp(-h / JAM_MEMORY);
		ball.x += ball.vx * h;
		ball.y += ball.vy * h;

		// Sides: walls bounce, goals score once the ball is fully past the line.
		for (let i = 0; i < sides.length; i++) {
			const side = sides[i];
			const kind = kinds[i];
			if (kind.type === 'none' || side.length < 1e-6) continue;
			const d = dot(ball.x - side.a.x, ball.y - side.a.y, side.normal.x, side.normal.y);
			if (kind.type === 'wall') {
				if (d < r) {
					if (dot(ball.vx, ball.vy, side.normal.x, side.normal.y) < 0) hits.push({ kind: 'wall', index: i });
					reflect(ball, side.normal.x, side.normal.y);
					ball.x += side.normal.x * (r - d);
					ball.y += side.normal.y * (r - d);
					ball.jam++;
				}
			} else if (d < -r) {
				return { goal: i, hits };
			}
		}

		// Bumpers: plain circular reflection.
		const br = BUMPER_RADIUS;
		for (const { c, i } of bumpers) {
			const dx = ball.x - c.x;
			const dy = ball.y - c.y;
			const dist = Math.hypot(dx, dy);
			if (dist < r + br && dist > 1e-9) {
				const nx = dx / dist;
				const ny = dy / dist;
				if (dot(ball.vx, ball.vy, nx, ny) < 0) hits.push({ kind: 'bumper', index: i });
				reflect(ball, nx, ny);
				ball.x = c.x + nx * (r + br);
				ball.y = c.y + ny * (r + br);
				ball.jam++;
			}
		}

		// Paddles: capsule collision. A hit on the face sends the ball back at an angle that
		// depends on where it struck, like classic pong; a hit on a rounded end just reflects.
		for (let i = 0; i < paddles.length; i++) {
			const p = paddles[i];
			if (!p) continue;
			const side = sides[i];
			const ex = p.b.x - p.a.x;
			const ey = p.b.y - p.a.y;
			const len2 = ex * ex + ey * ey || 1;
			const k = clamp(dot(ball.x - p.a.x, ball.y - p.a.y, ex, ey) / len2, 0, 1);
			const qx = p.a.x + ex * k;
			const qy = p.a.y + ey * k;
			const dx = ball.x - qx;
			const dy = ball.y - qy;
			const dist = Math.hypot(dx, dy);
			if (dist >= r + PADDLE_RADIUS || dist < 1e-9) continue;

			const nx = dx / dist;
			const ny = dy / dist;
			if (dot(ball.vx, ball.vy, nx, ny) < 0) {
				const facing = dot(nx, ny, side.normal.x, side.normal.y) > 0.5;
				const pinched = ball.sincePaddle < REBOUND_WINDOW;
				ball.sincePaddle = 0;
				if (facing && !pinched) {
					const along = dot(ball.x - p.center.x, ball.y - p.center.y, side.tangent.x, side.tangent.y);
					const angle = clamp(along / (p.half + PADDLE_RADIUS), -1, 1) * MAX_BOUNCE_ANGLE;
					ball.vx = (side.normal.x * Math.cos(angle) + side.tangent.x * Math.sin(angle)) * speed;
					ball.vy = (side.normal.y * Math.cos(angle) + side.tangent.y * Math.sin(angle)) * speed;
				} else {
					reflect(ball, nx, ny);
				}
				hits.push({ kind: 'paddle', index: i });
			}
			// Even if the ball was already moving away, a paddle sliding into it pushes it aside.
			ball.x = qx + nx * (r + PADDLE_RADIUS);
			ball.y = qy + ny * (r + PADDLE_RADIUS);
			ball.jam++;
		}

		if (ball.jam > JAM_LIMIT) {
			// Wedged: head back toward the center (give or take 15°) to break free.
			const angle = Math.atan2(-ball.y, -ball.x) + (random() - 0.5) * ((30 * Math.PI) / 180);
			ball.vx = Math.cos(angle) * speed;
			ball.vy = Math.sin(angle) * speed;
			ball.jam = 0;
			ball.sincePaddle = Infinity;
		}
	}
	return { hits };
}
