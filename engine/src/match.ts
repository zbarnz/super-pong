/**
 * A match: the full game loop, independent of any UI or network.
 *
 *   const match = createMatch({ players: [{ id: 'a' }, { id: 'b', ai: true }], seed: 1 });
 *   setInput(match, 'a', 1);
 *   const events = tick(match, 1 / 60);
 *
 * The browser test arena and the game server both drive this the same way: feed in inputs and
 * commands, call `tick`, then draw or broadcast the state and react to the returned events.
 * All randomness comes from the seeded state, so the same seed and inputs replay identically.
 */
import { aiOffset } from './ai';
import { createArena, finish, goalCount, MIN_PLAYERS, planAdd, planRemove, type Arena, type ArenaChange, type SideKind } from './arena';
import { easeInOutCubic, shapeAt, type Shape, type Side } from './geometry';
import {
	ballSpeedAt,
	goalEnds,
	PADDLE_SPEED,
	paddleFor,
	paddleTravel,
	serve,
	stepBall,
	worldSides,
	type Ball,
	type Paddle
} from './physics';
import { nextRandom, randomFn } from './rng';

export type PlayerId = string | number;

/** Which way a player is pushing their paddle along their goal: toward the goal's start (-1) or end (+1). */
export type LaneInput = -1 | 0 | 1;

export interface MatchConfig {
	/** Seconds between a goal (or the arena settling) and the next serve. */
	serveDelay: number;
	/** Seconds the arena takes to change shape when a player joins or is eliminated. */
	morphDuration: number;
	minPlayers: number;
	maxPlayers: number;
}

export const DEFAULT_MATCH_CONFIG: MatchConfig = {
	serveDelay: 0.8,
	morphDuration: 0.9,
	minPlayers: MIN_PLAYERS,
	maxPlayers: 12
};

export interface PlayerState {
	id: PlayerId;
	/** Paddle position along its goal, -1..1. Survives the arena changing shape. */
	offset: number;
	input: LaneInput;
	/** Driven by the computer instead of `input`. */
	ai: boolean;
	/** Where on its paddle a computer player tries to hit the ball; re-rolled after every paddle hit. */
	aim: number;
	/** Goals let in. */
	conceded: number;
}

/** The arena changing shape: a player joining or being eliminated. */
export interface Morph {
	change: ArenaChange<PlayerId>;
	kind: 'add' | 'remove';
	player: PlayerId;
	elapsed: number;
}

export interface MatchState {
	config: MatchConfig;
	/** The settled arena (during a morph: the arena before it). */
	arena: Arena<PlayerId>;
	morph?: Morph;
	/** The shape right now, mid-morph or settled. */
	shape: Shape;
	players: Map<PlayerId, PlayerState>;
	ball: Ball;
	/** False while waiting to serve or while the arena changes shape. */
	ballLive: boolean;
	/** Seconds until the next serve, while the ball isn't live. */
	serveIn: number;
	/** Seconds the current rally has been in play. Drives the ball's speed; resets after each score. */
	rallyTime: number;
	/** Last player whose paddle touched the ball this rally. */
	lastTouch?: PlayerId;
	/** Seeded random state (see rng.ts). */
	rng: number;
}

export type MatchEvent =
	| { type: 'serve'; toward: PlayerId }
	| { type: 'paddleHit'; player: PlayerId }
	| { type: 'bumperHit' }
	| { type: 'wallHit' }
	| { type: 'goal'; against: PlayerId; lastTouch?: PlayerId }
	| { type: 'morphStart'; kind: 'add' | 'remove'; player: PlayerId }
	| { type: 'morphEnd'; kind: 'add' | 'remove'; player: PlayerId };

export interface CreateMatchOptions {
	players: { id: PlayerId; ai?: boolean }[];
	seed?: number;
	config?: Partial<MatchConfig>;
}

export function createMatch({ players, seed = 1, config }: CreateMatchOptions): MatchState {
	const arena = createArena(players.map((p) => p.id));
	const state: MatchState = {
		config: { ...DEFAULT_MATCH_CONFIG, ...config },
		arena,
		shape: arena.shape,
		players: new Map(),
		ball: { x: 0, y: 0, vx: 0, vy: 0 },
		ballLive: false,
		serveIn: 0,
		rallyTime: 0,
		rng: seed >>> 0
	};
	state.serveIn = state.config.serveDelay;
	for (const p of players) state.players.set(p.id, newPlayer(p.id, p.ai ?? false));
	return state;
}

function newPlayer(id: PlayerId, ai: boolean): PlayerState {
	return { id, offset: 0, input: 0, ai, aim: 0, conceded: 0 };
}

// ─── Commands ────────────────────────────────────────────────────────────────

export function setInput(state: MatchState, id: PlayerId, input: LaneInput): void {
	const player = state.players.get(id);
	if (player) player.input = input;
}

/** Add a player; their goal grows into the arena. Returns the events, or none if it isn't allowed right now. */
export function addPlayer(state: MatchState, id: PlayerId, opts: { ai?: boolean } = {}): MatchEvent[] {
	if (state.morph || state.players.has(id) || goalCount(state.arena) >= state.config.maxPlayers) return [];
	state.players.set(id, newPlayer(id, opts.ai ?? false));
	return startMorph(state, planAdd(state.arena, id, randomFn(state)), 'add', id);
}

/** Eliminate a player; their goal collapses. Returns the events, or none if it isn't allowed right now. */
export function eliminate(state: MatchState, id: PlayerId): MatchEvent[] {
	if (state.morph || goalCount(state.arena) <= state.config.minPlayers) return [];
	const index = goalIndex(state.arena.sides, id);
	const change = index >= 0 ? planRemove(state.arena, index) : undefined;
	return change ? startMorph(state, change, 'remove', id) : [];
}

