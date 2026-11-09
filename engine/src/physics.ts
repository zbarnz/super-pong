/**
 * Ball physics against a generic list of colliders.
 *
 * World units: the arena's circumradius is 1 and its center is the origin. The match builds the
 * collider list every tick from the arena (walls, goal lines, bumpers, paddles) plus any
 * obstacles powerups have added, so new things to bounce off never need changes here.
 */
import { sides as sideGeometry, type Point, type Shape, type Side } from './geometry';
import { DEFAULT_TUNING, type Tuning } from './tuning';

export interface Ball {
	x: number;
	y: number;
	vx: number;
	vy: number;
	/** Seconds since the ball last bounced off a paddle (see `Tuning.reboundWindow`). */
	sincePaddle?: number;
	/** Recent collision count, decaying over time (see `Tuning.jamLimit`). */
	jam?: number;
}

/** What a collider is, for reporting hits and goals. */
export type ColliderTag =
	| { type: 'wall'; side: number }
	| { type: 'goal'; side: number }
	| { type: 'bumper'; vertex: number }
	| { type: 'paddle'; side: number }
	/** Anything added by powerups or game modes. */
	| { type: 'obstacle'; id: string };

/**
 * Everything on one side of a line: walls (`reflect`) and goal lines (`goal`: the ball scores
 * once it's fully past). `normal` points into the arena.
 */
export interface HalfPlaneCollider {
	shape: 'halfplane';
	tag: ColliderTag;
	point: Point;
	normal: Point;
	response: 'reflect' | 'goal';
}

export interface CircleCollider {
	shape: 'circle';
	tag: ColliderTag;
	center: Point;
	radius: number;
}

/**
 * A segment with rounded ends. With `aim`, it's a paddle: a ball hitting its face is sent back at
 * an angle that depends on where it struck, like classic pong. Without, it just reflects.
 */
export interface CapsuleCollider {
	shape: 'capsule';
	tag: ColliderTag;
	a: Point;
	b: Point;
	radius: number;
	aim?: { center: Point; half: number; normal: Point; tangent: Point };
}

export type Collider = HalfPlaneCollider | CircleCollider | CapsuleCollider;

export interface StepResult {
	/** The goal the ball went through, if any (the step stops there). */
	goal?: ColliderTag;
	/** Every bounce this step, in order. */
	hits: ColliderTag[];
}

export interface StepOptions {
	/** Checked in order each sub-step. */
	colliders: Collider[];
	/** Speed the ball travels at (see `ballSpeedAt`). Bounces change its direction, never its speed. */
	speed: number;
	tuning?: Tuning;
	/** Random source for the stuck-ball rescue. Pass a seeded one for repeatable matches. */
	random?: () => number;
	/**
	 * The whole arena is rotating about its center at this many radians per second (the Spin Arena
	 * powerup). Bounces are worked out relative to the moving surface, so a wall sweeping into the
	 * ball pushes it the way you'd expect.
	 */
	spin?: number;
}

const ORIGIN: Point = { x: 0, y: 0 };
const dot = (ax: number, ay: number, bx: number, by: number) => ax * bx + ay * by;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** World-space sides of a shape (unit circumradius, centered on the origin). */
export function worldSides(shape: Shape): Side[] {
	return sideGeometry(shape, ORIGIN, 1);
}

/** Launch the ball from the center toward the middle of side `target`, give or take 20°. */
export function serve(ball: Ball, target: Side, speed: number, random: () => number = Math.random): void {
	const base = Math.atan2(target.mid.y, target.mid.x);
	const angle = base + (random() - 0.5) * ((40 * Math.PI) / 180);
	ball.x = 0;
	ball.y = 0;
	ball.sincePaddle = Infinity;
	ball.jam = 0;
	ball.vx = Math.cos(angle) * speed;
	ball.vy = Math.sin(angle) * speed;
}

/**
 * Velocity of the ball relative to a surface at the ball's position, when the arena spins at
 * `spin` rad/s about the origin (a point p on a rotating surface moves at spin × p).
 */
function relative(ball: Ball, spin: number) {
	return { x: ball.vx + spin * ball.y, y: ball.vy - spin * ball.x };
}

/** How fast the ball is approaching a surface with normal (nx, ny); negative = moving into it. */
function approach(ball: Ball, nx: number, ny: number, spin: number): number {
	const v = relative(ball, spin);
	return dot(v.x, v.y, nx, ny);
}

/** Reflect `ball` off a (possibly moving) surface with normal (nx, ny), if it's moving into it. */
function reflect(ball: Ball, nx: number, ny: number, spin = 0) {
	const v = relative(ball, spin);
	const vn = dot(v.x, v.y, nx, ny);
	if (vn < 0) {
		ball.vx = v.x - 2 * vn * nx - spin * ball.y;
		ball.vy = v.y - 2 * vn * ny + spin * ball.x;
	}
}

