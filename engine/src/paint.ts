/**
 * Paint: draw walls on the arena.
 *
 * Using it gives the player a few seconds and a bar of ink. Each stroke they drag across the
 * powerup area (zone.ts) becomes thin walls the ball bounces off; ink runs down with the length
 * painted. Paint outside the area doesn't appear: the pen lifts and a new stroke starts when it
 * comes back in. Paint fades away `PAINT.lifetime` seconds after it's laid down.
 *
 * Bots pick a style each time (`BotPaintStyle`): a shield in front of their goal, a half-circle
 * block in the ball's path, a smiley face in the middle, or a scribble. They draw it progressively, stroke
 * by stroke, so you can watch it appear.
 */
import { allBalls, type MatchEvent, type MatchState, type PlayerId } from './match';
import { alongOf, depthOf } from './paddle';
import type { CapsuleCollider } from './physics';
import type { Point } from './geometry';
import { worldSides } from './physics';
import { nextRandom } from './rng';
import { inPowerupArea } from './zone';

export const PAINT = Object.freeze({
	/** Total length of line a player can paint per use (world units; the arena is 2 across). */
	ink: 1.5,
	/** Half the thickness of a painted line. */
	penRadius: 0.012,
	/** Shorter moves than this are skipped, to keep the number of segments down. */
	minSegment: 0.03,
	/** Seconds a painted segment lasts. */
	lifetime: 12,
	/** Seconds over which it fades out at the end (it still blocks until it's gone). */
	fade: 1,
	/** How fast bots move their pen (world units per second). */
	botPenSpeed: 1.2,
	/**
	 * A bot that picked Block waits for the ball's path to cross the open middle; with this many
	 * seconds of painting time left it gives up and paints something else instead.
	 */
	botBlockPatience: 3
});

export interface PaintSegment {
	id: number;
	owner: PlayerId;
	a: Point;
	b: Point;
	/** Match time (`MatchState.time`) when it disappears. */
	expires: number;
}

/** A painter's progress, kept on their active Paint effect. */
export interface PaintProgress {
	/** Ink left (world units of line). */
	ink: number;
	/** Where the pen is, if it's down. */
	pen?: Point;
	/** Bots: which style to paint (picked at random if not set). */
	style?: BotPaintStyle;
	/** Bots: what they're drawing (see `BotPaintPlan`). */
	plan?: BotPaintPlan;
}

export type BotPaintStyle = 'shield' | 'block' | 'smiley' | 'scribble';
export const BOT_PAINT_STYLES: readonly BotPaintStyle[] = ['shield', 'block', 'smiley', 'scribble'];

/**
 * A bot's drawing: strokes of points in the arena's own frame (world coordinates with the arena's
 * rotation taken out), so a drawing keeps its shape if the arena spins mid-stroke.
 */
export interface BotPaintPlan {
	style: BotPaintStyle;
	strokes: Point[][];
	/** Which stroke the pen is on, and how far along it. */
	stroke: number;
	drawn: number;
}

function activePaint(state: MatchState, id: PlayerId) {
	return state.powerups.effects.find((e) => e.kind === 'paint' && e.owner === id && e.paint);
}

/** Whether a dot of paint centered at `p` is allowed. */
export function canPaintAt(state: MatchState, p: Point): boolean {
	return inPowerupArea(worldSides(state.shape), state.arena.sides, state.tuning, state.powerupConfig, p, PAINT.penRadius);
}

/**
 * Move `id`'s pen to `p` (or lift it with `null`). While the pen is down, the line from the last
 * point to this one is painted, as far as their ink allows. Does nothing unless they're painting.
 */
