/**
 * Powerups: bubbles that spawn in the open middle of the arena. The ball collects one by passing
 * through it, and the player who last touched the ball gets it. Players hold one at a time and
 * use it when they like (bots use theirs after a moment).
 *
 * Effects never mutate the game permanently. Each tick, `applyEffects` rebuilds every effect-driven
 * value (paddle lengths, bumper sizes) from scratch from the list of active effects, so effects
 * stack, fade in and out, and expire without any undo logic.
 *
 * Adding a powerup:
 *   1. add its kind to `PowerupKind` and an entry to `POWERUPS`
 *   2. describe what it does in `applyEffects` (or as a one-off in `usePowerup`, or per tick like
 *      `stepSpin`, or by checking for it where it matters like `isRoaming`)
 */
import { cornerKey, goalCount, hasBumper } from './arena';
import { allBalls, type BallPath, type MatchEvent, type MatchState, type PlayerId } from './match';
import { PAINT, stepPaint, type PaintProgress, type PaintSegment } from './paint';
import { worldSides } from './physics';
import { nextRandom } from './rng';
import type { GravityWell } from './gravity';
import { inPowerupArea } from './zone';

export type PowerupKind =
	| 'shrinkOpponents'
	| 'removeBarriers'
	| 'spinArena'
	| 'freeRoam'
	| 'paint'
	| 'growPaddle'
	| 'extraBall'
	| 'gravityWell';

export interface PowerupInfo {
	name: string;
	/** One character to draw inside the bubble. */
	glyph: string;
	/** Seconds the effect lasts once used (0 for one-off powerups). */
	duration: number;
	/** How often it spawns relative to the others (1 = normal, 0.5 = half as often). */
	weight: number;
	/** Rare powerups get a gold, sparkling bubble. */
	rare?: boolean;
}

export const POWERUPS: Readonly<Record<PowerupKind, PowerupInfo>> = Object.freeze({
	shrinkOpponents: { name: 'Shrink Opponents', glyph: '−', duration: 10, weight: 1 },
	removeBarriers: { name: 'Remove Barriers', glyph: '○', duration: 10, weight: 1 },
	spinArena: { name: 'Spin Arena', glyph: '↻', duration: 8, weight: 1 },
	freeRoam: { name: 'Free Roam', glyph: '✥', duration: 10, weight: 1 },
	paint: { name: 'Paint', glyph: '✎', duration: 8, weight: 1 },
	growPaddle: { name: 'Grow Paddle', glyph: '+', duration: 10, weight: 1 },
	extraBall: { name: 'Extra Ball', glyph: '●', duration: 0, weight: 0.7, rare: true },
	gravityWell: { name: 'Gravity Well', glyph: '◎', duration: 8, weight: 1 }
});

/** Gravity Well: seconds to pick a spot before it's dropped in the middle. */
export const WELL_PLACE_TIME = 5;
/** Gravity Well: seconds it takes to fade in and out. */
const WELL_FADE = 0.6;

export const POWERUP_KINDS = Object.keys(POWERUPS) as PowerupKind[];

/** How strongly effects change things at full strength. */
const SHRUNK_LENGTH = 0.55;
const GROWN_LENGTH = 1.6;
/** Extra Ball: most balls in play at once (the original plus extras). */
export const MAX_BALLS = 4;
/** Seconds an effect takes to fade in and out. */
const EFFECT_FADE = 0.3;
/** Spin Arena: top speed (rad/s) and how fast it speeds up, slows down or reverses (rad/s²). */
const SPIN_RATE = 0.8;
const SPIN_ACCEL = 2.5;
const FULL_TURN = Math.PI * 2;

