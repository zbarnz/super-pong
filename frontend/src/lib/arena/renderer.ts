/**
 * Canvas drawing for the arena.
 * Everything geometric comes from the engine's `ArenaView`; this only decides how it looks.
 */
import type { ArenaView, LaneInput, Point, Side, SideKind } from '@superpong/engine';

const FLOOR_COLOR = '#1b1e24';
const WALL_COLOR = '#9aa0ad';
const BUMPER_COLOR = '#d8dce4';
/** World units → pixels: the arena's circumradius fills 40% of the canvas. */
const RADIUS_FRACTION = 0.4;
/** Line widths below are designed for a 240px circumradius and scale from there. */
const DESIGN_RADIUS_PX = 240;

/** Golden-angle hue steps keep neighbouring players' colors far apart. */
export function playerColor(index: number): string {
	return `hsl(${(index * 137.508) % 360} 75% 58%)`;
}

/** Maps world coordinates (unit circle at the origin) to canvas pixels, rotated by `rotation`. */
export class Camera {
	constructor(
		public size: number,
		public rotation = 0
	) {}

	/** Pixels per world unit. */
	get scale(): number {
		return this.size * RADIUS_FRACTION;
	}

	toScreen(p: Point): Point {
		const c = Math.cos(this.rotation);
		const s = Math.sin(this.rotation);
		return {
			x: this.size / 2 + (p.x * c - p.y * s) * this.scale,
			y: this.size / 2 + (p.x * s + p.y * c) * this.scale
		};
	}

	/** Canvas pixels → world coordinates (the inverse of `toScreen`). */
	toWorld(p: Point): Point {
		const c = Math.cos(this.rotation);
		const s = Math.sin(this.rotation);
		const x = (p.x - this.size / 2) / this.scale;
		const y = (p.y - this.size / 2) / this.scale;
		return { x: x * c + y * s, y: -x * s + y * c };
	}

	/** Rotate so `side` sits on the left of the screen (its midpoint angle maps to π). */
	faceLeft(side: Side) {
		this.rotation = Math.PI - Math.atan2(side.mid.y, side.mid.x);
	}

	/**
	 * Turn a screen direction (-1 = up, 1 = down) into a direction along `side`, given the current
	 * rotation. Your goal sits on the left, so up/down on screen slides your paddle along it.
	 */
	laneInput(side: Side, screen: -1 | 0 | 1): LaneInput {
		if (screen === 0) return 0;
		const upX = -Math.sin(this.rotation);
		const upY = -Math.cos(this.rotation);
		const upAlongGoal = Math.sign(side.tangent.x * upX + side.tangent.y * upY) || 1;
		return (-screen * upAlongGoal) as LaneInput;
	}
}

/** A powerup bubble to draw. `grow` (0..1) animates it popping into existence. */
export interface DrawBubble {
	x: number;
	y: number;
	radius: number;
	glyph: string;
	grow: number;
	/** Rare powerups get a gold bubble that sparkles. */
	rare?: boolean;
}

/** An expanding ring where a bubble was just collected. `progress` runs 0..1. */
export interface DrawPop {
	x: number;
	y: number;
	radius: number;
	color: string;
	progress: number;
}

/** A painted wall. `alpha` fades it out at the end of its life. */
export interface DrawPaint {
	a: Point;
	b: Point;
	color: string;
	alpha: number;
}

