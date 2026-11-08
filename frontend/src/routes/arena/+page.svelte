<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		addPlayer,
		BALL_RADIUS,
		BALL_SPEED,
		ballSpeedAt,
		BUMPER_RADIUS,
		createMatch,
		eliminate,
		goalCount,
		goalIndex,
		hasBumper,
		MIN_PLAYERS,
		PADDLE_RADIUS,
		paddlesFor,
		setInput,
		sideLooks,
		sideMidAngle,
		SPEEDUP_AFTER,
		tick,
		vertices,
		worldSides,
		type LaneInput,
		type MatchState,
		type Paddle,
		type PlayerId,
		type Point,
		type Side,
		type SideKind
	} from '@superpong/engine';

	const MAX_PLAYERS = 12;
	const START_PLAYERS = 10;
	const GOAL_FLASH_MS = 500;
	/** The player you control; everyone else is a computer player. */
	const ME = 0;
	const WALL_COLOR = '#9aa0ad';
	const BUMPER_COLOR = '#d8dce4';

	// ─── State ────────────────────────────────────────────────────────────────

	let match = newMatch();
	let nextId = START_PLAYERS;
	/** Goal that was just scored on, for the white flash. */
	let flash: { playerId: PlayerId; until: number } | undefined;
	/** Screen rotation that puts your goal on the left. */
	let viewRotation = 0;
	const keys = new Set<string>();

	// Reactive copies for the HTML around the canvas (updated only when they change).
	let players = START_PLAYERS;
	let busy = false;
	let clockText = '';
	let speedingUp = false;

	let container: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let size = 600;
	let rafId = 0;
	let lastFrame = 0;
	let resizeObserver: ResizeObserver | undefined;

	function newMatch(): MatchState {
		return createMatch({
			players: Array.from({ length: START_PLAYERS }, (_, id) => ({ id, ai: id !== ME })),
			seed: Math.floor(Math.random() * 2 ** 32)
		});
	}

	/** Golden-angle hue steps keep neighbouring players' colors far apart. */
	function colorOf(id: PlayerId): string {
		return `hsl(${(Number(id) * 137.508) % 360} 75% 58%)`;
	}

	// ─── Controls ─────────────────────────────────────────────────────────────

	function onAdd() {
		if (players < MAX_PLAYERS && addPlayer(match, nextId, { ai: true }).length) nextId++;
	}

	/** Knock out a random computer player (click your own goal if you want to eliminate yourself). */
	function onRemoveRandom() {
		const others = [...match.players.keys()].filter((id) => id !== ME);
		if (others.length) eliminate(match, others[Math.floor(Math.random() * others.length)]);
	}

	function reset() {
		match = newMatch();
		nextId = START_PLAYERS;
		flash = undefined;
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

	/**
	 * Arrow keys are screen directions; the match wants a direction along your goal. Undo the view
	 * rotation to find which way along the goal is "up" on screen.
	 */
	function myLaneInput(): LaneInput {
		const up = keys.has('ArrowUp');
		const down = keys.has('ArrowDown');
		const screen = up === down ? 0 : up ? -1 : 1; // -1 = up
		const mine = goalIndex(match.arena.sides, ME);
		if (screen === 0 || mine < 0) return 0;
		const side = worldSides(match.shape)[mine];
		const upX = -Math.sin(viewRotation);
		const upY = -Math.cos(viewRotation);
		const upAlongGoal = Math.sign(side.tangent.x * upX + side.tangent.y * upY) || 1;
		return (-screen * upAlongGoal) as LaneInput;
	}

	// ─── Frame loop ───────────────────────────────────────────────────────────

	function frame(now: number) {
		rafId = requestAnimationFrame(frame);
		// Clamp so a background tab doesn't fling the ball through a wall when it comes back.
		const dt = lastFrame ? Math.min(now - lastFrame, 50) / 1000 : 0;
		lastFrame = now;

		setInput(match, ME, myLaneInput());
		for (const event of tick(match, dt)) {
			if (event.type === 'goal') flash = { playerId: event.against, until: now + GOAL_FLASH_MS };
		}
		syncHud();
		render(now);
	}

	/** Copy the bits of match state the HTML shows into Svelte variables, only when they change. */
	function syncHud() {
		const count = goalCount(match.arena);
		if (count !== players) players = count;
		if (busy !== !!match.morph) busy = !!match.morph;

		const left = Math.ceil(SPEEDUP_AFTER - match.rallyTime);
		const text =
			left > 0
				? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
				: `Ball speed ×${(ballSpeedAt(match.rallyTime) / BALL_SPEED).toFixed(2)}`;
		if (text !== clockText) clockText = text;
		if (speedingUp !== left <= 0) speedingUp = left <= 0;
	}

	// ─── Rendering ────────────────────────────────────────────────────────────

	function sameLook(a: SideKind<PlayerId>, b: SideKind<PlayerId>) {
		return a.type === b.type && (a.type !== 'goal' || (b.type === 'goal' && a.player === b.player));
	}

	/** World (unit circle, origin-centered) → screen pixels, rotated so your goal is on the left. */
	function toScreen(p: Point): Point {
		const R = size * 0.4;
		const c = Math.cos(viewRotation);
		const s = Math.sin(viewRotation);
		return { x: size / 2 + (p.x * c - p.y * s) * R, y: size / 2 + (p.x * s + p.y * c) * R };
	}

	function updateViewRotation(from: SideKind<PlayerId>[], to: SideKind<PlayerId>[]) {
		let mine = goalIndex(to, ME);
		if (mine < 0) mine = goalIndex(from, ME);
		// If you've been eliminated the view just stays where it was.
		if (mine >= 0) viewRotation = Math.PI - sideMidAngle(match.shape, mine);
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
		kind: SideKind<PlayerId>,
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

		const id = kind.player;
		const color = colorOf(id);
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
		const goals = match.players.get(id)?.conceded ?? 0;
		ctx.fillStyle = color;
		ctx.font = `bold ${Math.max(11, 14 * (px / 240))}px Arial, sans-serif`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText(`P${Number(id) + 1}${id === ME ? ' (you)' : ''}${goals ? ` · ${goals}` : ''}`, at.x, at.y);
	}

	function render(now: number) {
		const ctx = canvas?.getContext('2d');
		if (!ctx) return;

		const dpr = window.devicePixelRatio || 1;
		if (canvas.width !== Math.round(size * dpr)) {
			canvas.width = canvas.height = Math.round(size * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, size, size);

		const px = size * 0.4; // pixels per world unit
		const { from, to, t } = sideLooks(match);
		updateViewRotation(from, to);

		const sides = worldSides(match.shape);
		const verts = vertices(match.shape, { x: 0, y: 0 }, 1);

		// Arena floor
		ctx.beginPath();
		verts.map(toScreen).forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
		ctx.closePath();
		ctx.fillStyle = '#1b1e24';
		ctx.fill();

		// Sides: mid-morph, each side cross-fades from how it looked to how it will look.
		const fromPaddles = paddlesFor(match, from, sides);
		const toPaddles = paddlesFor(match, to, sides);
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
		const b = toScreen(match.ball);
		ctx.globalAlpha = match.ballLive ? 1 : 0.35;
		ctx.fillStyle = '#ffffff';
		ctx.beginPath();
		ctx.arc(b.x, b.y, BALL_RADIUS * px, 0, Math.PI * 2);
		ctx.fill();
		ctx.globalAlpha = 1;
	}

	/** Click a goal to eliminate that player. */
	function onClick(e: MouseEvent) {
		const rect = canvas.getBoundingClientRect();
		const p = { x: ((e.clientX - rect.left) / rect.width) * size, y: ((e.clientY - rect.top) / rect.height) * size };
		let best = -1;
		let bestDist = Infinity;
		worldSides(match.shape).forEach((s, i) => {
			const d = distanceToSegment(p, toScreen(s.a), toScreen(s.b));
			if (d < bestDist) {
				bestDist = d;
				best = i;
			}
		});
		const kind = match.arena.sides[best];
		if (kind?.type === 'goal' && bestDist < 40 * (size / 600)) eliminate(match, kind.player);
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
		syncHud();
		resizeObserver = new ResizeObserver(([entry]) => {
			fitCanvas(entry.contentRect.width);
		});
		resizeObserver.observe(container);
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
		<button class="add" on:click={onAdd} disabled={busy || players >= MAX_PLAYERS}>+ Add side</button>
		<button class="remove" on:click={onRemoveRandom} disabled={busy || players <= MIN_PLAYERS}>− Remove side</button>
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
