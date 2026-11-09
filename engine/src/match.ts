/**
 * A match: the full game loop, independent of any UI or network.
 *
 *   const match = createMatch({ players: [{ id: 'a' }, { id: 'b', ai: true }], seed: 1 });
 *   setInput(match, 'a', 1);
 *   const events = tick(match, 1 / 60);
 *
 * The game server drives it this way (and tests do too): feed in inputs and commands, call
 * `tick`, then broadcast the state and react to the returned events.
 * All randomness comes from the seeded state, so the same seed and inputs replay identically.
 *
 * Hooks for powerups and game modes, all plain data on the state:
 *  - `tuning`: every physics number (ball speed and size, paddle length and speed, bumper size…)
 *  - `players.get(id).paddle`: each paddle's length scale and depth (distance from its goal line)
 *  - `cornerScale`: per-corner bumper size by `cornerKey` (0 removes that bumper)
 *    (paddle `lengthScale` and `cornerScale` are rebuilt from active powerup effects every tick,
 *    so change them by adding an effect, not by writing them directly)
 *  - `obstacles`: extra colliders, e.g. lines drawn on the arena
 *
 * Powerups (powerups.ts) are built on those hooks: bubbles spawn, the ball collects them for
 * whoever touched it last, and active effects are re-applied every tick.
 */
import { aiOffset, aiRoamTarget, type AimTarget } from './ai';
import {
	cornerKey,
	createArena,
	finish,
	goalCount,
	hasBumper,
	MIN_PLAYERS,
	planAdd,
	planRemove,
	type Arena,
	type ArenaChange,
	type SideKind
} from './arena';
import { easeInOutCubic, shapeAt, vertices, type Shape, type Side } from './geometry';
import { alongPosition, defaultPose, depthOf, goalEnds, paddleFor, paddleTravel, type GoalEnds, type Paddle, type PaddlePose } from './paddle';
import { glide, homePose, roamContext, roamStep, type RoamDelta } from './roam';
import { serve, stepBall, worldSides, type Ball, type Collider } from './physics';
import {
	activeWells,
	applyEffects,
	clearBubbles,
	clearWells,
	createPowerupState,
	DEFAULT_POWERUP_CONFIG,
	isRoaming,
	stepPowerups,
	stepSpin,
	type HeldPowerup,
	type PowerupConfig,
	type PowerupKind,
	type PowerupState
} from './powerups';
import { clearPaint, paintColliders } from './paint';
import { nextRandom, randomFn } from './rng';
import { ballSpeedAt, DEFAULT_TUNING, type Tuning } from './tuning';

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
	/**
	 * Goals a player can let in before they're knocked out. Undefined = unlimited (no one is ever
	 * knocked out by goals).
	 */
	lives?: number;
}

export const DEFAULT_MATCH_CONFIG: Readonly<MatchConfig> = Object.freeze({
	serveDelay: 0.8,
	morphDuration: 0.9,
	minPlayers: MIN_PLAYERS,
	maxPlayers: 12
});

export interface PlayerState {
	id: PlayerId;
	/** Where the paddle is and how big it is. Survives the arena changing shape. */
	paddle: PaddlePose;
	input: LaneInput;
	/** With Free Roam: pushing the paddle away from (+1) or back toward (-1) the goal line. */
	depthInput: LaneInput;
	/** With Free Roam: turning the paddle (+1 = toward the goal's end vertex, -1 = the other way). */
	turnInput: LaneInput;
	/** Driven by the computer instead of `input`. */
	ai: boolean;
	/** Where on its paddle a computer player tries to hit the ball; re-rolled after every paddle hit. */
	aim: number;
	/** Goals let in. */
	conceded: number;
	/** Powerup waiting to be used. */
	held?: HeldPowerup;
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
	tuning: Tuning;
	/** The settled arena (during a morph: the arena before it). */
	arena: Arena<PlayerId>;
	morph?: Morph;
	/** The shape right now, mid-morph or settled. */
	shape: Shape;
	players: Map<PlayerId, PlayerState>;
	/** Bumper size multiplier by `cornerKey` (missing = 1, 0 = removed). */
	cornerScale: Map<string, number>;
	/** Extra colliders added by powerups or game modes. Tag them `{ type: 'obstacle', id }`. */
	obstacles: Collider[];
	/** The ball (the main one, if Extra Ball has added more). */
	ball: Ball;
	/** Extra balls in play (Extra Ball powerup). Cleared when the rally ends. */
	extraBalls: ExtraBall[];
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
	/** Seconds since the match began (keeps running through shape changes). */
	time: number;
	/** Players to knock out once the current shape change finishes. */
	pendingOut: PlayerId[];
	/** Set when the match is over; nothing moves after that. */
	winner?: PlayerId;
	powerupConfig: PowerupConfig;
	/** Bubbles on the field and effects in play. */
	powerups: PowerupState;
}