export interface PowerupConfig {
	/** Whether bubbles spawn. Effects already in play still run (and expire) either way. */
	enabled: boolean;
	/** Which powerups can spawn. */
	kinds: PowerupKind[];
	/**
	 * Most bubbles on the field at once. Undefined (the default) = half the players still in,
	 * rounded up (see `bubbleLimit`); set a number to fix it.
	 */
	maxBubbles?: number;
	/** Seconds between spawns, picked at random in this range. */
	spawnEvery: [number, number];
	/** Seconds an uncollected bubble lasts. */
	bubbleLifetime: number;
	bubbleRadius: number;
	/** Extra empty space in front of each paddle where bubbles can't spawn. */
	paddleClearance: number;
	/** Bots use what they pick up after this many seconds (random in range). */
	botUseDelay: [number, number];
}

export const DEFAULT_POWERUP_CONFIG: Readonly<PowerupConfig> = Object.freeze({
	enabled: true,
	kinds: POWERUP_KINDS,
	spawnEvery: [2.5, 6] as [number, number],
	bubbleLifetime: 25,
	bubbleRadius: 0.06,
	paddleClearance: 0.12,
	botUseDelay: [1, 3] as [number, number]
});

export interface Bubble {
	id: number;
	kind: PowerupKind;
	x: number;
	y: number;
	/** Seconds since it spawned. */
	age: number;
}

/** A powerup someone is holding. */
export interface HeldPowerup {
	kind: PowerupKind;
	/** For bots: use it once held this long. */
	useAfter?: number;
	heldFor: number;
}

export interface ActiveEffect {
	id: number;
	kind: PowerupKind;
	owner: PlayerId;
	elapsed: number;
	duration: number;
	/** Spin Arena: 1 = clockwise on screen (canvas y points down), -1 = counter-clockwise. */
	dir?: 1 | -1;
	/** Paint: ink left and where the pen is (see paint.ts). */
	paint?: PaintProgress;
	/** Gravity Well: still choosing where to put it (its time is the placing window). */
	placing?: boolean;
	/** Gravity Well: where it is, once placed. */
	well?: { x: number; y: number };
}

/**
 * The arena's rotation from Spin Arena. A spin always ends with the arena exactly where it started:
 * it turns to `target`, which is a whole number of turns (one turn, or back to 0 after a reversal).
 */
export interface SpinState {
	/** Current angular velocity, rad/s. Ramps up and slows down smoothly to land exactly on `target`. */
	velocity: number;
	/**
	 * Total rotation since the arena was last at rest. Clients use it to hold the camera still while
	 * the arena spins. Since spins end on a whole turn, it returns to 0 with no visible jump.
	 */
	angle: number;
	/** Where `angle` is heading: +1 turn, -1 turn, or 0 (unwinding back after a late reversal). */
	target: number;
}

export interface PowerupState {
	bubbles: Bubble[];
	effects: ActiveEffect[];
	spin: SpinState;
	/** Painted walls on the field (see paint.ts). */
	paint: PaintSegment[];
	/** Seconds until the next bubble spawns. */
	spawnIn: number;
	/** Next id for bubbles and effects. */
	nextId: number;
}

export function createPowerupState(state: Pick<MatchState, 'rng'>, config: PowerupConfig): PowerupState {
	return {
		bubbles: [],
		effects: [],
		spin: { velocity: 0, angle: 0, target: 0 },
		paint: [],
		spawnIn: between(state, config.spawnEvery),
		nextId: 1
	};
}

function between(state: Pick<MatchState, 'rng'>, [min, max]: [number, number]): number {
	return min + nextRandom(state) * (max - min);
}

// ─── Spawning ────────────────────────────────────────────────────────────────

/** Most bubbles allowed on the field right now: half the players still in, rounded up (unless fixed by config). */
export function bubbleLimit(state: MatchState): number {
	return state.powerupConfig.maxBubbles ?? Math.ceil(goalCount(state.arena) / 2);
}

/**
 * Whether a bubble centered at `p` is allowed: clear of every player's zone (goal line, paddle,
 * and `paddleClearance` in front of it), clear of walls, and not overlapping the ball or another
 * bubble. The allowed area is the arena shrunk inward, so it adapts to any shape.
 */
