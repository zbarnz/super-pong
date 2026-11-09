/**
 * Ball physics against a generic list of colliders.
 *
 * World units: the arena's circumradius is 1 and its center is the origin. The match builds the
 * collider list every tick from the arena (walls, goal lines, bumpers, paddles) plus any
 * obstacles powerups have added, so new things to bounce off never need changes here.
 */
import { sides as sideGeometry, type Point, type Shape, type Side } from './geometry';
import { applyGravity, type GravityWell } from './gravity';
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
 * A segment with rounded ends. With `aim`, it's a paddle: a ball hitting either face is sent back
 * at an angle that depends on where it struck, like classic pong. Without, it just reflects.
 *
 * `prevA`/`prevB` are where the ends were at the start of this step, for capsules that move
 * (paddles). Bounces then use the paddle's own speed at the point of contact, and a paddle that
 * moves past the ball's center in one step can't leave the ball behind it.
 */
export interface CapsuleCollider {
	shape: 'capsule';
	tag: ColliderTag;
	a: Point;
	b: Point;
	radius: number;
	aim?: { center: Point; half: number; normal: Point; tangent: Point };
	prevA?: Point;
	prevB?: Point;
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
	/** Gravity wells bending the ball's path (never its speed). */
	wells?: GravityWell[];
}

const ORIGIN: Point = { x: 0, y: 0 };
const dot = (ax: number, ay: number, bx: number, by: number) => ax * bx + ay * by;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** World-space sides of a shape (unit circumradius, centered on the origin). */
export function worldSides(shape: Shape): Side[] {
	return sideGeometry(shape, ORIGIN, 1);
}

/** Launch the ball from the center at `angle` (radians). */
export function serve(ball: Ball, angle: number, speed: number): void {
	ball.x = 0;
	ball.y = 0;
	ball.sincePaddle = Infinity;
	ball.jam = 0;
	ball.vx = Math.cos(angle) * speed;
	ball.vy = Math.sin(angle) * speed;
}

/**
 * Velocity of a surface at the ball's position: the arena spinning at `spin` rad/s about the
 * origin (a point p on it moves at spin × p), plus any motion of its own (a moving paddle).
 */
function surfaceVelocity(ball: Ball, spin: number, own?: Point): Point {
	return { x: -spin * ball.y + (own?.x ?? 0), y: spin * ball.x + (own?.y ?? 0) };
}

/** How fast the ball is approaching a surface with normal (nx, ny) moving at `s`; negative = into it. */
function approach(ball: Ball, nx: number, ny: number, s: Point): number {
	return dot(ball.vx - s.x, ball.vy - s.y, nx, ny);
}

/** Reflect `ball` off a surface with normal (nx, ny) moving at `s`, if it's moving into it. */
function reflect(ball: Ball, nx: number, ny: number, s: Point = { x: 0, y: 0 }) {
	const rx = ball.vx - s.x;
	const ry = ball.vy - s.y;
	const vn = dot(rx, ry, nx, ny);
	if (vn < 0) {
		ball.vx = rx - 2 * vn * nx + s.x;
		ball.vy = ry - 2 * vn * ny + s.y;
	}
}

/** How a moving capsule moved this step, worked out once per step. */
interface CapsuleMotion {
	va: Point;
	vb: Point;
	/** Which side of the paddle line the ball started the step on (1 / -1), or 0 if off its ends. */
	keepSide: number;
}

function capsuleMotion(c: CapsuleCollider, ball: Ball, dt: number): CapsuleMotion | undefined {
	if (!c.prevA || !c.prevB || dt <= 0) return undefined;
	const va = { x: (c.a.x - c.prevA.x) / dt, y: (c.a.y - c.prevA.y) / dt };
	const vb = { x: (c.b.x - c.prevB.x) / dt, y: (c.b.y - c.prevB.y) / dt };
	const ex = c.prevB.x - c.prevA.x;
	const ey = c.prevB.y - c.prevA.y;
	const len2 = ex * ex + ey * ey;
	if (len2 < 1e-12) return { va, vb, keepSide: 0 };
	const k = dot(ball.x - c.prevA.x, ball.y - c.prevA.y, ex, ey) / len2;
	const side = Math.sign(dot(ball.x - c.prevA.x, ball.y - c.prevA.y, -ey, ex));
	return { va, vb, keepSide: k > 0 && k < 1 ? side : 0 };
}

/**
 * Advance the ball by `dt` seconds. Sub-steps keep a fast ball from tunnelling through thin
 * colliders. Stops early (returning `goal`) as soon as the ball is fully past a goal line.
 */