/** An extra ball from the Extra Ball powerup. It remembers who touched it last, separately. */
export interface ExtraBall extends Ball {
	id: number;
	lastTouch?: PlayerId;
}

/** A ball's movement this tick, for things that care where balls went (collecting bubbles). */
export interface BallPath {
	from: { x: number; y: number };
	to: { x: number; y: number };
	toucher?: PlayerId;
}

/** Every ball in play: the main one first, then any extras. */
export function allBalls(state: MatchState): Ball[] {
	return [state.ball, ...state.extraBalls];
}

export type MatchEvent =
	/** `toward`: whose goal the serve is heading for (undefined if it's heading for a wall first). */
	| { type: 'serve'; toward?: PlayerId }
	| { type: 'paddleHit'; player: PlayerId }
	| { type: 'bumperHit' }
	| { type: 'wallHit' }
	| { type: 'obstacleHit'; id: string }
	| { type: 'goal'; against: PlayerId; lastTouch?: PlayerId }
	| { type: 'morphStart'; kind: 'add' | 'remove'; player: PlayerId }
	| { type: 'morphEnd'; kind: 'add' | 'remove'; player: PlayerId }
	| { type: 'knockedOut'; player: PlayerId }
	| { type: 'matchOver'; winner: PlayerId }
	| { type: 'bubbleSpawned'; id: number; kind: PowerupKind }
	| { type: 'powerupCollected'; player: PlayerId; kind: PowerupKind; x: number; y: number }
	/** `reversed`: a Spin Arena used while the arena was already spinning, switching its direction. */
	| { type: 'powerupUsed'; player: PlayerId; kind: PowerupKind; reversed?: boolean }
	| { type: 'effectEnded'; kind: PowerupKind; owner: PlayerId }
	| { type: 'painted'; player: PlayerId; id: number }
	| { type: 'wellPlaced'; player: PlayerId; x: number; y: number };

export interface CreateMatchOptions {
	players: { id: PlayerId; ai?: boolean }[];
	seed?: number;
	config?: Partial<MatchConfig>;
	tuning?: Partial<Tuning>;
	powerups?: Partial<PowerupConfig>;
}

export function createMatch({ players, seed = 1, config, tuning, powerups }: CreateMatchOptions): MatchState {
	const arena = createArena(players.map((p) => p.id));
	const state: MatchState = {
		config: { ...DEFAULT_MATCH_CONFIG, ...config },
		tuning: { ...DEFAULT_TUNING, ...tuning },
		arena,
		shape: arena.shape,
		players: new Map(),
		cornerScale: new Map(),
		obstacles: [],
		ball: { x: 0, y: 0, vx: 0, vy: 0 },
		extraBalls: [],
		ballLive: false,
		serveIn: 0,
		rallyTime: 0,
		rng: seed >>> 0,
		time: 0,
		pendingOut: [],
		powerupConfig: { ...DEFAULT_POWERUP_CONFIG, ...powerups },
		powerups: { bubbles: [], effects: [], spin: { velocity: 0, angle: 0, target: 0 }, paint: [], spawnIn: 0, nextId: 1 }
	};
	state.powerups = createPowerupState(state, state.powerupConfig);
	state.serveIn = state.config.serveDelay;
	for (const p of players) state.players.set(p.id, newPlayer(state, p.id, p.ai ?? false));
	return state;
}

function newPlayer(state: MatchState, id: PlayerId, ai: boolean): PlayerState {
	return { id, paddle: defaultPose(state.tuning), input: 0, depthInput: 0, turnInput: 0, ai, aim: 0, conceded: 0 };
}

// ─── Commands ────────────────────────────────────────────────────────────────

/**
 * A player's controls: `input` slides the paddle along the goal. With Free Roam, `depth` moves it
 * away from (+1) or back toward (-1) its goal line and `turn` rotates it.
 */
