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
import type { MatchEvent, MatchState, PlayerId } from './match';
import { PAINT, stepPaint, type PaintProgress, type PaintSegment } from './paint';
import { worldSides } from './physics';
import { nextRandom } from './rng';
import { inPowerupArea } from './zone';

export type PowerupKind = 'shrinkOpponents' | 'removeBarriers' | 'spinArena' | 'freeRoam' | 'paint';

export interface PowerupInfo {
	name: string;
	/** One character to draw inside the bubble. */
	glyph: string;
	/** Seconds the effect lasts once used. */
	duration: number;
}

export const POWERUPS: Readonly<Record<PowerupKind, PowerupInfo>> = Object.freeze({
	shrinkOpponents: { name: 'Shrink Opponents', glyph: '−', duration: 10 },
	removeBarriers: { name: 'Remove Barriers', glyph: '○', duration: 10 },
	spinArena: { name: 'Spin Arena', glyph: '↻', duration: 8 },
	freeRoam: { name: 'Free Roam', glyph: '✥', duration: 10 },
	paint: { name: 'Paint', glyph: '✎', duration: 8 }
});

export const POWERUP_KINDS = Object.keys(POWERUPS) as PowerupKind[];

/** How strongly effects change things at full strength. */
const SHRUNK_LENGTH = 0.55;
/** Seconds an effect takes to fade in and out. */
const EFFECT_FADE = 0.3;
/** Spin Arena: top speed (rad/s, about one full turn over the effect) and how fast it speeds up or reverses (rad/s²). */
const SPIN_RATE = 0.8;
const SPIN_ACCEL = 2.5;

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
	spawnEvery: [5, 9] as [number, number],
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
}

/** The arena's rotation from Spin Arena. */
export interface SpinState {
	/** Current angular velocity, rad/s. Eases toward its target, so spins ramp up, slow down and reverse smoothly. */
	velocity: number;
	/**
	 * Total rotation since the arena was last at rest. Clients use it to hold the camera still while
	 * the arena spins, then ease back once it stops (when this returns to 0).
	 */
	angle: number;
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
		spin: { velocity: 0, angle: 0 },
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
	if (Math.hypot(p.x - state.ball.x, p.y - state.ball.y) < r + 0.15) return false;
	return state.powerups.bubbles.every((b) => Math.hypot(p.x - b.x, p.y - b.y) > 2 * r + 0.05);
}

/** Try to place a new bubble at a random allowed spot. Returns it, or undefined if no room. */
export function spawnBubble(state: MatchState): Bubble | undefined {
	const cfg = state.powerupConfig;
	if (!cfg.kinds.length) return undefined;
	for (let attempt = 0; attempt < 40; attempt++) {
		// Uniform over the unit disc; the shape check does the rest.
		const angle = nextRandom(state) * Math.PI * 2;
		const dist = Math.sqrt(nextRandom(state));
		const p = { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist };
		if (!canSpawnAt(state, p)) continue;
		const kind = cfg.kinds[Math.floor(nextRandom(state) * cfg.kinds.length)];
		const bubble: Bubble = { id: state.powerups.nextId++, kind, x: p.x, y: p.y, age: 0 };
		state.powerups.bubbles.push(bubble);
		return bubble;
	}
	return undefined;
}

// ─── Per-tick update ─────────────────────────────────────────────────────────

/**
 * Advance powerups by `dt`: tick effects, age and expire bubbles, spawn new ones, and let bots
 * use what they're holding. With `from` (the ball is in play), also collect any bubble the ball
 * passed through on its way from `from` to where it is now.
 */
export function stepPowerups(state: MatchState, dt: number, from?: { x: number; y: number }): MatchEvent[] {
	const cfg = state.powerupConfig;
	const pu = state.powerups;
	const events: MatchEvent[] = [];

	// Effects
	for (const e of pu.effects) e.elapsed += dt;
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

	// Collection: did the ball's path this tick pass through a bubble?
	const toucher = state.lastTouch;
	const collector = toucher === undefined ? undefined : state.players.get(toucher);
	if (from && collector && !collector.held) {
		const reach = cfg.bubbleRadius + state.tuning.ballRadius;
		const hit = pu.bubbles.find((b) => distanceToSegment(b, from, state.ball) <= reach);
		if (hit) {
			pu.bubbles = pu.bubbles.filter((b) => b !== hit);
			collector.held = {
				kind: hit.kind,
				heldFor: 0,
				useAfter: collector.ai ? between(state, cfg.botUseDelay) : undefined
			};
			events.push({ type: 'powerupCollected', player: collector.id, kind: hit.kind, x: hit.x, y: hit.y });
		}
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
	player.held = undefined;
	const effect: ActiveEffect = { id: state.powerups.nextId++, kind, owner: id, elapsed: 0, duration: POWERUPS[kind].duration };
	if (kind === 'paint') effect.paint = { ink: PAINT.ink };

	let reversed = false;
	if (kind === 'spinArena') {
		// One spin at a time: using it while the arena is already spinning reverses it (and restarts the timer).
		const current = state.powerups.effects.find((e) => e.kind === 'spinArena');
		reversed = !!current;
		effect.dir = current ? (current.dir === 1 ? -1 : 1) : nextRandom(state) < 0.5 ? 1 : -1;
		state.powerups.effects = state.powerups.effects.filter((e) => e.kind !== 'spinArena');
	}

	state.powerups.effects.push(effect);
	applyEffects(state);
	return [{ type: 'powerupUsed', player: id, kind, ...(reversed ? { reversed } : {}) }];
}

/**
 * Turn the arena for this tick if Spin Arena is in play: ease the spin speed toward its target,
 * then rotate the arena and everything sitting in it (bubbles, obstacles) about the center.
 * Returns the angular velocity used, for the physics.
 */
export function stepSpin(state: MatchState, dt: number): number {
	const spin = state.powerups.spin;
	const effect = state.powerups.effects.find((e) => e.kind === 'spinArena');
	// Full speed while active, easing off over the last moment so it coasts to a stop on time.
	const target = effect ? (effect.dir ?? 1) * SPIN_RATE * Math.min(1, (effect.duration - effect.elapsed) / 1) : 0;
	const maxChange = SPIN_ACCEL * dt;
	spin.velocity += Math.max(-maxChange, Math.min(maxChange, target - spin.velocity));
	if (Math.abs(spin.velocity) < 1e-9) spin.velocity = 0;

	const delta = spin.velocity * dt;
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
	} else if (!effect) {
		spin.angle = 0; // at rest again
	}
	return spin.velocity;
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
