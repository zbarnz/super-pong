import { describe, expect, it } from 'vitest';
import {
	createArena,
	dropSides,
	finish,
	goalCount,
	hasBumper,
	planAdd,
	planRemove,
	PONG_ASPECT,
	randomFn,
	shapeAt,
	sideMidAngle,
	TAU,
	worldSides,
	type Arena,
	type SideKind
} from '../src';
import { arenaOf, isRegular, sameShape } from './helpers';

/** Describe a 2-player court side by side: e.g. "goal:vertical". */
function courtLayout(arena: Arena<number>): string[] {
	return worldSides(arena.shape).map((s, i) => {
		const orientation =
			Math.abs(s.tangent.y) < 1e-9 ? 'horizontal' : Math.abs(s.tangent.x) < 1e-9 ? 'vertical' : 'tilted';
		return `${arena.sides[i].type}:${orientation}`;
	});
}

function expectLevelCourt(arena: Arena<number>) {
	expect(goalCount(arena)).toBe(2);
	const layout = courtLayout(arena);
	expect(layout).not.toContain('goal:tilted');
	expect(layout).not.toContain('wall:tilted');
	expect(layout.filter((l) => l === 'goal:vertical')).toHaveLength(2);
	expect(layout.filter((l) => l === 'wall:horizontal')).toHaveLength(2);
	const lengths = worldSides(arena.shape).map((s) => s.length);
	const wall = lengths[arena.sides.findIndex((k) => k.type === 'wall')];
	const goal = lengths[arena.sides.findIndex((k) => k.type === 'goal')];
	expect(wall / goal).toBeCloseTo(PONG_ASPECT, 9);
}

const bumperPattern = (sides: SideKind<number>[]) => sides.map((_, i) => (hasBumper(sides, i) ? 'B' : '.')).join('');

describe('createArena', () => {
	it('2 players get a level 8:5 pong court with goals left and right', () => {
		expectLevelCourt(arenaOf(2));
	});

	it.each([3, 6, 12])('%i players get a regular polygon of goals', (n) => {
		const arena = arenaOf(n);
		expect(arena.sides.every((s) => s.type === 'goal')).toBe(true);
		expect(isRegular(arena.shape)).toBe(true);
	});

	it('needs at least 2 players', () => {
		expect(() => createArena([1])).toThrow();
	});
});

describe('triangle → pong court (3 players down to 2)', () => {
	it.each([0, 1, 2])('eliminating side %i starts seamlessly and ends as a level court', (k) => {
		const triangle = arenaOf(3);
		const change = planRemove(triangle, k)!;

		expect(sameShape(shapeAt(change.transition, 0), change.start)).toBe(true);
		const startWithoutNewSide = dropSides(change.start, change.from.map((s) => s.type !== 'none'));
		expect(sameShape(startWithoutNewSide, triangle.shape)).toBe(true);

		const court = finish(change);
		expectLevelCourt(court);
		// The eliminated side never turns more than a quarter turn to level out.
		const turn = sideMidAngle(shapeAt(change.transition, 1), change.focus) - sideMidAngle(change.start, change.focus);
		expect(Math.abs(turn)).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
	});
});

describe('pong court → triangle (adding a 3rd player)', () => {
	it.each([0.1, 0.9])('either wall can become the new goal (random=%f)', (r) => {
		const court = arenaOf(2);
		const change = planAdd(court, 99, () => r);
		expect(sameShape(shapeAt(change.transition, 0), court.shape)).toBe(true);
		const triangle = finish(change);
		expect(triangle.sides.map((s) => s.type)).toEqual(['goal', 'goal', 'goal']);
		expect(isRegular(triangle.shape)).toBe(true);
	});
});

describe('bumpers', () => {
	it('sit between every pair of goals, and never on the 2-player court', () => {
		expect(bumperPattern(arenaOf(4).sides)).toBe('BBBB');
		expect(bumperPattern(arenaOf(2).sides)).toBe('....');
	});

	it('follow their corners through every kind of change', () => {
		const removeFromFour = planRemove(arenaOf(4), 1)!;
		expect([bumperPattern(removeFromFour.from), bumperPattern(removeFromFour.to)]).toEqual(['BBBB', 'BBBB']);
		expect(bumperPattern(finish(removeFromFour).sides)).toBe('BBB');

		const toCourt = planRemove(arenaOf(3), 0)!;
		expect([bumperPattern(toCourt.from), bumperPattern(toCourt.to)]).toEqual(['BBBB', '....']);

		const fromCourt = planAdd(arenaOf(2), 9, () => 0.2);
		expect([bumperPattern(fromCourt.from), bumperPattern(fromCourt.to)]).toEqual(['....', 'BBBB']);
		expect(bumperPattern(finish(fromCourt).sides)).toBe('BBB');
	});
});

describe('long random sequence of adds and removes', () => {
	it('always starts each change seamlessly and settles on a regular polygon or a level court', () => {
		const random = randomFn({ rng: 42 });
		let arena = arenaOf(4);
		let nextId = 4;
		for (let i = 0; i < 300; i++) {
			const goals = goalCount(arena);
			const add = goals <= 2 || (goals < 12 && random() < 0.5);
			const goalSides = arena.sides.flatMap((s, j) => (s.type === 'goal' ? [j] : []));
			const change = add
				? planAdd(arena, nextId++, random)
				: planRemove(arena, goalSides[Math.floor(random() * goalSides.length)])!;

			expect(sameShape(shapeAt(change.transition, 0), change.start)).toBe(true);
			arena = finish(change);

			expect(arena.shape.spans.reduce((a, b) => a + b, 0)).toBeCloseTo(TAU, 9);
			if (goalCount(arena) === 2) expectLevelCourt(arena);
			else {
				expect(arena.sides).toHaveLength(goalCount(arena));
				expect(isRegular(arena.shape)).toBe(true);
			}
		}
	});

	it('refuses to go below 2 players', () => {
		expect(planRemove(arenaOf(2), 0)).toBeUndefined();
	});
});
