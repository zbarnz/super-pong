/**
 * What a renderer needs to draw the arena, computed from either a local match or a network
 * snapshot. Keeping this in the engine means the test arena and the online game draw exactly
 * the same geometry the physics uses.
 */
import type { SideKind } from './arena';
import { vertices, type Point, type Shape, type Side } from './geometry';
import { bumperRadiusAt, livesLeft, morphProgress, type MatchState, type PlayerId } from './match';
import { goalEnds, paddleFor, type Paddle, type PaddlePose } from './paddle';
import { worldSides } from './physics';
import type { Tuning } from './tuning';

/** The minimum needed to describe the arena at one moment (a local match, or a decoded network snapshot). */
export interface ArenaSnapshot<P = PlayerId> {
	shape: Shape;
	/** Mid-morph, sides cross-fade from `from` to `to` by `t` (eased, 0..1). Settled: from = to, t = 1. */
	from: SideKind<P>[];
	to: SideKind<P>[];
	t: number;
	tuning: Tuning;
	pose: (id: P) => PaddlePose | undefined;
	/** Bumper size multiplier for a corner key (1 = normal, 0 = removed). */
	cornerScale: (key: string) => number;
}

export interface ArenaView<P = PlayerId> {
	shape: Shape;
	sides: Side[];
	vertices: Point[];
	from: SideKind<P>[];
	to: SideKind<P>[];
	t: number;
	/** Paddle geometry per side for how each side looked before / will look after a morph. */
	paddlesFrom: (Paddle | undefined)[];
	paddlesTo: (Paddle | undefined)[];
	/** Bumper radius per vertex, already cross-faded through any morph. */
	bumpers: number[];
	tuning: Tuning;
}

export function arenaView<P>(snap: ArenaSnapshot<P>): ArenaView<P> {
	const sides = worldSides(snap.shape);
	const radius = (kinds: SideKind<P>[], v: number) => bumperRadiusAt(kinds, v, snap.tuning, snap.cornerScale);
	const paddles = (kinds: SideKind<P>[]) =>
		kinds.map((k, i) => {
			const pose = k.type === 'goal' ? snap.pose(k.player) : undefined;
			if (!pose) return undefined;
			return paddleFor(sides[i], goalEnds(kinds, i, (v) => radius(kinds, v)), pose, snap.tuning);
		});
	const verts = vertices(snap.shape, { x: 0, y: 0 }, 1);
	return {
		shape: snap.shape,
		sides,
		vertices: verts,
		from: snap.from,
		to: snap.to,
		t: snap.t,
		paddlesFrom: paddles(snap.from),
		paddlesTo: paddles(snap.to),
		bumpers: verts.map((_, v) => radius(snap.from, v) * (1 - snap.t) + radius(snap.to, v) * snap.t),
		tuning: snap.tuning
	};
}

/** Snapshot of a local match (what the test arena draws, and what the server sends). */
export function matchSnapshot(state: MatchState): ArenaSnapshot<PlayerId> {
	const settled = state.arena.sides;
	return {
		shape: state.shape,
		from: state.morph ? state.morph.change.from : settled,
		to: state.morph ? state.morph.change.to : settled,
		t: morphProgress(state),
		tuning: state.tuning,
		pose: (id) => state.players.get(id)?.paddle,
		cornerScale: (key) => state.cornerScale.get(key) ?? 1
	};
}

export function matchView(state: MatchState): ArenaView<PlayerId> {
	return arenaView(matchSnapshot(state));
}

// ─── Side encoding for the network ───────────────────────────────────────────

/** Encode a side for a string array: "g:<player id>", "w" (wall) or "n" (collapsing). */
export function encodeSide(kind: SideKind<string>): string {
	return kind.type === 'goal' ? `g:${kind.player}` : kind.type === 'wall' ? 'w' : 'n';
}

export function decodeSide(code: string): SideKind<string> {
	if (code.startsWith('g:')) return { type: 'goal', player: code.slice(2) };
	return code === 'w' ? { type: 'wall' } : { type: 'none' };
}

/** Handy summary for scoreboards: players still in, with lives left. */
export function standings(state: MatchState): { id: PlayerId; lives: number; conceded: number }[] {
	return state.arena.sides.flatMap((k) =>
		k.type === 'goal'
			? [{ id: k.player, lives: livesLeft(state, k.player), conceded: state.players.get(k.player)?.conceded ?? 0 }]
			: []
	);
}
