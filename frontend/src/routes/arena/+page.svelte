<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { easeInOutCubic, shapeAt, sideMidAngle, vertices, type Point, type Shape, type Side } from '$lib/arena/geometry';
	import {
		BUMPER_RADIUS,
		MIN_PLAYERS,
		hasBumper,
		createArena,
		finish,
		goalCount,
		planAdd,
		planRemove,
		type Arena,
		type ArenaChange,
		type SideKind
	} from '$lib/arena/arena';
	import {
		BALL_RADIUS,
		BALL_SPEED,
		SPEEDUP_AFTER,
		ballSpeedAt,
		PADDLE_RADIUS,
		PADDLE_SPEED,
		aiOffset,
		goalEnds,
		paddleFor,
		paddleTravel,
		serve,
		stepBall,
		worldSides,
		type Ball,
		type Paddle
	} from '$lib/arena/physics';

	const MAX_PLAYERS = 12;
	const START_PLAYERS = 10;
	const ANIMATION_MS = 900;
	const SERVE_DELAY_MS = 800;
	const GOAL_FLASH_MS = 500;
	/** The player you control. */
	const ME = 0;
	const WALL_COLOR = '#9aa0ad';
	const BUMPER_COLOR = '#d8dce4';

	interface Player {
		id: number;
		color: string;
	}

	let nextId = 0;
	function newPlayer(): Player {
		const id = nextId++;
		// Golden-angle hue steps keep neighbouring players' colors far apart.
		return { id, color: `hsl(${(id * 137.508) % 360} 75% 58%)` };
	}

	function freshArena(): Arena<Player> {
		nextId = 0;
		return createArena(Array.from({ length: START_PLAYERS }, newPlayer));
	}

	// ─── State ────────────────────────────────────────────────────────────────

	let arena = freshArena();
	let anim: { change: ArenaChange<Player>; start: number } | undefined;
	/** Shape currently on screen (mid-animation or settled). */
	let shape: Shape = arena.shape;

	/** Paddle position along its goal, -1..1, by player id. Survives the arena changing shape. */
	const offsets = new Map<number, number>();
	/** Where on its paddle each computer player tries to hit the ball (-1..1); re-rolled every hit. */
	const aims = new Map<number, number>();
	/** Goals let in, by player id. */
	const conceded = new Map<number, number>();
	const ball: Ball = { x: 0, y: 0, vx: 0, vy: 0 };
	let ballLive = false;
	let serveAt = 0;
	let flash: { playerId: number; until: number } | undefined;
	/** Seconds the current rally has been in play. Drives the ball's speed; starts over after every score. */
	let rallyTime = 0;
	let clockText = '';
	let speedingUp = false;
	/** Screen rotation that puts your goal on the left. */
	let viewRotation = 0;
	const keys = new Set<string>();

	let container: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let size = 600;
	let rafId = 0;
	let lastFrame = 0;
	let resizeObserver: ResizeObserver | undefined;

	$: players = goalCount(arena);
	$: busy = anim !== undefined;

	// ─── Controls ─────────────────────────────────────────────────────────────

	function begin(change: ArenaChange<Player> | undefined) {
		if (!change) return;
		shape = change.start;
		anim = { change, start: performance.now() };
		ballLive = false;
		resetRallyClock();
	}

	function removeSide(index: number) {
		if (!busy) begin(planRemove(arena, index));
	}

	/** Knock out a random computer player (click your own goal if you want to eliminate yourself). */
	function removeRandomPlayer() {
		const goals = arena.sides.flatMap((s, i) => (s.type === 'goal' && s.player.id !== ME ? [i] : []));
		if (goals.length) removeSide(goals[Math.floor(Math.random() * goals.length)]);
	}

	function addPlayer() {
		if (!busy && players < MAX_PLAYERS) begin(planAdd(arena, newPlayer()));
	}

	function reset() {
		anim = undefined;
		arena = freshArena();
		shape = arena.shape;
		offsets.clear();
		aims.clear();
		conceded.clear();
		resetRallyClock();
		ballLive = false;
		serveAt = performance.now() + SERVE_DELAY_MS;
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
			e.preventDefault();
			keys.add(e.key);
		}
	}

	function onKeyUp(e: KeyboardEvent) {
		keys.delete(e.key);
	}

	// ─── Simulation ───────────────────────────────────────────────────────────

	/** Advance any running arena animation. Returns eased progress (0..1). */
	function stepAnimation(now: number): number {
		if (!anim) return 1;
		const raw = Math.min(1, (now - anim.start) / ANIMATION_MS);
		const t = easeInOutCubic(raw);
		shape = shapeAt(anim.change.transition, t);
		if (raw >= 1) {
			arena = finish(anim.change);
			shape = arena.shape;
			anim = undefined;
			serveAt = now + SERVE_DELAY_MS;
		}
		return t;
	}

	function myInput(): -1 | 0 | 1 {
		const up = keys.has('ArrowUp');
		const down = keys.has('ArrowDown');
		return up === down ? 0 : up ? -1 : 1;
	}

	/** Move every paddle: yours from the keyboard, the rest by the computer. */
	function movePaddles(sides: Side[], dt: number) {
		// Which way along the goal is "up" on screen? Undo the view rotation to find out.
		const upX = Math.sin(viewRotation) * -1;
		const upY = Math.cos(viewRotation) * -1;
		arena.sides.forEach((kind, i) => {
			if (kind.type !== 'goal') return;
			const side = sides[i];
			const id = kind.player.id;
			const offset = offsets.get(id) ?? 0;
			if (id === ME) {
				const travel = paddleTravel(side, goalEnds(arena.sides, i));
				const screenUpAlongGoal = Math.sign(side.tangent.x * upX + side.tangent.y * upY) || 1;
				const delta = travel > 0 ? (-myInput() * screenUpAlongGoal * PADDLE_SPEED * dt) / travel : 0;
				offsets.set(id, Math.max(-1, Math.min(1, offset + delta)));
			} else {
				offsets.set(id, aiOffset(side, goalEnds(arena.sides, i), offset, ball, dt, aims.get(id) ?? 0));
			}
		});
	}

	function paddlesFor(sides: Side[], kinds: SideKind<Player>[]): (Paddle | undefined)[] {
		return kinds.map((k, i) => (k.type === 'goal' ? paddleFor(sides[i], goalEnds(kinds, i), offsets.get(k.player.id) ?? 0) : undefined));
	}

	function rerollAims() {
		for (const kind of arena.sides) {
			if (kind.type === 'goal') aims.set(kind.player.id, (Math.random() * 2 - 1) * 0.8);
		}
	}

	/** A score (or the arena changing) starts a new rally at base speed with a fresh 1:00 countdown. */
	function resetRallyClock() {
		rallyTime = 0;
		updateClock();
	}

	/** Countdown to the speed-up, then the current speed multiplier. Only touches Svelte state when the text changes. */
	function updateClock() {
		const left = Math.ceil(SPEEDUP_AFTER - rallyTime);
		const next =
			left > 0
				? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
				: `Ball speed ×${(ballSpeedAt(rallyTime) / BALL_SPEED).toFixed(2)}`;
		if (next !== clockText) clockText = next;
		if (speedingUp !== left <= 0) speedingUp = left <= 0;
	}

	function update(now: number, dt: number) {
		if (anim) {
			// The ball waits in the middle while the arena changes shape.
			Object.assign(ball, { x: 0, y: 0, vx: 0, vy: 0 });
			return;
		}
		const sides = worldSides(shape);
		movePaddles(sides, dt);

		if (!ballLive) {
			if (now < serveAt) return;
			const goals = arena.sides.flatMap((s, i) => (s.type === 'goal' ? [i] : []));
			serve(ball, sides[goals[Math.floor(Math.random() * goals.length)]], ballSpeedAt(0));
			ballLive = true;
		}

		// The speed-up clock only runs while the ball is in play.
		rallyTime += dt;
		updateClock();
		const speed = ballSpeedAt(rallyTime);

		const result = stepBall(ball, dt, shape, arena.sides, paddlesFor(sides, arena.sides), speed);
		if (result.hit === 'paddle') rerollAims();
		if (result.goal !== undefined) {
			const kind = arena.sides[result.goal];
			if (kind.type === 'goal') {
				conceded.set(kind.player.id, (conceded.get(kind.player.id) ?? 0) + 1);
				flash = { playerId: kind.player.id, until: now + GOAL_FLASH_MS };
			}
			Object.assign(ball, { x: 0, y: 0, vx: 0, vy: 0 });
			ballLive = false;
			serveAt = now + SERVE_DELAY_MS;
			resetRallyClock();
		}
	}

	// ─── Rendering ────────────────────────────────────────────────────────────

	function sameLook(a: SideKind<Player>, b: SideKind<Player>) {
		return a.type === b.type && (a.type !== 'goal' || (b.type === 'goal' && a.player === b.player));
	}

	/** World (unit circle, origin-centered) → screen pixels, rotated so your goal is on the left. */
	function toScreen(p: Point): Point {
		const R = size * 0.4;
		const c = Math.cos(viewRotation);
		const s = Math.sin(viewRotation);
		return { x: size / 2 + (p.x * c - p.y * s) * R, y: size / 2 + (p.x * s + p.y * c) * R };
	}

	function updateViewRotation(kinds: SideKind<Player>[]) {
		const mine = kinds.findIndex((k) => k.type === 'goal' && k.player.id === ME);
		// If you've been eliminated the view just stays where it was.
		if (mine >= 0) viewRotation = Math.PI - sideMidAngle(shape, mine);
	}

	function line(ctx: CanvasRenderingContext2D, a: Point, b: Point) {
		const sa = toScreen(a);
		const sb = toScreen(b);
		ctx.beginPath();
		ctx.moveTo(sa.x, sa.y);
		ctx.lineTo(sb.x, sb.y);
		ctx.stroke();
	}

	function drawSide(
		ctx: CanvasRenderingContext2D,
		side: Side,
		kind: SideKind<Player>,
		paddle: Paddle | undefined,
		alpha: number,
		px: number,
		now: number
	) {
		if (kind.type === 'none' || alpha <= 0) return;
		ctx.globalAlpha = alpha;
		ctx.lineCap = 'butt';

		if (kind.type === 'wall') {
			ctx.strokeStyle = WALL_COLOR;
			ctx.lineWidth = 6 * (px / 240);
			line(ctx, side.a, side.b);
			return;
		}

		const { color, id } = kind.player;
		const flashing = flash && flash.playerId === id && now < flash.until;

		// Goal line (flashes white when scored on)
		ctx.strokeStyle = flashing ? '#ffffff' : color;
		ctx.lineWidth = (flashing ? 10 : 4) * (px / 240);
		line(ctx, side.a, side.b);

		// Paddle
		if (paddle) {
			ctx.strokeStyle = color;
			ctx.lineWidth = PADDLE_RADIUS * 2 * px;
			ctx.lineCap = 'round';
			line(ctx, paddle.a, paddle.b);
		}

		// Label just outside the goal: name and goals let in
		const at = toScreen({ x: side.mid.x - side.normal.x * 0.09, y: side.mid.y - side.normal.y * 0.09 });
		const goals = conceded.get(id) ?? 0;
		ctx.fillStyle = color;
		ctx.font = `bold ${Math.max(11, 14 * (px / 240))}px Arial, sans-serif`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText(`P${id + 1}${id === ME ? ' (you)' : ''}${goals ? ` · ${goals}` : ''}`, at.x, at.y);
	}

	function render(now: number, t: number) {
		const ctx = canvas?.getContext('2d');
		if (!ctx) return;

		const dpr = window.devicePixelRatio || 1;
		if (canvas.width !== Math.round(size * dpr)) {
			canvas.width = canvas.height = Math.round(size * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, size, size);

		const px = size * 0.4; // pixels per world unit
		const from = anim?.change.from ?? arena.sides;
		const to = anim?.change.to ?? arena.sides;
		updateViewRotation(anim ? (to.some((k) => k.type === 'goal' && k.player.id === ME) ? to : from) : to);

		const sides = worldSides(shape);
		const verts = vertices(shape, { x: 0, y: 0 }, 1);

		// Arena floor
		ctx.beginPath();
		verts.map(toScreen).forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
		ctx.closePath();
		ctx.fillStyle = '#1b1e24';
		ctx.fill();

		// Sides: mid-animation, each side cross-fades from how it looked to how it will look.
		const fromPaddles = paddlesFor(sides, from);
		const toPaddles = paddlesFor(sides, to);
		sides.forEach((side, i) => {
			if (sameLook(from[i], to[i])) {
				drawSide(ctx, side, to[i], toPaddles[i], 1, px, now);
			} else {
				drawSide(ctx, side, from[i], fromPaddles[i], 1 - t, px, now);
				drawSide(ctx, side, to[i], toPaddles[i], t, px, now);
			}
		});
		ctx.globalAlpha = 1;

		// Bumpers between neighbouring goals. They grow or shrink when they appear or disappear.
		verts.forEach((v, i) => {
			const presence = (hasBumper(from, i) ? 1 - t : 0) + (hasBumper(to, i) ? t : 0);
			const r = BUMPER_RADIUS * px * presence;
			if (r <= 0.5) return;
			const s = toScreen(v);
			ctx.beginPath();
			ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
			ctx.fillStyle = BUMPER_COLOR;
			ctx.fill();
			ctx.lineWidth = 2 * (px / 240);
			ctx.strokeStyle = WALL_COLOR;
			ctx.stroke();
		});

		// Ball (dimmed while waiting to be served)
		const b = toScreen(ball);
		ctx.globalAlpha = ballLive ? 1 : 0.35;
		ctx.fillStyle = '#ffffff';
		ctx.beginPath();
		ctx.arc(b.x, b.y, BALL_RADIUS * px, 0, Math.PI * 2);
		ctx.fill();
		ctx.globalAlpha = 1;
	}

	function frame(now: number) {
		rafId = requestAnimationFrame(frame);
		// Clamp so a background tab doesn't fling the ball through a wall when it comes back.
		const dt = lastFrame ? Math.min(now - lastFrame, 50) / 1000 : 0;
		lastFrame = now;
		const t = stepAnimation(now);
		update(now, dt);
		render(now, t);
	}

	/** Click a goal to eliminate that player. */
	function onClick(e: MouseEvent) {
		const rect = canvas.getBoundingClientRect();
		const p = { x: ((e.clientX - rect.left) / rect.width) * size, y: ((e.clientY - rect.top) / rect.height) * size };
		let best = -1;
		let bestDist = Infinity;
		worldSides(shape).forEach((s, i) => {
			const d = distanceToSegment(p, toScreen(s.a), toScreen(s.b));
			if (d < bestDist) {
				bestDist = d;
				best = i;
			}
		});
		if (best >= 0 && bestDist < 40 * (size / 600)) removeSide(best);
	}

	function distanceToSegment(p: Point, a: Point, b: Point) {
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const len2 = dx * dx + dy * dy || 1;
		const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
		return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
	}

	/** As big as the page allows, while still fitting on screen under the controls. */
	function fitCanvas(width = container?.clientWidth ?? 600) {
		const top = container?.getBoundingClientRect().top ?? 160;
		size = Math.max(240, Math.floor(Math.min(width, window.innerHeight - top - 16)));
	}

	onMount(() => {
		updateClock();
		resizeObserver = new ResizeObserver(([entry]) => {
			fitCanvas(entry.contentRect.width);
		});
		resizeObserver.observe(container);
		serveAt = performance.now() + SERVE_DELAY_MS;
		rafId = requestAnimationFrame(frame);
	});

	onDestroy(() => {
		if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId);
		resizeObserver?.disconnect();
	});
