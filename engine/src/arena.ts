/**
 * Arena rules: which shape the arena takes for a given number of players, and how it morphs
 * when a player is added or eliminated.
 *
 *   3+ players → regular polygon, every side is a goal
 *   2 players  → classic pong court: two goals facing each other, walls top and bottom
 */
import {
	PONG_GOAL_SPAN,
	PONG_WALL_SPAN,
	TAU,
	anchoredTransition,
	dropSides,
	levelingTransition,
	pongShape,
	regularShape,
	shapeAt,
	withSideInserted,
	type Shape,
	type Transition
} from './geometry';

export type SideKind<P> = { type: 'goal'; player: P } | { type: 'wall' } | { type: 'none' };

export interface Arena<P> {
	shape: Shape;
	sides: SideKind<P>[];
}

/** A planned morph. `from`/`to` describe each side before and after (same length as the spans). */
export interface ArenaChange<P> {
	start: Shape;
	transition: Transition;
	from: SideKind<P>[];
	to: SideKind<P>[];
	/** The side whose look changes most; drawing can highlight it. */
	focus: number;
}

export const MIN_PLAYERS = 2;

const WALL: SideKind<never> = { type: 'wall' };
const NONE: SideKind<never> = { type: 'none' };

/**
 * The two real sides meeting at vertex `v` (between side v-1 and side v). Collapsing ('none')
 * sides are skipped, so a corner keeps its identity as the side between two corners shrinks away.
 */
function cornerSides<P>(sides: SideKind<P>[], v: number): [SideKind<P> | undefined, SideKind<P> | undefined] {
	const n = sides.length;
	let before: SideKind<P> | undefined;
	let after: SideKind<P> | undefined;
	for (let i = 1; i <= n && !before; i++) {
		const s = sides[(v - i + n) % n];
		if (s.type !== 'none') before = s;
	}
	for (let i = 0; i < n && !after; i++) {
		const s = sides[(v + i) % n];
		if (s.type !== 'none') after = s;
	}
	return [before, after];
}

/**
 * Whether vertex `v` gets a round bumper. Bumpers sit between two goals, so a ball aimed into the
 * gap between two players hits it. The pong court's corners join goals to walls, so it has none.
 * (Size, or whether a powerup has removed it, is up to the match: see `bumperRadius` in match.ts.)
 */
export function hasBumper<P>(sides: SideKind<P>[], v: number): boolean {
	const [before, after] = cornerSides(sides, v);
	return before?.type === 'goal' && after?.type === 'goal';
}

/**
 * Stable name for the bumper corner at vertex `v`: the two players it sits between, e.g. "3|7".
 * It survives the arena changing shape, so a powerup can target "the corner between 3 and 7".
 * Undefined for corners without a bumper.
 */
export function cornerKey<P>(sides: SideKind<P>[], v: number): string | undefined {
	const [before, after] = cornerSides(sides, v);
	return before?.type === 'goal' && after?.type === 'goal' ? `${before.player}|${after.player}` : undefined;
}

export function goalCount<P>(arena: Arena<P>): number {
	return arena.sides.filter((s) => s.type === 'goal').length;
}

export function createArena<P>(players: P[]): Arena<P> {
	if (players.length < MIN_PLAYERS) throw new Error(`need at least ${MIN_PLAYERS} players`);
	if (players.length === 2) {
		return {
			shape: pongShape(),
			sides: [{ type: 'goal', player: players[0] }, WALL, { type: 'goal', player: players[1] }, WALL]
		};
	}
	return {
		shape: regularShape(players.length),
		sides: players.map((player) => ({ type: 'goal', player }))
	};
}

/** Eliminate the player guarding side `index`. Returns undefined if that isn't allowed. */
export function planRemove<P>(arena: Arena<P>, index: number): ArenaChange<P> | undefined {
	const goals = goalCount(arena);
	if (arena.sides[index]?.type !== 'goal' || goals <= MIN_PLAYERS) return undefined;
	const n = arena.sides.length;

	if (goals > 3) {
		// N-gon → (N-1)-gon: the side collapses toward its own midpoint.
		const to = arena.shape.spans.map((_, i) => (i === index ? 0 : TAU / (n - 1)));
		return {
			start: arena.shape,
			transition: anchoredTransition(arena.shape, to, index),
			from: arena.sides,
			to: arena.sides.map((s, i) => (i === index ? NONE : s)),
			focus: index
		};
	}

	// Triangle → pong court. The eliminated goal becomes a wall, and a second wall grows out of the
	// opposite corner so the two survivors end up facing each other.
	const afterNext = (index + 1) % 3;
	const insertAt = afterNext + 1; // the corner opposite `index`
	const start = withSideInserted(arena.shape, insertAt);
	const from = [...arena.sides];
	from.splice(insertAt, 0, NONE);
	const removed = index < insertAt ? index : index + 1;
	const to = from.map((s, i) => (i === removed || i === insertAt ? WALL : s));
	const spans = to.map((s) => (s.type === 'wall' ? PONG_WALL_SPAN : PONG_GOAL_SPAN));
	return {
		start,
		// Rotate so the walls finish horizontal (top/bottom) and the goals face left/right.
		transition: levelingTransition(start, spans, removed, [Math.PI / 2, -Math.PI / 2]),
		from,
		to,
		focus: removed
	};
}

/** Add a player. `random` picks where their goal appears. */
export function planAdd<P>(arena: Arena<P>, player: P, random: () => number = Math.random): ArenaChange<P> {
	const goal: SideKind<P> = { type: 'goal', player };

	if (goalCount(arena) === 2) {
		// Pong court → triangle: one wall becomes the new goal, the other folds away.
		const walls = arena.sides.flatMap((s, i) => (s.type === 'wall' ? [i] : []));
		const becomesGoal = walls[Math.floor(random() * walls.length)];
		const to = arena.sides.map((s, i) => (i === becomesGoal ? goal : s.type === 'wall' ? NONE : s));
		const spans = to.map((s) => (s.type === 'none' ? 0 : TAU / 3));
		return {
			start: arena.shape,
			transition: anchoredTransition(arena.shape, spans, becomesGoal),
			from: arena.sides,
			to,
			focus: becomesGoal
		};
	}

	// N-gon → (N+1)-gon: a new side grows in between two existing ones.
	const n = arena.sides.length;
	const insertAt = Math.floor(random() * (n + 1));
	const start = withSideInserted(arena.shape, insertAt);
	const from = [...arena.sides];
	from.splice(insertAt, 0, NONE);
	const to = [...arena.sides];
	to.splice(insertAt, 0, goal);
	return {
		start,
		transition: anchoredTransition(start, to.map(() => TAU / (n + 1)), insertAt),
		from,
		to,
		focus: insertAt
	};
}

/** The arena once a change has fully played out. */
export function finish<P>(change: ArenaChange<P>): Arena<P> {
	const keep = change.to.map((s) => s.type !== 'none');
	return {
		shape: dropSides(shapeAt(change.transition, 1), keep),
		sides: change.to.filter((_, i) => keep[i])
	};
}