function startMorph(state: MatchState, change: ArenaChange<PlayerId>, kind: Morph['kind'], player: PlayerId): MatchEvent[] {
	state.morph = { change, kind, player, elapsed: 0 };
	state.shape = change.start;
	endRally(state);
	return [{ type: 'morphStart', kind, player }];
}

/** Ball back to the middle, speed clock reset; the next serve waits for `serveIn`. */
function endRally(state: MatchState) {
	Object.assign(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });
	state.ballLive = false;
	state.serveIn = state.config.serveDelay;
	state.rallyTime = 0;
	state.lastTouch = undefined;
}

// ─── Simulation ──────────────────────────────────────────────────────────────

/** Advance the match by `dt` seconds. */
export function tick(state: MatchState, dt: number): MatchEvent[] {
	if (state.morph) return stepMorph(state, dt);

	const events: MatchEvent[] = [];
	const sides = worldSides(state.shape);
	const kinds = state.arena.sides;
	movePaddles(state, sides, dt);

	if (!state.ballLive) {
		state.serveIn -= dt;
		if (state.serveIn > 0) return events;
		const goals = kinds.flatMap((k, i) => (k.type === 'goal' ? [i] : []));
		const target = goals[Math.floor(nextRandom(state) * goals.length)];
		serve(state.ball, sides[target], ballSpeedAt(0), randomFn(state));
		state.ballLive = true;
		events.push({ type: 'serve', toward: playerAt(kinds, target)! });
	}

	// The speed-up clock only runs while the ball is in play.
	state.rallyTime += dt;
	const result = stepBall(state.ball, dt, {
		shape: state.shape,
		kinds,
		paddles: paddlesFor(state, kinds, sides),
		speed: ballSpeedAt(state.rallyTime),
		random: randomFn(state)
	});

	for (const hit of result.hits) {
		if (hit.kind === 'paddle') {
			const id = playerAt(kinds, hit.index)!;
			state.lastTouch = id;
			for (const p of state.players.values()) if (p.ai) p.aim = (nextRandom(state) * 2 - 1) * 0.8;
			events.push({ type: 'paddleHit', player: id });
		} else {
			events.push({ type: hit.kind === 'wall' ? 'wallHit' : 'bumperHit' });
		}
	}

	if (result.goal !== undefined) {
		const against = playerAt(kinds, result.goal)!;
		const player = state.players.get(against);
		if (player) player.conceded++;
		events.push({ type: 'goal', against, lastTouch: state.lastTouch });
		endRally(state);
	}
	return events;
}

function stepMorph(state: MatchState, dt: number): MatchEvent[] {
	const morph = state.morph!;
	morph.elapsed += dt;
	const t = Math.min(1, morph.elapsed / state.config.morphDuration);
	state.shape = shapeAt(morph.change.transition, easeInOutCubic(t));
	if (t < 1) return [];

	state.arena = finish(morph.change);
	state.shape = state.arena.shape;
	state.morph = undefined;
	if (morph.kind === 'remove') state.players.delete(morph.player);
	endRally(state);
	return [{ type: 'morphEnd', kind: morph.kind, player: morph.player }];
}

function movePaddles(state: MatchState, sides: Side[], dt: number) {
	state.arena.sides.forEach((kind, i) => {
		if (kind.type !== 'goal') return;
		const player = state.players.get(kind.player);
		if (!player) return;
		const ends = goalEnds(state.arena.sides, i);
		if (player.ai) {
			player.offset = aiOffset({ side: sides[i], ends, offset: player.offset, ball: state.ball, dt, aim: player.aim });
		} else {
			const travel = paddleTravel(sides[i], ends);
			const delta = travel > 0 ? (player.input * PADDLE_SPEED * dt) / travel : 0;
			player.offset = Math.max(-1, Math.min(1, player.offset + delta));
		}
	});
}

// ─── Queries (for rendering and networking) ──────────────────────────────────

/** Progress of the current shape change, eased (0..1); 1 when the arena is settled. */
export function morphProgress(state: MatchState): number {
	return state.morph ? easeInOutCubic(Math.min(1, state.morph.elapsed / state.config.morphDuration)) : 1;
}

/**
 * What each side looks like now. Mid-morph, sides cross-fade from `from` to `to` by `t`;
 * otherwise all three describe the settled arena.
 */
export function sideLooks(state: MatchState): { from: SideKind<PlayerId>[]; to: SideKind<PlayerId>[]; t: number } {
	if (!state.morph) return { from: state.arena.sides, to: state.arena.sides, t: 1 };
	return { from: state.morph.change.from, to: state.morph.change.to, t: morphProgress(state) };
}

/** Paddle geometry for each side of `kinds` (undefined for walls and empty sides). */
export function paddlesFor(
	state: MatchState,
	kinds: SideKind<PlayerId>[],
	sides: Side[] = worldSides(state.shape)
): (Paddle | undefined)[] {
	return kinds.map((k, i) =>
		k.type === 'goal' ? paddleFor(sides[i], goalEnds(kinds, i), state.players.get(k.player)?.offset ?? 0) : undefined
	);
}

/** Index of `id`'s goal in `kinds`, or -1. */
export function goalIndex(kinds: SideKind<PlayerId>[], id: PlayerId): number {
	return kinds.findIndex((k) => k.type === 'goal' && k.player === id);
}

function playerAt(kinds: SideKind<PlayerId>[], index: number): PlayerId | undefined {
	const k = kinds[index];
	return k?.type === 'goal' ? k.player : undefined;
}