export interface DrawOptions<P> {
	ctx: CanvasRenderingContext2D;
	camera: Camera;
	view: ArenaView<P>;
	ball: Point;
	/** Dims the ball while it waits to be served. */
	ballLive: boolean;
	color: (id: P) => string;
	label: (id: P) => string;
	/** Goal currently flashing white (just scored on). */
	flashing?: (id: P) => boolean;
	bubbles?: DrawBubble[];
	pops?: DrawPop[];
	/** Extra balls in play (Extra Ball powerup). */
	extraBalls?: Point[];
	/** Gravity wells: drawn as swirling vortexes in their owner's color. */
	wells?: { x: number; y: number; strength: number; color: string }[];
	/** Milliseconds, for animations like sparkles. */
	time?: number;
	/** Painted walls (Paint powerup). */
	paint?: DrawPaint[];
	/** Thickness of painted walls, in world units (their radius). */
	paintRadius?: number;
	/** Where you're allowed to paint right now: highlighted while you're painting. */
	paintArea?: Point[];
	/** Your stroke in progress, drawn before the server confirms it. */
	paintPreview?: { points: Point[]; color: string };
}

/** Clear the canvas and draw the arena, paddles, bumpers and ball. */
export function drawArena<P>(opts: DrawOptions<P>) {
	const { ctx, camera, view, ball, ballLive } = opts;
	const px = camera.scale;
	const k = px / DESIGN_RADIUS_PX;

	ctx.clearRect(0, 0, camera.size, camera.size);

	// Floor
	ctx.beginPath();
	view.vertices.map((v) => camera.toScreen(v)).forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
	ctx.closePath();
	ctx.fillStyle = FLOOR_COLOR;
	ctx.fill();

	// Where you can paint (while you're painting)
	if (opts.paintArea && opts.paintArea.length >= 3) {
		ctx.beginPath();
		opts.paintArea.map((v) => camera.toScreen(v)).forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
		ctx.closePath();
		ctx.fillStyle = 'rgba(195, 73, 252, 0.08)';
		ctx.fill();
		ctx.setLineDash([6 * k, 6 * k]);
		ctx.lineWidth = 1.5 * k;
		ctx.strokeStyle = 'rgba(195, 73, 252, 0.6)';
		ctx.stroke();
		ctx.setLineDash([]);
	}

	// Sides: mid-morph, each side cross-fades from how it looked to how it will look.
	view.sides.forEach((side, i) => {
		const from = view.from[i];
		const to = view.to[i];
		if (sameLook(from, to)) {
			drawSide(opts, side, to, view.paddlesTo[i], 1, k);
		} else {
			drawSide(opts, side, from, view.paddlesFrom[i], 1 - view.t, k);
			drawSide(opts, side, to, view.paddlesTo[i], view.t, k);
		}
	});
	ctx.globalAlpha = 1;

	// Bumpers (radius already cross-faded by the view, so they grow and shrink smoothly)
	view.vertices.forEach((v, i) => {
		const r = view.bumpers[i] * px;
		if (r <= 0.5) return;
		const s = camera.toScreen(v);
		ctx.beginPath();
		ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
		ctx.fillStyle = BUMPER_COLOR;
		ctx.fill();
		ctx.lineWidth = 2 * k;
		ctx.strokeStyle = WALL_COLOR;
		ctx.stroke();
	});

	// Gravity wells: rings drifting inward and spiral arms turning, fading with the well
	const t = (opts.time ?? 0) / 1000;
	for (const well of opts.wells ?? []) {
		if (well.strength <= 0.01) continue;
		const c = camera.toScreen(well);
		const R = 0.16 * px;
		ctx.strokeStyle = well.color;
		ctx.lineWidth = 1.5 * k;
		for (let i = 0; i < 3; i++) {
			const phase = (t * 0.6 + i / 3) % 1; // 0 → 1 as a ring shrinks into the middle
			ctx.globalAlpha = well.strength * phase * 0.6;
			ctx.beginPath();
			ctx.arc(c.x, c.y, R * (1 - phase) + 2 * k, 0, Math.PI * 2);
			ctx.stroke();
		}
		ctx.globalAlpha = well.strength * 0.8;
		ctx.lineWidth = 2 * k;
		for (let arm = 0; arm < 3; arm++) {
			ctx.beginPath();
			for (let s = 0; s <= 16; s++) {
				const f = s / 16;
				const a = -t * 2.5 + (arm * Math.PI * 2) / 3 + f * 2.2;
				const r = R * 0.75 * (1 - f) + 2 * k;
				const x = c.x + Math.cos(a) * r;
				const y = c.y + Math.sin(a) * r;
				if (s) ctx.lineTo(x, y);
				else ctx.moveTo(x, y);
			}
			ctx.stroke();
		}
		ctx.globalAlpha = well.strength;
		ctx.fillStyle = '#0b0c10';
		ctx.beginPath();
		ctx.arc(c.x, c.y, 4 * k, 0, Math.PI * 2);
		ctx.fill();
		ctx.stroke();
		ctx.globalAlpha = 1;
	}

	// Painted walls, then your stroke in progress
	const paintWidth = Math.max(2, (opts.paintRadius ?? 0.012) * 2 * px);
	ctx.lineCap = 'round';
	ctx.lineWidth = paintWidth;
	for (const seg of opts.paint ?? []) {
		ctx.globalAlpha = seg.alpha;
		ctx.strokeStyle = seg.color;
		line(ctx, camera, seg.a, seg.b);
	}
	ctx.globalAlpha = 1;
	const preview = opts.paintPreview;
	if (preview && preview.points.length > 1) {
		ctx.globalAlpha = 0.5;
		ctx.strokeStyle = preview.color;
		ctx.lineJoin = 'round';
		ctx.beginPath();
		preview.points.map((p) => camera.toScreen(p)).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
		ctx.stroke();
		ctx.globalAlpha = 1;
	}

	// Powerup bubbles: translucent, with the powerup's symbol (kept upright whatever the rotation)
	for (const bubble of opts.bubbles ?? []) {
		const c = camera.toScreen(bubble);
		const r = bubble.radius * px * easeOutBack(bubble.grow);
		if (r <= 0.5) continue;
		ctx.beginPath();
		ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
		ctx.fillStyle = bubble.rare ? 'rgba(255, 196, 0, 0.3)' : 'rgba(195, 73, 252, 0.25)';
		ctx.fill();
		ctx.lineWidth = (bubble.rare ? 2.5 : 2) * k;
		ctx.strokeStyle = bubble.rare ? 'rgba(255, 210, 60, 1)' : 'rgba(195, 73, 252, 0.9)';
		ctx.stroke();
		if (bubble.rare) drawSparkles(ctx, c, r, opts.time ?? 0);
		ctx.fillStyle = '#ffffff';
		ctx.font = `bold ${Math.round(r * 1.1)}px Arial, sans-serif`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText(bubble.glyph, c.x, c.y + r * 0.05);
	}
	for (const pop of opts.pops ?? []) {
		const c = camera.toScreen(pop);
		ctx.globalAlpha = 1 - pop.progress;
		ctx.beginPath();
		ctx.arc(c.x, c.y, pop.radius * px * (1 + pop.progress * 1.5), 0, Math.PI * 2);
		ctx.lineWidth = 3 * k;
		ctx.strokeStyle = pop.color;
		ctx.stroke();
		ctx.globalAlpha = 1;
	}

	// Extra balls
	ctx.fillStyle = '#ffffff';
	for (const extra of opts.extraBalls ?? []) {
		const e = camera.toScreen(extra);
		ctx.beginPath();
		ctx.arc(e.x, e.y, view.tuning.ballRadius * px, 0, Math.PI * 2);
		ctx.fill();
	}

	// Ball
	const b = camera.toScreen(ball);
	ctx.globalAlpha = ballLive ? 1 : 0.35;
	ctx.fillStyle = '#ffffff';
	ctx.beginPath();
	ctx.arc(b.x, b.y, view.tuning.ballRadius * px, 0, Math.PI * 2);
	ctx.fill();
	ctx.globalAlpha = 1;
}