export function canSpawnAt(state: MatchState, p: { x: number; y: number }): boolean {
	const cfg = state.powerupConfig;
	const r = cfg.bubbleRadius;
	if (!inPowerupArea(worldSides(state.shape), state.arena.sides, state.tuning, cfg, p, r)) return false;
	if (allBalls(state).some((b) => Math.hypot(p.x - b.x, p.y - b.y) < r + 0.15)) return false;
	return state.powerups.bubbles.every((b) => Math.hypot(p.x - b.x, p.y - b.y) > 2 * r + 0.05);
}

/** Pick a kind with probability proportional to its weight (`r` in [0, 1)). */
export function pickWeighted(kinds: PowerupKind[], r: number): PowerupKind {
	const total = kinds.reduce((sum, k) => sum + POWERUPS[k].weight, 0);
	let x = r * total;
	for (const k of kinds) {
		x -= POWERUPS[k].weight;
		if (x < 0) return k;
	}
	return kinds[kinds.length - 1];
}

/**
 * The powerups that can spawn right now: the ones switched on, minus any that would be useless.
 *  - Remove Barriers: not when there are no bumpers (the 2-player court).
 *  - Extra Ball: not once the balls in play plus gold bubbles already waiting reach the ball limit.
 */
export function spawnableKinds(state: MatchState): PowerupKind[] {
	const bumpers = state.arena.sides.some((_, v) => hasBumper(state.arena.sides, v));
	const goldWaiting = state.powerups.bubbles.filter((b) => b.kind === 'extraBall').length;
	const ballsFull = 1 + state.extraBalls.length + goldWaiting >= MAX_BALLS;
	return state.powerupConfig.kinds.filter((k) => {
		if (k === 'removeBarriers') return bumpers;
		if (k === 'extraBall') return !ballsFull;
		return true;
	});
}

/** Try to place a new bubble at a random allowed spot. Returns it, or undefined if no room. */
export function spawnBubble(state: MatchState): Bubble | undefined {
	const cfg = state.powerupConfig;
	const kinds = spawnableKinds(state);
	if (!kinds.length) return undefined;
	for (let attempt = 0; attempt < 40; attempt++) {
		// Uniform over the unit disc; the shape check does the rest.
		const angle = nextRandom(state) * Math.PI * 2;
		const dist = Math.sqrt(nextRandom(state));
		const p = { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist };
		if (!canSpawnAt(state, p)) continue;
		const kind = pickWeighted(kinds, nextRandom(state));
		const bubble: Bubble = { id: state.powerups.nextId++, kind, x: p.x, y: p.y, age: 0 };
		state.powerups.bubbles.push(bubble);
		return bubble;
	}
	return undefined;
}

// ─── Per-tick update ─────────────────────────────────────────────────────────

/**
 * Advance powerups by `dt`: tick effects, age and expire bubbles, spawn new ones, and let bots
 * use what they're holding. Also collects any bubble a ball passed through this tick (`paths`),
 * for whoever touched that ball last.
 */