</script>

<svelte:window on:keydown={onKeyDown} on:keyup={onKeyUp} on:blur={() => keys.clear()} on:resize={() => fitCanvas()} />

<main>
	<div class="topbar">
		<a href="/" class="back">← Home</a>
		<h1>Test Arena</h1>
		<span class="count">{players} players</span>
	</div>

	<div class="controls">
		<button class="add" on:click={addPlayer} disabled={busy || players >= MAX_PLAYERS}>+ Add side</button>
		<button class="remove" on:click={removeRandomPlayer} disabled={busy || players <= MIN_PLAYERS}>− Remove side</button>
		<button class="reset" on:click={reset}>Reset</button>
	</div>

	<p class="hint">
		You're <strong>P1</strong> on the left: move with <kbd>↑</kbd> <kbd>↓</kbd>. The number by each name is goals let in.
		Click a goal to eliminate that player. With 2 players left the arena becomes a classic pong court.
	</p>

	<div class="clock" class:speeding={speedingUp} title="Each rally the ball keeps the same speed for a minute, then slowly speeds up. Resets after every score.">
		{#if !speedingUp}<span class="label">Speed-up in</span>{/if}
		{clockText}
	</div>

	<div class="arena" bind:this={container}>
		<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
		<canvas bind:this={canvas} style="width: {size}px; height: {size}px" on:click={onClick} />
	</div>

</main>

<style>
	main {
		font-family: 'Arial', sans-serif;
		color: var(--text-color);
		max-width: 1100px;
		margin: 0 auto;
		padding: 16px;
	}

	.topbar {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
	}

	h1 {
		margin: 0;
		color: var(--primary-color);
		text-shadow: 2px 2px var(--secondary-color);
	}

	.back {
		color: var(--text-color);
		text-decoration: none;
		opacity: 0.8;
	}

	.count {
		text-align: right;
		font-variant-numeric: tabular-nums;
		opacity: 0.8;
	}

	.controls {
		display: flex;
		justify-content: center;
		flex-wrap: wrap;
		gap: 10px;
		margin: 12px 0;
	}

	button {
		padding: 10px 16px;
		border: none;
		border-radius: 4px;
		color: var(--text-color);
		cursor: pointer;
		font-size: 1rem;
		transition: background-color 0.3s;
	}

	button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.add {
		background: var(--primary-color);
	}

	.remove {
		background: var(--secondary-color);
	}

	.reset {
		background: #3a3f4b;
	}

	button:hover:enabled {
		background: var(--button-hover-color);
	}

	.arena {
		width: 100%;
		display: flex;
		justify-content: center;
	}

	.clock {
		text-align: center;
		font-size: 1.6rem;
		font-weight: bold;
		font-variant-numeric: tabular-nums;
		margin-bottom: 8px;
	}

	.clock .label {
		font-size: 0.9rem;
		font-weight: normal;
		opacity: 0.7;
		margin-right: 6px;
	}

	.clock.speeding {
		color: var(--secondary-color);
	}

	canvas {
		display: block;
		cursor: pointer;
	}

	.hint {
		text-align: center;
		opacity: 0.6;
		line-height: 1.5;
		font-size: 0.9rem;
		margin: 0 0 8px;
	}

	kbd {
		border: 1px solid #666;
		border-radius: 3px;
		padding: 1px 5px;
		font-size: 0.85em;
	}
</style>