export function paint(state: MatchState, id: PlayerId, p: Point | null): MatchEvent[] {
	const effect = activePaint(state, id);
	const progress = effect?.paint;
	if (!progress || progress.ink <= 0) return [];
	if (!p || !canPaintAt(state, p)) {
		progress.pen = undefined;
		return [];
	}
	if (!progress.pen) {
		progress.pen = { x: p.x, y: p.y };
		return [];
	}

	const from = progress.pen;
	let to = { x: p.x, y: p.y };
	let length = Math.hypot(to.x - from.x, to.y - from.y);
	if (length < PAINT.minSegment) return [];
	if (length > progress.ink) {
		// Out of ink partway: paint as far as it goes.
		const k = progress.ink / length;
		to = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
		length = progress.ink;
	}
	// Never paint across a ball (it would end up inside the wall).
	const clearance = state.tuning.ballRadius + PAINT.penRadius;
	if (allBalls(state).some((b) => segmentDistance(b, from, to) < clearance)) {
		progress.pen = undefined;
		return [];
	}

	const segment: PaintSegment = {
		id: state.powerups.nextId++,
		owner: id,
		a: from,
		b: to,
		expires: state.time + PAINT.lifetime
	};
	state.powerups.paint.push(segment);
	progress.ink = Math.max(0, progress.ink - length);
	progress.pen = to;
	return [{ type: 'painted', player: id, id: segment.id }];
}

/** Painted walls as colliders for the ball. */
export function paintColliders(state: MatchState): CapsuleCollider[] {
	return state.powerups.paint.map((s) => ({
		shape: 'capsule',
		tag: { type: 'obstacle', id: `paint:${s.id}` },
		a: s.a,
		b: s.b,
		radius: PAINT.penRadius
	}));
}

/** Expire old paint and let bots draw. */
export function stepPaint(state: MatchState, dt: number): MatchEvent[] {
	state.powerups.paint = state.powerups.paint.filter((s) => s.expires > state.time);
	const events: MatchEvent[] = [];
	for (const effect of state.powerups.effects) {
		if (effect.kind !== 'paint' || !effect.paint) continue;
		const player = state.players.get(effect.owner);
		const timeLeft = effect.duration - effect.elapsed;
		if (player?.ai) events.push(...botPaint(state, effect.owner, effect.paint, dt, timeLeft));
	}
	return events;
}

/** The arena's rotation, so drawings can be planned in its own frame. */
function arenaTurn(state: MatchState) {
	const a = state.shape.offset;
	return { c: Math.cos(a), s: Math.sin(a) };
}

function toLocal(state: MatchState, p: Point): Point {
	const { c, s } = arenaTurn(state);
	return { x: p.x * c + p.y * s, y: -p.x * s + p.y * c };
}