export function stepPowerups(state: MatchState, dt: number, paths: BallPath[] = []): MatchEvent[] {
	const cfg = state.powerupConfig;
	const pu = state.powerups;
	const events: MatchEvent[] = [];

	// Effects (a Gravity Well nobody placed in time drops in the middle)
	for (const e of pu.effects) e.elapsed += dt;
	for (const e of pu.effects) if (e.placing && e.elapsed >= e.duration) placeWell(state, e.owner, { x: 0, y: 0 }, true);
	for (const e of pu.effects.filter((e) => e.elapsed >= e.duration)) {
		events.push({ type: 'effectEnded', kind: e.kind, owner: e.owner });
	}
	pu.effects = pu.effects.filter((e) => e.elapsed < e.duration);

	// Bubbles: age out, then spawn
	for (const b of pu.bubbles) b.age += dt;
	pu.bubbles = pu.bubbles.filter((b) => b.age < cfg.bubbleLifetime);
	pu.spawnIn -= dt;
	if (pu.spawnIn <= 0 && cfg.enabled) {
		pu.spawnIn = between(state, cfg.spawnEvery);
		if (pu.bubbles.length < bubbleLimit(state)) {
			const b = spawnBubble(state);
			if (b) events.push({ type: 'bubbleSpawned', id: b.id, kind: b.kind });
		}
	}

	// Collection: did a ball's path this tick pass through a bubble?
	for (const path of paths) {
		const collector = path.toucher === undefined ? undefined : state.players.get(path.toucher);
		if (!collector || collector.held) continue;
		const reach = cfg.bubbleRadius + state.tuning.ballRadius;
		const hit = pu.bubbles.find((b) => distanceToSegment(b, path.from, path.to) <= reach);
		if (!hit) continue;
		pu.bubbles = pu.bubbles.filter((b) => b !== hit);
		collector.held = {
			kind: hit.kind,
			heldFor: 0,
			useAfter: collector.ai ? between(state, cfg.botUseDelay) : undefined
		};
		events.push({ type: 'powerupCollected', player: collector.id, kind: hit.kind, x: hit.x, y: hit.y });
	}

	// Paint: expire old strokes, bots draw
	events.push(...stepPaint(state, dt));

	// Bots use theirs after a moment
	for (const p of state.players.values()) {
		if (!p.held) continue;
		p.held.heldFor += dt;
		if (p.ai && p.held.useAfter !== undefined && p.held.heldFor >= p.held.useAfter) events.push(...usePowerup(state, p.id));
	}
	return events;
}

/** Use the powerup `id` is holding, if any. */
export function usePowerup(state: MatchState, id: PlayerId): MatchEvent[] {
	const player = state.players.get(id);
	if (!player?.held || state.winner !== undefined) return [];
	const kind = player.held.kind;

	if (kind === 'extraBall') {
		// Splits off the original ball and heads the opposite way. Needs a ball in play (it stays in
		// your slot until there is one) and room for another ball.
		if (!state.ballLive || state.extraBalls.length >= MAX_BALLS - 1) return [];
		player.held = undefined;
		const b = state.ball;
		state.extraBalls.push({ id: state.powerups.nextId++, x: b.x, y: b.y, vx: -b.vx, vy: -b.vy, sincePaddle: Infinity, jam: 0, lastTouch: id });
		return [{ type: 'powerupUsed', player: id, kind }];
	}
	player.held = undefined;
	const effect: ActiveEffect = { id: state.powerups.nextId++, kind, owner: id, elapsed: 0, duration: POWERUPS[kind].duration };
	if (kind === 'paint') effect.paint = { ink: PAINT.ink };
	if (kind === 'gravityWell') {
		effect.placing = true;
		effect.duration = WELL_PLACE_TIME;
	}

	let reversed = false;
	if (kind === 'spinArena') {
		// One spin at a time. A spin turns the arena a full turn and stops where it started.
		// Using it while the arena is already spinning reverses it:
		//  - less than half a turn in: back past the start and a full turn the other way,
		//  - more than half a turn in: unwind back to the start and stop.
		const spin = state.powerups.spin;
		const current = state.powerups.effects.find((e) => e.kind === 'spinArena');
		reversed = !!current;
		if (current) {
			const dir = current.dir ?? 1;
			effect.dir = dir === 1 ? -1 : 1;
			const progress = (spin.angle * dir) / FULL_TURN; // how far into the current turn (0..1)
			spin.target = progress < 0.5 ? effect.dir * FULL_TURN : 0;
		} else {
			effect.dir = nextRandom(state) < 0.5 ? 1 : -1;
			spin.angle = 0;
			spin.target = effect.dir * FULL_TURN;
		}
		state.powerups.effects = state.powerups.effects.filter((e) => e.kind !== 'spinArena');
		effect.duration = spinTimeLeft(spin);
	}

	// Using the same powerup again while your own is still going refreshes it rather than doubling
	// up (two different players' effects still stack).
	if (kind !== 'spinArena') {
		state.powerups.effects = state.powerups.effects.filter((e) => !(e.kind === kind && e.owner === id));
	}
	state.powerups.effects.push(effect);
	if (kind === 'gravityWell' && player.ai) placeWell(state, id, botWellSpot(state, id));
	applyEffects(state);
	return [{ type: 'powerupUsed', player: id, kind, ...(reversed ? { reversed } : {}) }];
}

