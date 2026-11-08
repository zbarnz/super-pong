/**
 * Arena geometry: an N-sided shape where each side is one player's goal.
 *
 * The shape is described by the angles its vertices sit at on a circle. Side i runs from vertex i
 * to vertex i+1 and covers `spans[i]` radians of that circle. A regular N-gon has every span equal to
 * 2π/N. Animating a side's span to 0 collapses it into a single point while the others widen to
 * fill the gap. That's the "shrink" when a player is eliminated. The reverse grows a new side.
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

/** A regular polygon with side 0 centered at the bottom of the screen. */
export function regularShape(sides: number): Shape {
	const span = TAU / sides;
	return { offset: Math.PI / 2 - span / 2, spans: Array(sides).fill(span) };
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

/** Angle pointing at the middle of side `i`. Collapsing a side shrinks it toward this direction. */
export function sideMidAngle(shape: Shape, i: number): number {
	let a = shape.offset;
	for (let j = 0; j < i; j++) a += shape.spans[j];
	return a + shape.spans[i] / 2;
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
		return { a, b, mid, length, tangent, normal: { x: toCenter.x / d, y: toCenter.y / d } };
	});
}

// ─── Transitions ─────────────────────────────────────────────────────────────

/**
 * Animation between two shapes with the same number of sides. One side (the anchor) is growing
 * from 0 or shrinking to 0, and its midpoint angle stays fixed so the arena folds in or out
 * around that side instead of spinning.
 */
export interface Transition {
	from: number[];
	to: number[];
	anchor: number;
	anchorAngle: number;
}

/** Collapse side `index`; the rest become a regular (N-1)-gon. */
export function removeSideTransition(shape: Shape, index: number): Transition {
	const n = shape.spans.length;
	return {
		from: [...shape.spans],
		to: shape.spans.map((_, i) => (i === index ? 0 : TAU / (n - 1))),
		anchor: index,
		anchorAngle: sideMidAngle(shape, index)
	};
}

/**
 * Grow a new side, inserted before `index` (so it becomes side `index`).
 * Returns the transition plus the starting shape, which already includes the new zero-length side.
 */
export function addSideTransition(shape: Shape, index: number): { start: Shape; transition: Transition } {
	const spans = [...shape.spans];
	spans.splice(index, 0, 0);
	const start: Shape = { offset: shape.offset, spans };
	const n = spans.length;
	return {
		start,
		transition: {
			from: spans,
			to: spans.map(() => TAU / n),
			anchor: index,
			anchorAngle: sideMidAngle(start, index)
		}
	};
}

/** The shape `t` (0..1) of the way through a transition. */
export function shapeAt(tr: Transition, t: number): Shape {
	const spans = tr.from.map((s, i) => s + (tr.to[i] - s) * t);
	let beforeAnchor = 0;
	for (let j = 0; j < tr.anchor; j++) beforeAnchor += spans[j];
	return { offset: tr.anchorAngle - beforeAnchor - spans[tr.anchor] / 2, spans };
}

/** Drop zero-length sides once a removal finishes. */
export function settle(shape: Shape): Shape {
	const keep = shape.spans.map((s) => s > 1e-6);
	let offset = shape.offset;
	// A removed side at index 0 shifts which vertex is "vertex 0"; spans before it are zero so the
	// offset only moves by the zero spans themselves. Nothing to adjust, but be explicit about it.
	for (let i = 0; i < shape.spans.length && !keep[i]; i++) offset += shape.spans[i];
	return { offset, spans: shape.spans.filter((_, i) => keep[i]) };
}

export function easeInOutCubic(t: number): number {
	return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