function drawSide<P>(
	opts: DrawOptions<P>,
	side: Side,
	kind: SideKind<P>,
	paddle: { a: Point; b: Point } | undefined,
	alpha: number,
	k: number
) {
	const { ctx, camera, view } = opts;
	if (kind.type === 'none' || alpha <= 0) return;
	ctx.globalAlpha = alpha;
	ctx.lineCap = 'butt';

	if (kind.type === 'wall') {
		ctx.strokeStyle = WALL_COLOR;
		ctx.lineWidth = 6 * k;
		line(ctx, camera, side.a, side.b);
		return;
	}

	const id = kind.player;
	const color = opts.color(id);
	const flashing = opts.flashing?.(id) ?? false;

	// Goal line (flashes white when scored on)
	ctx.strokeStyle = flashing ? '#ffffff' : color;
	ctx.lineWidth = (flashing ? 10 : 4) * k;
	line(ctx, camera, side.a, side.b);

	// Paddle
	if (paddle) {
		ctx.strokeStyle = color;
		ctx.lineWidth = view.tuning.paddleRadius * 2 * camera.scale;
		ctx.lineCap = 'round';
		line(ctx, camera, paddle.a, paddle.b);
	}

	// Label just outside the goal
	const at = camera.toScreen({ x: side.mid.x - side.normal.x * 0.09, y: side.mid.y - side.normal.y * 0.09 });
	ctx.fillStyle = color;
	ctx.font = `bold ${Math.max(11, 14 * k)}px Arial, sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(opts.label(id), at.x, at.y);
}

/** A few twinkling four-point stars circling a rare bubble. */
function drawSparkles(ctx: CanvasRenderingContext2D, c: Point, r: number, time: number) {
	const t = time / 1000;
	for (let i = 0; i < 4; i++) {
		const angle = t * 0.8 + (i * Math.PI) / 2;
		const twinkle = (Math.sin(t * 5 + i * 1.7) + 1) / 2;
		if (twinkle < 0.15) continue;
		const at = { x: c.x + Math.cos(angle) * r * 1.25, y: c.y + Math.sin(angle) * r * 1.25 };
		const size = r * 0.35 * (0.5 + twinkle * 0.5);
		ctx.globalAlpha = twinkle;
		ctx.fillStyle = '#fff4b0';
		ctx.beginPath();
		ctx.moveTo(at.x, at.y - size);
		ctx.quadraticCurveTo(at.x, at.y, at.x + size, at.y);
		ctx.quadraticCurveTo(at.x, at.y, at.x, at.y + size);
		ctx.quadraticCurveTo(at.x, at.y, at.x - size, at.y);
		ctx.quadraticCurveTo(at.x, at.y, at.x, at.y - size);
		ctx.fill();
	}
	ctx.globalAlpha = 1;
}

/** Overshoots slightly before settling: a little "pop" when a bubble appears. */
function easeOutBack(t: number): number {
	const c = 1.70158;
	const x = Math.max(0, Math.min(1, t)) - 1;
	return 1 + (c + 1) * x * x * x + c * x * x;
}

function sameLook<P>(a: SideKind<P>, b: SideKind<P>) {
	return a.type === b.type && (a.type !== 'goal' || (b.type === 'goal' && a.player === b.player));
}

function line(ctx: CanvasRenderingContext2D, camera: Camera, a: Point, b: Point) {
	const sa = camera.toScreen(a);
	const sb = camera.toScreen(b);
	ctx.beginPath();
	ctx.moveTo(sa.x, sa.y);
	ctx.lineTo(sb.x, sb.y);
	ctx.stroke();
}

/** Size the canvas backing store for crisp lines on high-DPI screens. */
export function prepareCanvas(canvas: HTMLCanvasElement, size: number): CanvasRenderingContext2D | null {
	const ctx = canvas.getContext('2d');
	if (!ctx) return null;
	const dpr = window.devicePixelRatio || 1;
	if (canvas.width !== Math.round(size * dpr)) canvas.width = canvas.height = Math.round(size * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	return ctx;
}
