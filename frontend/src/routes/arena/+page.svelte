<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		addPlayer,
		ballSpeedAt,
		createMatch,
		eliminate,
		goalCount,
		goalIndex,
		matchView,
		MIN_PLAYERS,
		setInput,
		tick,
		type MatchState,
		type PlayerId
	} from '@superpong/engine';
	import { Camera, drawArena, playerColor, prepareCanvas } from '$lib/arena/renderer';

	const MAX_PLAYERS = 12;
	const START_PLAYERS = 10;
	const GOAL_FLASH_MS = 500;
	/** The player you control; everyone else is a computer player. */
	const ME = 0;

	// ─── State ────────────────────────────────────────────────────────────────

	let match = newMatch();
	let nextId = START_PLAYERS;
	/** Goal that was just scored on, for the white flash. */
	let flash: { playerId: PlayerId; until: number } | undefined;
	const keys = new Set<string>();

	// Reactive copies for the HTML around the canvas (updated only when they change).
	let players = START_PLAYERS;
	let busy = false;
	let clockText = '';
	let speedingUp = false;

	let container: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let size = 600;
	const camera = new Camera(size);
	let rafId = 0;
	let lastFrame = 0;
	let resizeObserver: ResizeObserver | undefined;

	function newMatch(): MatchState {
		return createMatch({
			players: Array.from({ length: START_PLAYERS }, (_, id) => ({ id, ai: id !== ME })),
			seed: Math.floor(Math.random() * 2 ** 32)
		});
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

	/** Click a goal to eliminate that player. */
	function onClick(e: MouseEvent) {
		const rect = canvas.getBoundingClientRect();
		const p = { x: ((e.clientX - rect.left) / rect.width) * size, y: ((e.clientY - rect.top) / rect.height) * size };
		const kind = match.arena.sides[camera.sideAt(matchView(match), p)];
		if (kind?.type === 'goal') eliminate(match, kind.player);
	}

	// ─── Frame loop ───────────────────────────────────────────────────────────

	function frame(now: number) {
		rafId = requestAnimationFrame(frame);
		// Clamp so a background tab doesn't fling the ball through a wall when it comes back.
		const dt = lastFrame ? Math.min(now - lastFrame, 50) / 1000 : 0;
		lastFrame = now;

		const view = matchView(match);
		// Keep your goal on the left (if you've been eliminated, the camera stays where it was).
		let mine = goalIndex(view.to, ME);
		if (mine < 0) mine = goalIndex(view.from, ME);
		if (mine >= 0) camera.faceLeft(view.sides[mine]);

		const up = keys.has('ArrowUp');
		const down = keys.has('ArrowDown');
		const screen = up === down ? 0 : up ? -1 : 1;
		setInput(match, ME, mine >= 0 ? camera.laneInput(view.sides[mine], screen) : 0);

		for (const event of tick(match, dt)) {
			if (event.type === 'goal') flash = { playerId: event.against, until: now + GOAL_FLASH_MS };
		}
		syncHud();

		camera.size = size;
		const ctx = prepareCanvas(canvas, size);
		if (!ctx) return;
		drawArena({
			ctx,
			camera,
			view: matchView(match),
			ball: match.ball,
			ballLive: match.ballLive,
			color: (id) => playerColor(Number(id)),
			label: (id) => {
				const goals = match.players.get(id)?.conceded ?? 0;
				return `P${Number(id) + 1}${id === ME ? ' (you)' : ''}${goals ? ` · ${goals}` : ''}`;
			},
			flashing: (id) => !!flash && flash.playerId === id && now < flash.until
		});
	}

	/** Copy the bits of match state the HTML shows into Svelte variables, only when they change. */
	function syncHud() {
		const count = goalCount(match.arena);
		if (count !== players) players = count;
		if (busy !== !!match.morph) busy = !!match.morph;

		const { tuning } = match;
		const left = Math.ceil(tuning.speedupAfter - match.rallyTime);
		const text =
			left > 0
				? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
				: `Ball speed ×${(ballSpeedAt(match.rallyTime, tuning) / tuning.ballSpeed).toFixed(2)}`;
		if (text !== clockText) clockText = text;
		if (speedingUp !== left <= 0) speedingUp = left <= 0;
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
