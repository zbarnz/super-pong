<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { easeInOutCubic, shapeAt, sides, vertices, type Shape, type Side } from '$lib/arena/geometry';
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

	const MAX_PLAYERS = 12;
	const START_PLAYERS = 4;
	const ANIMATION_MS = 900;
	/** Paddle length as a fraction of its goal. */
	const PADDLE_FRACTION = 0.28;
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

	let arena = freshArena();
	let anim: { change: ArenaChange<Player>; start: number } | undefined;
	/** Shape currently on screen (mid-animation or settled). */
	let shape: Shape = arena.shape;

	let container: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let size = 600;
	let rafId = 0;
	let resizeObserver: ResizeObserver | undefined;

	$: players = goalCount(arena);
	$: busy = anim !== undefined;

	function begin(change: ArenaChange<Player> | undefined) {
		if (!change) return;
		shape = change.start;
		anim = { change, start: performance.now() };
	}

	function removeSide(index: number) {
		if (!busy) begin(planRemove(arena, index));
	}

	function removeRandomPlayer() {
		const goals = arena.sides.flatMap((s, i) => (s.type === 'goal' ? [i] : []));
		removeSide(goals[Math.floor(Math.random() * goals.length)]);
	}

	function addPlayer() {
		if (!busy && players < MAX_PLAYERS) begin(planAdd(arena, newPlayer()));
	}

	function reset() {
		anim = undefined;
		arena = freshArena();
		shape = arena.shape;
	}

	/** Advance any running animation. Returns eased progress (0..1). */
	function step(now: number): number {
		if (!anim) return 1;
		const raw = Math.min(1, (now - anim.start) / ANIMATION_MS);
		const t = easeInOutCubic(raw);
		shape = shapeAt(anim.change.transition, t);
		if (raw >= 1) {
			arena = finish(anim.change);
			shape = arena.shape;
			anim = undefined;
		}
		return t;
	}

	function sameLook(a: SideKind<Player>, b: SideKind<Player>) {
		return a.type === b.type && (a.type !== 'goal' || (b.type === 'goal' && a.player === b.player));
	}

	function drawSide(ctx: CanvasRenderingContext2D, side: Side, kind: SideKind<Player>, alpha: number, scale: number) {
		if (kind.type === 'none' || alpha <= 0) return;
		ctx.globalAlpha = alpha;

		if (kind.type === 'wall') {
			ctx.strokeStyle = WALL_COLOR;
			ctx.lineWidth = 6 * scale;
			ctx.lineCap = 'butt';
			ctx.beginPath();
			ctx.moveTo(side.a.x, side.a.y);
			ctx.lineTo(side.b.x, side.b.y);
			ctx.stroke();
			return;
		}

		const { color, id } = kind.player;

		// Goal line
		ctx.strokeStyle = color;
		ctx.lineWidth = 4 * scale;
		ctx.lineCap = 'butt';
		ctx.beginPath();
		ctx.moveTo(side.a.x, side.a.y);
		ctx.lineTo(side.b.x, side.b.y);
		ctx.stroke();

		// Paddle, guarding the middle of the goal
		const inset = 18 * scale;
		const half = (side.length * PADDLE_FRACTION) / 2;
		const px = side.mid.x + side.normal.x * inset;
		const py = side.mid.y + side.normal.y * inset;
		ctx.lineWidth = 10 * scale;
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.moveTo(px - side.tangent.x * half, py - side.tangent.y * half);
		ctx.lineTo(px + side.tangent.x * half, py + side.tangent.y * half);
		ctx.stroke();

		// Player label just outside the goal
		ctx.fillStyle = color;
		ctx.font = `bold ${14 * scale}px Arial, sans-serif`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText(`P${id + 1}`, side.mid.x - side.normal.x * 22 * scale, side.mid.y - side.normal.y * 22 * scale);
	}

	function draw(now: number) {
		rafId = requestAnimationFrame(draw);
		const t = step(now);
		const ctx = canvas?.getContext('2d');
		if (!ctx) return;

		const dpr = window.devicePixelRatio || 1;
		if (canvas.width !== Math.round(size * dpr)) {
			canvas.width = canvas.height = Math.round(size * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, size, size);

		const center = { x: size / 2, y: size / 2 };
		const radius = size * 0.4;
		const scale = size / 600; // keep line widths proportional to the canvas
		const verts = vertices(shape, center, radius);

		// Arena floor
		ctx.beginPath();
		verts.forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
		ctx.closePath();
		ctx.fillStyle = '#1b1e24';
		ctx.fill();

		// Sides: mid-animation, each side cross-fades from how it looked to how it will look.
		const from = anim?.change.from ?? arena.sides;
		const to = anim?.change.to ?? arena.sides;
		sides(shape, center, radius).forEach((side, i) => {
			if (sameLook(from[i], to[i])) {
				drawSide(ctx, side, to[i], 1, scale);
			} else {
				drawSide(ctx, side, from[i], 1 - t, scale);
				drawSide(ctx, side, to[i], t, scale);
			}
		});
		ctx.globalAlpha = 1;

		// Bumpers between neighbouring goals. They grow or shrink when they appear or disappear.
		verts.forEach((v, i) => {
			const presence = (hasBumper(from, i) ? 1 - t : 0) + (hasBumper(to, i) ? t : 0);
			const r = BUMPER_RADIUS * radius * presence;
			if (r <= 0.5) return;
			ctx.beginPath();
			ctx.arc(v.x, v.y, r, 0, Math.PI * 2);
			ctx.fillStyle = BUMPER_COLOR;
			ctx.fill();
			ctx.lineWidth = 2 * scale;
			ctx.strokeStyle = WALL_COLOR;
			ctx.stroke();
		});
	}

	/** Click a goal to eliminate that player. */
	function onClick(e: MouseEvent) {
		const rect = canvas.getBoundingClientRect();
		const p = { x: ((e.clientX - rect.left) / rect.width) * size, y: ((e.clientY - rect.top) / rect.height) * size };
		let best = -1;
		let bestDist = Infinity;
		sides(shape, { x: size / 2, y: size / 2 }, size * 0.4).forEach((s, i) => {
			const d = distanceToSegment(p, s.a, s.b);
			if (d < bestDist) {
				bestDist = d;
				best = i;
			}
		});
		if (best >= 0 && bestDist < 40 * (size / 600)) removeSide(best);
	}

	function distanceToSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const len2 = dx * dx + dy * dy || 1;
		const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
		return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
	}

	onMount(() => {
		resizeObserver = new ResizeObserver(([entry]) => {
			size = Math.max(200, Math.floor(entry.contentRect.width));
		});
		resizeObserver.observe(container);
		rafId = requestAnimationFrame(draw);
	});

	onDestroy(() => {
		if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId);
		resizeObserver?.disconnect();
	});
</script>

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

	<div class="arena" bind:this={container}>
		<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
		<canvas bind:this={canvas} style="width: {size}px; height: {size}px" on:click={onClick} />
	</div>

	<p class="hint">
		Click a goal to eliminate that player. With 2 players left the arena becomes a classic pong court.
	</p>
</main>

<style>
	main {
		font-family: 'Arial', sans-serif;
		color: var(--text-color);
		max-width: 680px;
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
		margin: 16px 0;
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
	}

	canvas {
		display: block;
		cursor: pointer;
	}

	.hint {
		text-align: center;
		opacity: 0.6;
	}
</style>
