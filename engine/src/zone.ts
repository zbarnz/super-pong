/**
 * The powerup area: the open middle of the arena where bubbles spawn and where Paint can draw.
 * It's the arena shrunk inward, clear of every player's zone (goal line, paddle, and
 * `paddleClearance` in front of it) and of the walls, so it adapts to any shape.
 */
import type { SideKind } from './arena';
import type { Point, Side } from './geometry';
import { depthOf } from './paddle';
import type { Tuning } from './tuning';

export interface AreaRules {
	/** Extra empty space in front of each paddle. */
	paddleClearance: number;
}

/** How far from a goal line / wall the center of something `radius` big has to stay. */
function margins(tuning: Tuning, rules: AreaRules, radius: number) {
	return {
		goal: tuning.paddleInset + tuning.paddleRadius + rules.paddleClearance + radius,
		wall: tuning.ballRadius + radius
	};
}

/** Whether something `radius` big centered at `p` fits inside the powerup area. */
export function inPowerupArea<P>(
	sides: Side[],
	kinds: SideKind<P>[],
	tuning: Tuning,
	rules: AreaRules,
	p: Point,
	radius = 0
): boolean {
	const m = margins(tuning, rules, radius);
	for (let i = 0; i < sides.length; i++) {
		const kind = kinds[i];
		if (kind.type === 'none') continue;
		if (depthOf(sides[i], p) < (kind.type === 'goal' ? m.goal : m.wall)) return false;
	}
	return true;
}

/**
 * The powerup area as a polygon (for drawing it), by clipping a big square against every side's
 * margin. Empty if there's no room at all.
 */
export function powerupAreaPolygon<P>(sides: Side[], kinds: SideKind<P>[], tuning: Tuning, rules: AreaRules, radius = 0): Point[] {
	const m = margins(tuning, rules, radius);
	let poly: Point[] = [
		{ x: -2, y: -2 },
		{ x: 2, y: -2 },
		{ x: 2, y: 2 },
		{ x: -2, y: 2 }
	];
	sides.forEach((s, i) => {
		const kind = kinds[i];
		if (kind.type === 'none' || !poly.length) return;
		const limit = kind.type === 'goal' ? m.goal : m.wall;
		const inside = (p: Point) => depthOf(s, p) - limit;
		const out: Point[] = [];
		poly.forEach((cur, j) => {
			const prev = poly[(j + poly.length - 1) % poly.length];
			const dc = inside(cur);
			const dp = inside(prev);
			if (dc >= 0 !== dp >= 0) {
				const k = dp / (dp - dc);
				out.push({ x: prev.x + (cur.x - prev.x) * k, y: prev.y + (cur.y - prev.y) * k });
			}
			if (dc >= 0) out.push(cur);
		});
		poly = out;
	});
	return poly;
}