function toWorld(state: MatchState, p: Point): Point {
	const { c, s } = arenaTurn(state);
	return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/** Bot painting: plan a drawing, then move the pen along it a little each tick. */
function botPaint(state: MatchState, id: PlayerId, progress: PaintProgress, dt: number, timeLeft: number): MatchEvent[] {
	if (progress.ink <= 0) return [];
	if (!progress.plan) {
		progress.style ??= BOT_PAINT_STYLES[Math.floor(nextRandom(state) * BOT_PAINT_STYLES.length)];
		// A block needs the ball to be heading through the open middle; wait for that (for a while).
		const waitForBlock = progress.style === 'block' && timeLeft > PAINT.botBlockPatience;
		progress.plan = planDrawing(state, id, progress.style, progress.ink, waitForBlock);
		if (!progress.plan) return [];
	}
	const plan = progress.plan;
	const stroke = plan.strokes[plan.stroke];
	if (!stroke) return [];

	plan.drawn += PAINT.botPenSpeed * dt;
	const length = polylineLength(stroke);
	if (plan.drawn >= length) {
		// Finish this stroke, lift the pen, move on to the next one.
		const events = paint(state, id, toWorld(state, stroke[stroke.length - 1]));
		paint(state, id, null);
		plan.stroke++;
		plan.drawn = 0;
		const next = plan.strokes[plan.stroke];
		if (next) paint(state, id, toWorld(state, next[0])); // pen down at the next start
		return events;
	}
	return paint(state, id, toWorld(state, pointAlong(stroke, plan.drawn)));
}

/**
 * Plan a drawing in `style`, falling back to something that fits if it can't (or returning
 * undefined to try again next tick, with `wait`).
 */
function planDrawing(state: MatchState, id: PlayerId, style: BotPaintStyle, ink: number, wait = false): BotPaintPlan | undefined {
	const plans: Record<BotPaintStyle, () => Point[][] | undefined> = {
		shield: () => planShield(state, id, ink),
		block: () => planBlock(state, ink),
		smiley: () => planSmiley(state, ink),
		scribble: () => planScribble(state, ink)
	};
	// If the chosen style doesn't fit right now, fall back (and record what's actually drawn).
	let used = style;
	let strokes = plans[style]();
	if (!strokes && wait) return undefined;
	for (const fallback of ['shield', 'scribble'] as const) {
		if (strokes) break;
		used = fallback;
		strokes = plans[fallback]();
	}
	return { style: used, strokes: (strokes ?? []).map((st) => st.map((p) => toLocal(state, p))), stroke: 0, drawn: 0 };
}

/** Shield: a straight wall parallel to our goal, just inside the area, across where the ball is heading. */
function planShield(state: MatchState, id: PlayerId, ink: number): Point[][] | undefined {
	const mine = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === id);
	if (mine < 0) return undefined;
	const side = worldSides(state.shape)[mine];
	const at = (along: number, depth: number) => ({
		x: side.mid.x + side.tangent.x * along + side.normal.x * depth,
		y: side.mid.y + side.tangent.y * along + side.normal.y * depth
	});
	let depth = 0;
	while (depth < 1.5 && !canPaintAt(state, at(0, depth))) depth += 0.01;
	depth += 0.02;
	let center = alongOf(side, state.ball);
	const vn = state.ball.vx * side.normal.x + state.ball.vy * side.normal.y;
	if (vn < 0) {
		const t = (depthOf(side, state.ball) - depth) / -vn;
		if (t > 0) center = alongOf(side, { x: state.ball.x + state.ball.vx * t, y: state.ball.y + state.ball.vy * t });
	}
	let from = center - ink / 2;
	let to = center + ink / 2;
	while (from < to && !canPaintAt(state, at(from, depth))) from += 0.01;
	while (to > from && !canPaintAt(state, at(to, depth))) to -= 0.01;
	return to - from > 0.1 ? [[at(from, depth), at(to, depth)]] : undefined;
}

/**
 * Block: a half circle across the ball's path, bulging away from the ball, so it cups the ball and
 * sends it back. Drawn end to end; the middle (where the ball hits) must be done before the ball
 * gets there. Returns undefined if none fits in time (e.g. the ball is about to leave the paint area).
 */
function planBlock(state: MatchState, ink: number): Point[][] | undefined {
	const ball = state.ball;
	const speed = Math.hypot(ball.vx, ball.vy);
	if (speed < 1e-6) return undefined;
	const ahead = Math.atan2(ball.vy, ball.vx); // the way the ball is going: the cup's middle is this side
	// Biggest half circle that fits; smaller ones fit in tighter spots and finish sooner.
	for (const size of [0.16, 0.12, 0.09]) {
		const radius = Math.min(size, ink / Math.PI - 0.01);
		if (radius < 0.05) continue;
		const middleDrawn = (Math.PI * radius) / 2 / PAINT.botPenSpeed;
		// `t`: when the ball reaches the cup's middle, one radius beyond the circle's center.
		for (let t = middleDrawn + 0.1; t <= 3; t += 0.05) {
			const middle = { x: ball.x + ball.vx * t, y: ball.y + ball.vy * t };
			const center = { x: middle.x - Math.cos(ahead) * radius, y: middle.y - Math.sin(ahead) * radius };
			if (Math.hypot(center.x - ball.x, center.y - ball.y) < radius + 0.05) continue; // ball already inside
			const half = arc(center, radius, ahead - Math.PI / 2, ahead + Math.PI / 2, 16);
			if (half.every((p) => canPaintAt(state, p))) return [half];
		}
	}
	return undefined;
}