export function setInput(state: MatchState, id: PlayerId, input: LaneInput, depth: LaneInput = 0, turn: LaneInput = 0): void {
	const player = state.players.get(id);
	if (!player) return;
	player.input = input;
	player.depthInput = depth;
	player.turnInput = turn;
}

/** Add a player; their goal grows into the arena. Returns the events, or none if it isn't allowed right now. */
export function addPlayer(state: MatchState, id: PlayerId, opts: { ai?: boolean } = {}): MatchEvent[] {
	if (state.morph || state.players.has(id) || goalCount(state.arena) >= state.config.maxPlayers) return [];
	state.players.set(id, newPlayer(state, id, opts.ai ?? false));
	return startMorph(state, planAdd(state.arena, id, randomFn(state)), 'add', id);
}

/** Eliminate a player; their goal collapses. Returns the events, or none if it isn't allowed right now. */
export function eliminate(state: MatchState, id: PlayerId): MatchEvent[] {
	if (state.morph || state.winner !== undefined || goalCount(state.arena) <= state.config.minPlayers) return [];
	const index = goalIndex(state.arena.sides, id);
	const change = index >= 0 ? planRemove(state.arena, index) : undefined;
	return change ? startMorph(state, change, 'remove', id) : [];
}

/**
 * Knock a player out of the game: they ran out of lives, or left. Their goal collapses; if that
 * leaves only one player, the match is over and they win. If the arena is mid-change, the
 * knockout waits until it settles.
 */
export function knockOut(state: MatchState, id: PlayerId): MatchEvent[] {
	if (state.winner !== undefined || goalIndex(state.arena.sides, id) < 0) return [];
	if (state.morph) {
		if (!state.pendingOut.includes(id)) state.pendingOut.push(id);
		return [];
	}
	if (goalCount(state.arena) > state.config.minPlayers) {
		return [{ type: 'knockedOut', player: id }, ...eliminate(state, id)];
	}
	// Last two: the other one wins.
	const winner = state.arena.sides.find((k) => k.type === 'goal' && k.player !== id);
	if (!winner || winner.type !== 'goal') return [];
	state.winner = winner.player;
	endRally(state);
	return [
		{ type: 'knockedOut', player: id },
		{ type: 'matchOver', winner: winner.player }
	];
}

/** Goals `id` can still let in before being knocked out (Infinity without a lives limit). */
export function livesLeft(state: MatchState, id: PlayerId): number {
	const lives = state.config.lives;
	const player = state.players.get(id);
	if (lives === undefined || !player) return Infinity;
	return Math.max(0, lives - player.conceded);
}

function startMorph(state: MatchState, change: ArenaChange<PlayerId>, kind: Morph['kind'], player: PlayerId): MatchEvent[] {
	state.morph = { change, kind, player, elapsed: 0 };
	state.shape = change.start;
	endRally(state);
	// Bubble spots, paint and gravity wells are only valid for the old shape.
	clearBubbles(state);
	clearPaint(state);
	clearWells(state);
	return [{ type: 'morphStart', kind, player }];
}

/** Ball back to the middle, speed clock reset; the next serve waits for `serveIn`. */
function endRally(state: MatchState) {
	Object.assign(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });
	state.extraBalls = [];
	state.ballLive = false;
	state.serveIn = state.config.serveDelay;
	state.rallyTime = 0;
	state.lastTouch = undefined;
}

// ─── Simulation ──────────────────────────────────────────────────────────────