/**
 * Advance the ball by `dt` seconds. Sub-steps keep a fast ball from tunnelling through thin
 * colliders. Stops early (returning `goal`) as soon as the ball is fully past a goal line.
 */
export function stepBall(ball: Ball, dt: number, opts: StepOptions): StepResult {
	const { colliders, speed, tuning = DEFAULT_TUNING, random = Math.random, spin = 0 } = opts;
	const r = tuning.ballRadius;
	const current = Math.hypot(ball.vx, ball.vy);
	if (current > 1e-9) {
		ball.vx *= speed / current;
		ball.vy *= speed / current;
	}
	const steps = Math.max(1, Math.ceil((speed * dt) / (r * 0.5)));
	const h = dt / steps;
	const hits: ColliderTag[] = [];

	for (let s = 0; s < steps; s++) {
		ball.sincePaddle = (ball.sincePaddle ?? Infinity) + h;
		ball.jam = (ball.jam ?? 0) * Math.exp(-h / tuning.jamMemory);
		ball.x += ball.vx * h;
		ball.y += ball.vy * h;

		for (const c of colliders) {
			if (c.shape === 'halfplane') {
				const d = dot(ball.x - c.point.x, ball.y - c.point.y, c.normal.x, c.normal.y);
				if (c.response === 'goal') {
					if (d < -r) return { goal: c.tag, hits };
				} else if (d < r) {
					if (approach(ball, c.normal.x, c.normal.y, spin) < 0) hits.push(c.tag);
					reflect(ball, c.normal.x, c.normal.y, spin);
					ball.x += c.normal.x * (r - d);
					ball.y += c.normal.y * (r - d);
					ball.jam++;
				}
			} else if (c.shape === 'circle') {
				const dx = ball.x - c.center.x;
				const dy = ball.y - c.center.y;
				const dist = Math.hypot(dx, dy);
				if (dist < r + c.radius && dist > 1e-9) {
					const nx = dx / dist;
					const ny = dy / dist;
					if (approach(ball, nx, ny, spin) < 0) hits.push(c.tag);
					reflect(ball, nx, ny, spin);
					ball.x = c.center.x + nx * (r + c.radius);
					ball.y = c.center.y + ny * (r + c.radius);
					ball.jam++;
				}
			} else {
				collideCapsule(ball, c, r, speed, tuning, hits, spin);
			}
		}

		if (spin !== 0) {
			// Bouncing off a moving surface changes the ball's speed; keep it at the rally speed.
			const v = Math.hypot(ball.vx, ball.vy);
			if (v > 1e-9) {
				ball.vx *= speed / v;
				ball.vy *= speed / v;
			}
		}

		if (ball.jam > tuning.jamLimit) {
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

function collideCapsule(
	ball: Ball,
	c: CapsuleCollider,
	r: number,
	speed: number,
	tuning: Tuning,
	hits: ColliderTag[],
	spin: number
) {
	const ex = c.b.x - c.a.x;
	const ey = c.b.y - c.a.y;
	const len2 = ex * ex + ey * ey || 1;
	const k = clamp(dot(ball.x - c.a.x, ball.y - c.a.y, ex, ey) / len2, 0, 1);
	const qx = c.a.x + ex * k;
	const qy = c.a.y + ey * k;
	const dx = ball.x - qx;
	const dy = ball.y - qy;
	const dist = Math.hypot(dx, dy);
	if (dist >= r + c.radius || dist < 1e-9) return;

	const nx = dx / dist;
	const ny = dy / dist;
	if (approach(ball, nx, ny, spin) < 0) {
		const aim = c.aim;
		if (aim) {
			const facing = dot(nx, ny, aim.normal.x, aim.normal.y) > 0.5;
			const pinched = (ball.sincePaddle ?? Infinity) < tuning.reboundWindow;
			ball.sincePaddle = 0;
			if (facing && !pinched) {
				const along = dot(ball.x - aim.center.x, ball.y - aim.center.y, aim.tangent.x, aim.tangent.y);
				const angle = clamp(along / (aim.half + c.radius), -1, 1) * tuning.maxBounceAngle;
				ball.vx = (aim.normal.x * Math.cos(angle) + aim.tangent.x * Math.sin(angle)) * speed;
				ball.vy = (aim.normal.y * Math.cos(angle) + aim.tangent.y * Math.sin(angle)) * speed;
			} else {
				reflect(ball, nx, ny, spin);
			}
		} else {
			reflect(ball, nx, ny, spin);
		}
		hits.push(c.tag);
	}
	// Even if the ball was already moving away, a moving capsule (a paddle) sliding into it pushes it aside.
	ball.x = qx + nx * (r + c.radius);
	ball.y = qy + ny * (r + c.radius);
	ball.jam = (ball.jam ?? 0) + 1;
}