/** Rough seconds until a spin comes to rest (for the effect's countdown). */
function spinTimeLeft(spin: SpinState): number {
	return Math.abs(spin.target - spin.angle) / SPIN_RATE + Math.abs(spin.velocity) / SPIN_ACCEL + 0.3;
}

/**
 * Turn the arena for this tick if Spin Arena is in play, and everything sitting in it (bubbles,
 * paint, obstacles) about the center. The speed ramps up toward `SPIN_RATE`, then slows so the
 * arena lands exactly on its target: a whole turn, i.e. back where it started. Returns the angular
 * velocity used (for the physics) and whether the spin just finished.
 */
export function stepSpin(state: MatchState, dt: number): { velocity: number; finished: boolean; owner?: PlayerId } {
	const spin = state.powerups.spin;
	const effect = state.powerups.effects.find((e) => e.kind === 'spinArena');
	if (!effect && spin.velocity === 0 && spin.angle === 0) return { velocity: 0, finished: false };

	// Fastest speed that can still stop in time at the target, capped at the spin rate. It plans to
	// brake a little gentler than it can, so the speed follows the plan right down to a soft stop.
	const left = spin.target - spin.angle;
	const want = Math.sign(left) * Math.min(SPIN_RATE, Math.sqrt(2 * SPIN_ACCEL * 0.7 * Math.abs(left)));
	const maxChange = SPIN_ACCEL * dt;
	spin.velocity += Math.max(-maxChange, Math.min(maxChange, want - spin.velocity));

	let delta = spin.velocity * dt;
	let finished = false;
	if (Math.abs(left) <= Math.abs(delta) + 1e-9 && Math.sign(delta || left) === Math.sign(left)) {
		// Land exactly on the target: the arena is back where it started.
		delta = left;
		finished = true;
	}
	if (effect) effect.duration = effect.elapsed + spinTimeLeft(spin);

	if (delta !== 0) {
		const shape = { offset: state.arena.shape.offset + delta, spans: state.arena.shape.spans };
		state.arena = { ...state.arena, shape };
		state.shape = shape;
		const c = Math.cos(delta);
		const s = Math.sin(delta);
		const turn = (p: { x: number; y: number }) => {
			const x = p.x * c - p.y * s;
			p.y = p.x * s + p.y * c;
			p.x = x;
		};
		for (const b of state.powerups.bubbles) turn(b);
		for (const seg of state.powerups.paint) {
			seg.a = { ...seg.a };
			seg.b = { ...seg.b };
			turn(seg.a);
			turn(seg.b);
		}
		for (const e of state.powerups.effects) if (e.paint?.pen) turn((e.paint.pen = { ...e.paint.pen }));
		for (const e of state.powerups.effects) if (e.well) turn((e.well = { ...e.well }));
		for (const o of state.obstacles) {
			if (o.shape === 'halfplane') {
				o.point = { ...o.point };
				o.normal = { ...o.normal };
				turn(o.point);
				turn(o.normal);
			} else if (o.shape === 'circle') {
				o.center = { ...o.center };
				turn(o.center);
			} else {
				o.a = { ...o.a };
				o.b = { ...o.b };
				turn(o.a);
				turn(o.b);
			}
		}
		spin.angle += delta;
	}
	if (finished) {
		spin.velocity = 0;
		spin.angle = 0;
		spin.target = 0;
		state.powerups.effects = state.powerups.effects.filter((e) => e.kind !== 'spinArena');
	}
	return { velocity: finished ? 0 : spin.velocity, finished, owner: effect?.owner };
}

/** How strongly an effect applies right now: fades in when used and out before it ends (0..1). */
export function effectStrength(e: ActiveEffect): number {
	return Math.max(0, Math.min(1, e.elapsed / EFFECT_FADE, (e.duration - e.elapsed) / EFFECT_FADE));
}

/**
 * Rebuild everything effects control from scratch: paddle lengths and bumper sizes go back to
 * normal, then every active effect is layered on top.
 */
