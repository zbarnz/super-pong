/**
 * Arena geometry: a shape whose sides are player goals (or plain walls).
 *
 * The shape is described by the angles its vertices sit at on a circle. Side i runs from vertex i
 * to vertex i+1 and covers `spans[i]` radians of that circle. A regular N-gon has every span equal
 * to 2π/N. Animating a side's span to 0 collapses it into a single point while the others widen to
 * fill the gap; the reverse grows a new side.
 *
 * With two players left the arena is a classic pong court, which is still four points on the
 * circle: two short goal sides facing each other and two long walls (see `PONG_*`).
 *
 * Pure math, no DOM. The game server can import the same rules later.
 */

export interface Point {
	x: number;
	y: number;
}

export interface Shape {
	/** Angle (radians) of vertex 0. Canvas coordinates: 0 = right, π/2 = down. */
	offset: number;
	/** Angular span of each side; sums to 2π. */
	spans: number[];
}

export const TAU = Math.PI * 2;

/** Classic pong court proportions (width : height). */
export const PONG_ASPECT = 8 / 5;
/** Arc covered by each goal (the short sides) of a pong court inscribed in the circle. */
export const PONG_GOAL_SPAN = 2 * Math.atan(1 / PONG_ASPECT);
/** Arc covered by each wall (the long sides). */
export const PONG_WALL_SPAN = Math.PI - PONG_GOAL_SPAN;

/** A regular polygon with side 0 centered at the bottom of the screen. */
export function regularShape(sides: number): Shape {
	const span = TAU / sides;
	return { offset: Math.PI / 2 - span / 2, spans: Array(sides).fill(span) };
}

/** Pong court as [left goal, top wall, right goal, bottom wall]. */
export function pongShape(): Shape {
	return {
		offset: Math.PI - PONG_GOAL_SPAN / 2,
		spans: [PONG_GOAL_SPAN, PONG_WALL_SPAN, PONG_GOAL_SPAN, PONG_WALL_SPAN]
	};
}

/** Angle of every vertex, in order. */
export function vertexAngles(shape: Shape): number[] {
	const angles: number[] = [];
	let a = shape.offset;
	for (const span of shape.spans) {
		angles.push(a);
		a += span;
	}
	return angles;
}

export function vertices(shape: Shape, center: Point, radius: number): Point[] {
	return vertexAngles(shape).map((a) => ({
		x: center.x + Math.cos(a) * radius,
		y: center.y + Math.sin(a) * radius
	}));
}

function prefixSum(spans: number[], end: number): number {
	let sum = 0;
	for (let j = 0; j < end; j++) sum += spans[j];
	return sum;
}

/** Angle pointing at the middle of side `i`. */
export function sideMidAngle(shape: Shape, i: number): number {
	return shape.offset + prefixSum(shape.spans, i) + shape.spans[i] / 2;
}

export interface Side {
	a: Point;
	b: Point;
	mid: Point;
	length: number;
	/** Unit vector from a → b. */
	tangent: Point;
	/** Unit vector pointing into the arena. */
	normal: Point;
	/** Interior angle of the arena at `a` and at `b`. */
	angleA: number;
	angleB: number;
}

/**
 * Interior angle at vertex `i`. For a polygon inscribed in a circle it's π minus half the arc
 * covered by the two sides meeting there. That formula stays well-behaved while a side
 * collapses to zero length.
 */
export function interiorAngle(shape: Shape, i: number): number {
	const n = shape.spans.length;
	return Math.PI - (shape.spans[(i - 1 + n) % n] + shape.spans[i]) / 2;
}

export function sides(shape: Shape, center: Point, radius: number): Side[] {
	const v = vertices(shape, center, radius);
	return v.map((a, i) => {
		const b = v[(i + 1) % v.length];
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const length = Math.hypot(dx, dy);
		const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
		const tangent = length > 1e-9 ? { x: dx / length, y: dy / length } : { x: 1, y: 0 };
		// Inward normal: point from the side's midpoint toward the center. That stays correct while
		// a side collapses to zero length, when the tangent no longer means anything.
		const toCenter = { x: center.x - mid.x, y: center.y - mid.y };
		const d = Math.hypot(toCenter.x, toCenter.y) || 1;
		return {
			a,
			b,
			mid,
			length,
			tangent,
			normal: { x: toCenter.x / d, y: toCenter.y / d },
			angleA: interiorAngle(shape, i),
			angleB: interiorAngle(shape, (i + 1) % v.length)
		};
	});
}

// ─── Transitions ─────────────────────────────────────────────────────────────

/**
 * Animation between two span lists of equal length (sides appearing or disappearing have span 0
 * at one end). Orientation either keeps one side's midpoint fixed, so the arena folds around it,
 * or rotates linearly to a target orientation (used to land the pong court level).
 */
export interface Transition {
	from: number[];
	to: number[];
	anchor?: { index: number; angle: number };
	rotate?: { from: number; to: number };
}

/** Morph to `to` spans while side `index` keeps its midpoint where it is. */
export function anchoredTransition(shape: Shape, to: number[], index: number): Transition {
	return {
		from: [...shape.spans],
		to,
		anchor: { index, angle: sideMidAngle(shape, index) }
	};
}

/**
 * Morph to `to` spans, rotating so that side `index` ends up centered on one of `targetAngles`
 * (whichever is the smallest turn away).
 */
export function levelingTransition(shape: Shape, to: number[], index: number, targetAngles: number[]): Transition {
	const current = sideMidAngle(shape, index);
	const endMidUnrotated = shape.offset + prefixSum(to, index) + to[index] / 2;
	let best = Infinity;
	for (const target of targetAngles) {
		// Nearest equivalent of `target` to the current midpoint, so we never spin the long way round.
		const t = target + Math.round((current - target) / TAU) * TAU;
		if (Math.abs(t - current) < Math.abs(best - current)) best = t;
	}
	return {
		from: [...shape.spans],
		to,
		rotate: { from: shape.offset, to: shape.offset + (best - endMidUnrotated) }
	};
}

/** The shape `t` (0..1) of the way through a transition. */
export function shapeAt(tr: Transition, t: number): Shape {
	const spans = tr.from.map((s, i) => s + (tr.to[i] - s) * t);
	if (tr.anchor) {
		const { index, angle } = tr.anchor;
		return { offset: angle - prefixSum(spans, index) - spans[index] / 2, spans };
	}
	const r = tr.rotate!;
	return { offset: r.from + (r.to - r.from) * t, spans };
}

/** Insert a zero-length side before `index`. The shape looks identical; it just has one more side. */
export function withSideInserted(shape: Shape, index: number): Shape {
	const spans = [...shape.spans];
	spans.splice(index, 0, 0);
	return { offset: shape.offset, spans };
}

/** Drop the sides not in `keep` (they must have collapsed to zero length by now). */
export function dropSides(shape: Shape, keep: boolean[]): Shape {
	let offset = shape.offset;
	// Dropping leading sides moves which vertex counts as vertex 0.
	for (let i = 0; i < keep.length && !keep[i]; i++) offset += shape.spans[i];
	return { offset, spans: shape.spans.filter((_, i) => keep[i]) };
}

export function easeInOutCubic(t: number): number {
	return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
