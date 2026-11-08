<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		addSideTransition,
		easeInOutCubic,
		regularShape,
		removeSideTransition,
		settle,
		shapeAt,
		sides,
		vertices,
		type Shape,
		type Transition
	} from '$lib/arena/geometry';

	const MIN_SIDES = 3;
	const MAX_SIDES = 12;
	const ANIMATION_MS = 900;
	/** Paddle length as a fraction of its side. */
	const PADDLE_FRACTION = 0.28;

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

	let shape: Shape = regularShape(4);
	let players: Player[] = Array.from({ length: 4 }, newPlayer);

	/** Active animation, if any. `kind` decides what happens to `players` when it finishes. */
	let anim: { tr: Transition; start: number; kind: 'add' | 'remove' } | undefined;

	let container: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let size = 600;
	let rafId = 0;
	let resizeObserver: ResizeObserver | undefined;

	$: count = players.length;
	$: busy = anim !== undefined;

	function removeSide(index: number) {
		if (busy || players.length <= MIN_SIDES) return;
		anim = { tr: removeSideTransition(shape, index), start: performance.now(), kind: 'remove' };
	}

	function removeRandomSide() {
		removeSide(Math.floor(Math.random() * players.length));
	}

	function addSide() {
		if (busy || players.length >= MAX_SIDES) return;
		const index = Math.floor(Math.random() * (players.length + 1));
		const { start, transition } = addSideTransition(shape, index);
		players = [...players.slice(0, index), newPlayer(), ...players.slice(index)];
		shape = start;
		anim = { tr: transition, start: performance.now(), kind: 'add' };
	}

	function reset() {
		anim = undefined;
		shape = regularShape(4);
		nextId = 0;
		players = Array.from({ length: 4 }, newPlayer);
	}

	/** Advance any running animation. Returns progress (0..1) for drawing effects. */
	function step(now: number): number {
		if (!anim) return 1;
		const raw = Math.min(1, (now - anim.start) / ANIMATION_MS);
		const t = easeInOutCubic(raw);
		shape = shapeAt(anim.tr, t);
		if (raw >= 1) {
			if (anim.kind === 'remove') {
				const gone = anim.tr.anchor;
				players = players.filter((_, i) => i !== gone);
				shape = settle(shape);
			}
			anim = undefined;
		}
		return t;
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
		const sideList = sides(shape, center, radius);

		// Arena floor
		ctx.beginPath();
		verts.forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
		ctx.closePath();
		ctx.fillStyle = '#1b1e24';
		ctx.fill();

		sideList.forEach((side, i) => {
			const player = players[i];
			if (!player) return;
			const animating = anim && anim.tr.anchor === i;
			// The side being removed fades out; a new side fades in.
			const alpha = animating ? (anim!.kind === 'remove' ? 1 - t : t) : 1;
			ctx.globalAlpha = alpha;

			// Goal line
			ctx.strokeStyle = player.color;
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
			ctx.fillStyle = player.color;
			ctx.font = `bold ${14 * scale}px Arial, sans-serif`;
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			ctx.fillText(`P${player.id + 1}`, side.mid.x - side.normal.x * 22 * scale, side.mid.y - side.normal.y * 22 * scale);
		});
		ctx.globalAlpha = 1;

		// Corner posts
		ctx.fillStyle = '#9aa0ad';
		for (const v of verts) {
			ctx.beginPath();
			ctx.arc(v.x, v.y, 5 * scale, 0, Math.PI * 2);
			ctx.fill();
		}
	}

	/** Click a goal to eliminate that player. */
	function onClick(e: MouseEvent) {
		const rect = canvas.getBoundingClientRect();
		const p = { x: ((e.clientX - rect.left) / rect.width) * size, y: ((e.clientY - rect.top) / rect.height) * size };
		const center = { x: size / 2, y: size / 2 };
		let best = -1;
		let bestDist = Infinity;
		sides(shape, center, size * 0.4).forEach((s, i) => {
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
		<span class="count">{count} sides</span>
	</div>

	<div class="controls">
		<button class="add" on:click={addSide} disabled={busy || count >= MAX_SIDES}>+ Add side</button>
		<button class="remove" on:click={removeRandomSide} disabled={busy || count <= MIN_SIDES}>− Remove side</button>
		<button class="reset" on:click={reset}>Reset</button>
	</div>

	<div class="arena" bind:this={container}>
		<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
		<canvas bind:this={canvas} style="width: {size}px; height: {size}px" on:click={onClick} />
	</div>

	<p class="hint">Click a goal to eliminate that player. {MIN_SIDES}–{MAX_SIDES} sides.</p>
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