/** Smiley: two eyes and a big smile in the middle of the arena, nudged off-center at random. */
function planSmiley(state: MatchState, ink: number): Point[][] | undefined {
	const offset = { x: (nextRandom(state) - 0.5) * 0.3, y: (nextRandom(state) - 0.5) * 0.3 };
	const turn = nextRandom(state) * Math.PI * 2; // a different tilt every time
	const cos = Math.cos(turn);
	const sin = Math.sin(turn);
	for (let scale = 1; scale >= 0.4; scale -= 0.1) {
		for (const nudge of [1, 0.5, 0]) {
			const c = { x: offset.x * nudge, y: offset.y * nudge };
			const r = 0.3 * scale;
			// Drawn upright (eyes above, smile below; y points down), then turned about its middle.
			const rotate = (p: Point) => ({
				x: c.x + (p.x - c.x) * cos - (p.y - c.y) * sin,
				y: c.y + (p.x - c.x) * sin + (p.y - c.y) * cos
			});
			const eye = (dx: number) => [
				{ x: c.x + dx * r, y: c.y - 0.55 * r },
				{ x: c.x + dx * r, y: c.y - 0.2 * r }
			];
			const smile = arc(c, 0.6 * r, Math.PI * 0.15, Math.PI * 0.85, 14);
			const strokes = [eye(-0.35), eye(0.35), smile].map((st) => st.map(rotate));
			const total = strokes.reduce((sum, st) => sum + polylineLength(st), 0);
			if (total <= ink && strokes.every((st) => st.every((p) => canPaintAt(state, p)))) return strokes;
		}
	}
	return undefined;
}

/** Scribble: a wandering squiggle that bounces around inside the area until the ink runs out. */
function planScribble(state: MatchState, ink: number): Point[][] | undefined {
	let start: Point | undefined;
	for (let i = 0; i < 40 && !start; i++) {
		const p = { x: (nextRandom(state) - 0.5) * 1.2, y: (nextRandom(state) - 0.5) * 1.2 };
		if (canPaintAt(state, p)) start = p;
	}
	if (!start) return undefined;
	const points = [start];
	let heading = nextRandom(state) * Math.PI * 2;
	let length = 0;
	const step = 0.05;
	while (length + step <= ink && points.length < 400) {
		heading += (nextRandom(state) - 0.5) * 2; // up to about 57 degrees either way per step
		const last = points[points.length - 1];
		let next = { x: last.x + Math.cos(heading) * step, y: last.y + Math.sin(heading) * step };
		if (!canPaintAt(state, next)) {
			// Hit the edge of the area: turn back toward the middle.
			heading = Math.atan2(-last.y, -last.x) + (nextRandom(state) - 0.5);
			next = { x: last.x + Math.cos(heading) * step, y: last.y + Math.sin(heading) * step };
			if (!canPaintAt(state, next)) break;
		}
		points.push(next);
		length += step;
	}
	return points.length > 2 ? [points] : undefined;
}

function arc(c: Point, r: number, from: number, to: number, n: number): Point[] {
	return Array.from({ length: n + 1 }, (_, i) => {
		const a = from + ((to - from) * i) / n;
		return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
	});
}

function polylineLength(points: Point[]): number {
	let sum = 0;
	for (let i = 1; i < points.length; i++) sum += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
	return sum;
}

/** The point `d` along a polyline. */
function pointAlong(points: Point[], d: number): Point {
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1];
		const b = points[i];
		const len = Math.hypot(b.x - a.x, b.y - a.y);
		if (d <= len) return { x: a.x + ((b.x - a.x) * d) / (len || 1), y: a.y + ((b.y - a.y) * d) / (len || 1) };
		d -= len;
	}
	return points[points.length - 1];
}

/** Remove all paint (e.g. when the arena changes shape). */
export function clearPaint(state: MatchState): void {
	state.powerups.paint = [];
	for (const e of state.powerups.effects) if (e.paint) e.paint.pen = undefined;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy;
	const k = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
	return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}