export function stepBall(ball: Ball, dt: number, opts: StepOptions): StepResult {
	const { colliders, speed, tuning = DEFAULT_TUNING, random = Math.random, spin = 0, wells = [] } = opts;
	const r = tuning.ballRadius;
	const current = Math.hypot(ball.vx, ball.vy);
	if (current > 1e-9) {
		ball.vx *= speed / current;
		ball.vy *= speed / current;
	}
	const steps = Math.max(1, Math.ceil((speed * dt) / (r * 0.5)));
	const h = dt / steps;
	const hits: ColliderTag[] = [];
	const motions = new Map<CapsuleCollider, CapsuleMotion>();
	for (const c of colliders) {
		if (c.shape !== 'capsule') continue;
		const m = capsuleMotion(c, ball, dt);
		if (m) motions.set(c, m);
	}
	const moving = spin !== 0 || [...motions.values()].some((m) => m.va.x || m.va.y || m.vb.x || m.vb.y);

	for (let s = 0; s < steps; s++) {
		ball.sincePaddle = (ball.sincePaddle ?? Infinity) + h;
		ball.jam = (ball.jam ?? 0) * Math.exp(-h / tuning.jamMemory);
		applyGravity(ball, wells, h);
		ball.x += ball.vx * h;
		ball.y += ball.vy * h;

		for (const c of colliders) {
			if (c.shape === 'halfplane') {
				const d = dot(ball.x - c.point.x, ball.y - c.point.y, c.normal.x, c.normal.y);
				if (c.response === 'goal') {
					if (d < -r) return { goal: c.tag, hits };
				} else if (d < r) {
					const sv = surfaceVelocity(ball, spin);
					if (approach(ball, c.normal.x, c.normal.y, sv) < 0) hits.push(c.tag);
					reflect(ball, c.normal.x, c.normal.y, sv);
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
					const sv = surfaceVelocity(ball, spin);
					if (approach(ball, nx, ny, sv) < 0) hits.push(c.tag);
					reflect(ball, nx, ny, sv);
					ball.x = c.center.x + nx * (r + c.radius);
					ball.y = c.center.y + ny * (r + c.radius);
					ball.jam++;
				}
			} else {
				collideCapsule(ball, c, r, speed, tuning, hits, spin, motions.get(c));
			}
		}

		if (moving) {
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
	spin: number,
	motion?: CapsuleMotion
) {
	const ex = c.b.x - c.a.x;
	const ey = c.b.y - c.a.y;
	const len2 = ex * ex + ey * ey || 1;
	const rawK = dot(ball.x - c.a.x, ball.y - c.a.y, ex, ey) / len2;
	const k = clamp(rawK, 0, 1);
	const qx = c.a.x + ex * k;
	const qy = c.a.y + ey * k;
	const dx = ball.x - qx;
	const dy = ball.y - qy;
	const dist = Math.hypot(dx, dy);
	const reach = r + c.radius;

	let nx: number;
	let ny: number;
	// A moving paddle that jumped past the ball's center this step: put the ball back on the side
	// it started on, instead of letting it pop out the back.
	const len = Math.sqrt(len2);
	const mx = -ey / len;
	const my = ex / len;
	const sideNow = dot(dx, dy, mx, my);
	if (motion?.keepSide && rawK > 0 && rawK < 1 && Math.sign(sideNow) !== motion.keepSide && Math.abs(sideNow) < reach + 0.05) {
		nx = mx * motion.keepSide;
		ny = my * motion.keepSide;
	} else {
		if (dist >= reach || dist < 1e-9) return;
		nx = dx / dist;
		ny = dy / dist;
	}

	// The paddle's own velocity where the ball touches it (moving and turning), plus any arena spin.
	const own = motion
		? { x: motion.va.x + (motion.vb.x - motion.va.x) * k, y: motion.va.y + (motion.vb.y - motion.va.y) * k }
		: undefined;
	const sv = surfaceVelocity(ball, spin, own);
	if (approach(ball, nx, ny, sv) < 0) {
		const aim = c.aim;
		if (aim) {
			// Either face aims: a paddle turned right round works just the same from its other side.
			const f = dot(nx, ny, aim.normal.x, aim.normal.y);
			const face = f >= 0 ? 1 : -1;
			const facing = Math.abs(f) > 0.5;
			const pinched = (ball.sincePaddle ?? Infinity) < tuning.reboundWindow;
			ball.sincePaddle = 0;
			if (facing && !pinched) {
				const tx = aim.tangent.x * face;
				const ty = aim.tangent.y * face;
				const fx = aim.normal.x * face;
				const fy = aim.normal.y * face;
				const along = dot(ball.x - aim.center.x, ball.y - aim.center.y, tx, ty);
				const angle = clamp(along / (aim.half + c.radius), -1, 1) * tuning.maxBounceAngle;
				ball.vx = (fx * Math.cos(angle) + tx * Math.sin(angle)) * speed;
				ball.vy = (fy * Math.cos(angle) + ty * Math.sin(angle)) * speed;
			} else {
				reflect(ball, nx, ny, sv);
			}
		} else {
			reflect(ball, nx, ny, sv);
		}
		hits.push(c.tag);
	}
	ball.x = qx + nx * reach;
	ball.y = qy + ny * reach;
	ball.jam = (ball.jam ?? 0) + 1;
}