export function applyEffects(state: MatchState): void {
	for (const p of state.players.values()) p.paddle.lengthScale = 1;
	state.cornerScale.clear();

	for (const e of state.powerups.effects) {
		const k = effectStrength(e);
		if (e.kind === 'shrinkOpponents') {
			for (const p of state.players.values()) {
				if (p.id !== e.owner) p.paddle.lengthScale *= 1 - (1 - SHRUNK_LENGTH) * k;
			}
		} else if (e.kind === 'growPaddle') {
			const p = state.players.get(e.owner);
			if (p) p.paddle.lengthScale *= 1 + (GROWN_LENGTH - 1) * k;
		} else if (e.kind === 'removeBarriers') {
			// Every bumper except the two beside the owner's own goal.
			const kinds = state.arena.sides;
			kinds.forEach((_, v) => {
				const key = cornerKey(kinds, v);
				if (!key || !hasBumper(kinds, v) || key.split('|').includes(String(e.owner))) return;
				state.cornerScale.set(key, Math.min(state.cornerScale.get(key) ?? 1, 1 - k));
			});
		}
	}
}

/**
 * Put `id`'s Gravity Well at `p`, if they're still choosing a spot and it's in the powerup area
 * (`force` skips the area check, for dropping it in the middle when time runs out).
 */
export function placeWell(state: MatchState, id: PlayerId, p: { x: number; y: number }, force = false): MatchEvent[] {
	const effect = state.powerups.effects.find((e) => e.kind === 'gravityWell' && e.owner === id && e.placing);
	if (!effect) return [];
	if (!force && !inPowerupArea(worldSides(state.shape), state.arena.sides, state.tuning, state.powerupConfig, p)) return [];
	effect.placing = false;
	effect.well = { x: p.x, y: p.y };
	effect.elapsed = 0;
	effect.duration = POWERUPS.gravityWell.duration;
	return [{ type: 'wellPlaced', player: id, x: p.x, y: p.y }];
}

/** Gravity wells pulling right now, with their fade. */
export function activeWells(state: MatchState): GravityWell[] {
	return state.powerups.effects.flatMap((e) =>
		e.well
			? [{ x: e.well.x, y: e.well.y, strength: Math.max(0, Math.min(1, e.elapsed / WELL_FADE, (e.duration - e.elapsed) / WELL_FADE)) }]
			: []
	);
}

/**
 * Where a bot puts its well: on the way from the middle of the arena to a random enemy goal, as far
 * out as the powerup area allows, so it bends balls toward that goal.
 */
function botWellSpot(state: MatchState, id: PlayerId): { x: number; y: number } {
	const sides = worldSides(state.shape);
	const enemies = sides.filter((_, i) => {
		const k = state.arena.sides[i];
		return k.type === 'goal' && k.player !== id;
	});
	if (!enemies.length) return { x: 0, y: 0 };
	const goal = enemies[Math.floor(nextRandom(state) * enemies.length)];
	let best = { x: 0, y: 0 };
	for (let t = 0; t <= 1; t += 0.02) {
		const p = { x: goal.mid.x * t, y: goal.mid.y * t };
		if (!inPowerupArea(sides, state.arena.sides, state.tuning, state.powerupConfig, p, 0.05)) break;
		best = p;
	}
	return { x: best.x * 0.85, y: best.y * 0.85 };
}

/** Remove all gravity wells (e.g. when the arena changes shape). */
export function clearWells(state: MatchState): void {
	state.powerups.effects = state.powerups.effects.filter((e) => e.kind !== 'gravityWell');
}

/** Whether `id` can currently move their paddle off the goal line (Free Roam). */
export function isRoaming(state: MatchState, id: PlayerId): boolean {
	return state.powerups.effects.some((e) => e.kind === 'freeRoam' && e.owner === id);
}

/** Drop all bubbles (e.g. when the arena changes shape and old spots may no longer be valid). */
export function clearBubbles(state: MatchState): void {
	state.powerups.bubbles = [];
}

function distanceToSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy;
	const k = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
	return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}