/** Advance the match by `dt` seconds. */
export function tick(state: MatchState, dt: number): MatchEvent[] {
	if (state.winner !== undefined) return [];
	state.time += dt;
	if (state.morph) return stepMorph(state, dt);

	const events: MatchEvent[] = [];
	applyEffects(state);
	const spinStep = stepSpin(state, dt);
	const spin = spinStep.velocity;
	if (spinStep.finished && spinStep.owner !== undefined) {
		events.push({ type: 'effectEnded', kind: 'spinArena', owner: spinStep.owner });
	}
	const sides = worldSides(state.shape);
	const kinds = state.arena.sides;
	const before = paddlesFor(state, kinds, sides);
	movePaddles(state, sides, dt);

	if (!state.ballLive) {
		state.serveIn -= dt;
		if (state.serveIn > 0) return [...events, ...stepPowerups(state, dt)];
		const angle = serveAngle(state, sides);
		serve(state.ball, angle, ballSpeedAt(0, state.tuning));
		state.ballLive = true;
		events.push({ type: 'serve', toward: playerAt(kinds, firstSideHit(sides, kinds, angle)) });
	}

	// The speed-up clock only runs while the ball is in play.
	state.rallyTime += dt;
	const colliders = buildColliders(state, sides, before);
	const speed = ballSpeedAt(state.rallyTime, state.tuning);
	const random = randomFn(state);
	const wells = activeWells(state);

	/** Move one ball, report what it hit, and return where it scored (if it did). */
	const moveBall = (ball: Ball, setTouch: (id: PlayerId) => void) => {
		const from = { x: ball.x, y: ball.y };
		const result = stepBall(ball, dt, { colliders, speed, tuning: state.tuning, random, spin, wells });
		for (const tag of result.hits) {
			if (tag.type === 'paddle') {
				const id = playerAt(kinds, tag.side)!;
				setTouch(id);
				for (const p of state.players.values()) if (p.ai) p.aim = (nextRandom(state) * 2 - 1) * 0.8;
				events.push({ type: 'paddleHit', player: id });
			} else if (tag.type === 'bumper') {
				events.push({ type: 'bumperHit' });
			} else if (tag.type === 'wall') {
				events.push({ type: 'wallHit' });
			} else if (tag.type === 'obstacle') {
				events.push({ type: 'obstacleHit', id: tag.id });
			}
		}
		return { from, goal: result.goal?.type === 'goal' ? playerAt(kinds, result.goal.side) : undefined };
	};

	const main = moveBall(state.ball, (id) => (state.lastTouch = id));
	const paths: BallPath[] = [{ from: main.from, to: { x: state.ball.x, y: state.ball.y }, toucher: state.lastTouch }];
	const extraGoals: { ball: ExtraBall; against: PlayerId }[] = [];
	for (const extra of state.extraBalls) {
		const moved = moveBall(extra, (id) => (extra.lastTouch = id));
		paths.push({ from: moved.from, to: { x: extra.x, y: extra.y }, toucher: extra.lastTouch });
		if (moved.goal !== undefined) extraGoals.push({ ball: extra, against: moved.goal });
	}

	// Powerups see the balls' paths this tick before any goal resets them.
	events.push(...stepPowerups(state, dt, paths));

	const concede = (against: PlayerId, lastTouch: PlayerId | undefined) => {
		const player = state.players.get(against);
		if (player) player.conceded++;
		events.push({ type: 'goal', against, lastTouch });
	};

	// Extra balls that scored leave play; the rally goes on with the rest.
	for (const { ball, against } of extraGoals) {
		if (!state.ballLive) break; // an earlier goal already ended the rally
		state.extraBalls = state.extraBalls.filter((b) => b !== ball);
		concede(against, ball.lastTouch);
		if (livesLeft(state, against) <= 0) {
			endRally(state);
			events.push(...knockOut(state, against));
		}
	}

	if (state.ballLive && main.goal !== undefined) {
		concede(main.goal, state.lastTouch);
		const next = state.extraBalls.shift();
		if (next) {
			// An extra ball takes over as the main one; the rally goes on.
			const { id: _id, lastTouch, ...ball } = next;
			Object.assign(state.ball, ball);
			state.lastTouch = lastTouch;
		} else {
			endRally(state);
		}
		if (livesLeft(state, main.goal) <= 0) {
			if (state.ballLive) endRally(state);
			events.push(...knockOut(state, main.goal));
		}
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
	const events: MatchEvent[] = [{ type: 'morphEnd', kind: morph.kind, player: morph.player }];
	const next = state.pendingOut.shift();
	if (next !== undefined) events.push(...knockOut(state, next));
	return events;
}

function movePaddles(state: MatchState, sides: Side[], dt: number) {
	const kinds = state.arena.sides;
	const t = state.tuning;
	kinds.forEach((kind, i) => {
		if (kind.type !== 'goal') return;
		const player = state.players.get(kind.player);
		if (!player) return;
		const side = sides[i];
		const ends = endsOf(state, kinds, i);
		const pose = player.paddle;

		if (isRoaming(state, player.id)) {
			// Free Roam: anywhere legal, and it can turn.
			const ctx = roamContextFor(state, i, sides);
			const step = t.paddleSpeed * dt;
			const turn = t.roamTurnSpeed * dt;
			let delta: RoamDelta;
			if (player.ai) {
				const target = aiRoamTarget({ ctx, pose, ball: threatTo(state, side), targets: aimTargets(state, i, sides) });
				const toward = (from: number, to: number, max: number) => Math.max(-max, Math.min(max, to - from));
				const aiStep = step * t.aiSkill;
				delta = {
					along: toward(pose.along ?? alongPosition(side, ends, pose, t), target.along, aiStep),
					depth: toward(pose.depth, target.depth, aiStep),
					angle: toward(pose.angle, target.angle, turn)
				};
			} else {
				delta = { along: player.input * step, depth: player.depthInput * step, angle: player.turnInput * turn };
			}
			player.paddle = roamStep(ctx, pose, delta);
			return;
		}

		if (pose.along !== undefined) {
			// Free Roam just ended: glide back to the goal line, then rejoin the lane.
			const ctx = roamContextFor(state, i, sides);
			const home = homePose(ctx, pose);
			const next = glide(pose, home, t.paddleSpeed * dt, t.roamTurnSpeed * dt);
			if (next.along === home.along && next.depth === home.depth && next.angle === home.angle) {
				const travel = paddleTravel(side, ends, { ...next, along: undefined, angle: 0 }, t);
				player.paddle = { ...next, along: undefined, angle: 0, offset: travel > 0 ? home.along / travel : 0 };
			} else {
				player.paddle = next;
			}
			return;
		}

		if (player.ai) {
			pose.offset = aiOffset({ side, ends, pose, ball: threatTo(state, side), dt, aim: player.aim, tuning: t });
		} else {
			const travel = paddleTravel(side, ends, pose, t);
			const delta = travel > 0 ? (player.input * t.paddleSpeed * dt) / travel : 0;
			pose.offset = Math.max(-1, Math.min(1, pose.offset + delta));
		}
	});
}

/** Most a serve can point toward a wall (radians off straight at it) before it's re-rolled. */
const SERVE_WALL_MARGIN = (30 * Math.PI) / 180;

/**
 * A random serve direction. Anything goes, except nearly straight at a wall (only the 2-player
 * court has walls): that would just bounce between the walls without ever reaching a goal.
 */
function serveAngle(state: MatchState, sides: Side[]): number {
	const walls = sides.filter((_, i) => state.arena.sides[i].type === 'wall');
	for (let attempt = 0; attempt < 50; attempt++) {
		const angle = nextRandom(state) * Math.PI * 2;
		const dir = { x: Math.cos(angle), y: Math.sin(angle) };
		// Straight at a wall means moving against its inward normal.
		const tooSteep = walls.some((w) => -(dir.x * w.normal.x + dir.y * w.normal.y) > Math.cos(SERVE_WALL_MARGIN));
		if (!tooSteep) return angle;
	}
	return 0;
}

/** Index of the first side a ball leaving the center at `angle` would reach. */
function firstSideHit(sides: Side[], kinds: SideKind<PlayerId>[], angle: number): number {
	const dir = { x: Math.cos(angle), y: Math.sin(angle) };
	let best = -1;
	let soonest = Infinity;
	sides.forEach((s, i) => {
		if (kinds[i].type === 'none') return;
		const toward = -(dir.x * s.normal.x + dir.y * s.normal.y);
		if (toward <= 1e-9) return;
		const t = depthOf(s, { x: 0, y: 0 }) / toward;
		if (t < soonest) {
			soonest = t;
			best = i;
		}
	});
	return best;
}

/**
 * The ball a computer player should worry about: of the balls heading toward its goal, the one
 * that gets there first. If none are, the main ball.
 */
function threatTo(state: MatchState, side: Side): Ball {
	if (!state.extraBalls.length) return state.ball;
	let best = state.ball;
	let soonest = Infinity;
	for (const b of allBalls(state)) {
		const toward = -(b.vx * side.normal.x + b.vy * side.normal.y);
		if (toward <= 0) continue;
		const t = depthOf(side, b) / toward;
		if (t < soonest) {
			soonest = t;
			best = b;
		}
	}
	return best;
}

/** Free Roam limits for the player whose goal is side `i`. */
export function roamContextFor(state: MatchState, i: number, sides: Side[] = worldSides(state.shape)) {
	const kinds = state.arena.sides;
	return roamContext(sides, kinds, i, state.tuning, (v) => bumperRadius(state, kinds, v));
}

/** Enemy goals (and where their paddles are) for a roaming bot to aim at. */
function aimTargets(state: MatchState, mine: number, sides: Side[]): AimTarget[] {
	const kinds = state.arena.sides;
	const paddles = paddlesFor(state, kinds, sides);
	return kinds.flatMap((k, j) => (k.type === 'goal' && j !== mine ? [{ side: sides[j], paddleCenter: paddles[j]?.center }] : []));
}

/**
 * Everything the ball can hit right now, in the order it's checked: sides (walls bounce, goal
 * lines score), bumpers, paddles, then obstacles.
 */
export function buildColliders(
	state: MatchState,
	sides: Side[] = worldSides(state.shape),
	/** Paddles as they were at the start of this tick, so moving paddles hit the ball properly. */
	before?: (Paddle | undefined)[]
): Collider[] {
	const kinds = state.arena.sides;
	const colliders: Collider[] = [];

	kinds.forEach((kind, i) => {
		const side = sides[i];
		if (kind.type === 'none' || side.length < 1e-6) return;
		colliders.push({
			shape: 'halfplane',
			tag: kind.type === 'wall' ? { type: 'wall', side: i } : { type: 'goal', side: i },
			point: side.a,
			normal: side.normal,
			response: kind.type === 'wall' ? 'reflect' : 'goal'
		});
	});

	vertices(state.shape, { x: 0, y: 0 }, 1).forEach((center, v) => {
		const radius = bumperRadius(state, kinds, v);
		if (radius > 0) colliders.push({ shape: 'circle', tag: { type: 'bumper', vertex: v }, center, radius });
	});

	paddlesFor(state, kinds, sides).forEach((p, i) => {
		if (!p) return;
		colliders.push({
			shape: 'capsule',
			tag: { type: 'paddle', side: i },
			a: p.a,
			b: p.b,
			radius: state.tuning.paddleRadius,
			// The paddle's own facing, so a turned paddle aims its returns.
			aim: { center: p.center, half: p.half, normal: p.normal, tangent: p.tangent },
			prevA: before?.[i]?.a,
			prevB: before?.[i]?.b
		});
	});

	colliders.push(...state.obstacles, ...paintColliders(state));
	return colliders;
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

/** Bumper radius at vertex `v` of `kinds` (0 if there's no bumper there, or a powerup removed it). */
export function bumperRadius(state: MatchState, kinds: SideKind<PlayerId>[], v: number): number {
	return bumperRadiusAt(kinds, v, state.tuning, (key) => state.cornerScale.get(key) ?? 1);
}

/** Same as `bumperRadius`, for callers without a full match (e.g. a client drawing a network snapshot). */
export function bumperRadiusAt<P>(kinds: SideKind<P>[], v: number, tuning: Tuning, scale: (key: string) => number): number {
	if (!hasBumper(kinds, v)) return 0;
	const key = cornerKey(kinds, v);
	return tuning.bumperRadius * (key === undefined ? 1 : scale(key));
}

/** What's at each end of goal `i` of `kinds`. */
export function endsOf(state: MatchState, kinds: SideKind<PlayerId>[], i: number): GoalEnds {
	return goalEnds(kinds, i, (v) => bumperRadius(state, kinds, v));
}

/** Paddle geometry for each side of `kinds` (undefined for walls and empty sides). */
export function paddlesFor(
	state: MatchState,
	kinds: SideKind<PlayerId>[],
	sides: Side[] = worldSides(state.shape)
): (Paddle | undefined)[] {
	return kinds.map((k, i) => {
		const player = k.type === 'goal' ? state.players.get(k.player) : undefined;
		return player ? paddleFor(sides[i], endsOf(state, kinds, i), player.paddle, state.tuning) : undefined;
	});
}

/** Index of `id`'s goal in `kinds`, or -1. */
export function goalIndex(kinds: SideKind<PlayerId>[], id: PlayerId): number {
	return kinds.findIndex((k) => k.type === 'goal' && k.player === id);
}

function playerAt(kinds: SideKind<PlayerId>[], index: number): PlayerId | undefined {
	const k = kinds[index];
	return k?.type === 'goal' ? k.player : undefined;
}
