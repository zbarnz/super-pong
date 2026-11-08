import { describe, expect, it } from 'vitest';
import {
	anchoredTransition,
	dropSides,
	interiorAngle,
	regularShape,
	shapeAt,
	sideMidAngle,
	TAU,
	withSideInserted,
	worldSides
} from '../src';
import { isRegular, sameShape } from './helpers';

describe('regularShape', () => {
	it.each([3, 4, 5, 8, 12])('%i sides: equal sides, side 0 at the bottom, normals point inward', (n) => {
		const shape = regularShape(n);
		expect(isRegular(shape)).toBe(true);
		expect(shape.spans.reduce((a, b) => a + b, 0)).toBeCloseTo(TAU, 12);

		const sides = worldSides(shape);
		// Side 0 is horizontal at the bottom of the screen (canvas y points down).
		expect(sides[0].tangent.y).toBeCloseTo(0, 12);
		expect(sides[0].mid.y).toBeGreaterThan(0);
		for (const s of sides) {
			// Inward normal points from the side toward the center.
			expect(s.normal.x * -s.mid.x + s.normal.y * -s.mid.y).toBeGreaterThan(0);
		}
	});

	it('interior angles match a regular polygon', () => {
		for (const n of [3, 4, 6, 12]) {
			const shape = regularShape(n);
			for (let i = 0; i < n; i++) expect(interiorAngle(shape, i)).toBeCloseTo((Math.PI * (n - 2)) / n, 12);
		}
	});
});

describe('collapsing a side', () => {
	it.each([0, 2, 4])('side %i of a pentagon shrinks around its own midpoint into a regular square', (k) => {
		const shape = regularShape(5);
		const to = shape.spans.map((_, i) => (i === k ? 0 : TAU / 4));
		const tr = anchoredTransition(shape, to, k);

		expect(sameShape(shapeAt(tr, 0), shape)).toBe(true);
		for (const t of [0, 0.25, 0.5, 0.75, 1]) {
			expect(sideMidAngle(shapeAt(tr, t), k)).toBeCloseTo(sideMidAngle(shape, k), 12);
		}
		const end = dropSides(shapeAt(tr, 1), to.map((s) => s > 0));
		expect(end.spans).toHaveLength(4);
		expect(isRegular(end)).toBe(true);
	});

	it('inserting a zero-length side changes nothing visible', () => {
		const shape = regularShape(5);
		const inserted = withSideInserted(shape, 3);
		const keep = inserted.spans.map((_, i) => i !== 3);
		expect(sameShape(dropSides(inserted, keep), shape)).toBe(true);
	});
});
