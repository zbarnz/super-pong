<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { connect, forget, type PongRoom, type PongState, type PlayerState } from '$lib/game/client';

	export let data: { code: string };

	/** Render this far behind the newest server snapshot so there are always two to interpolate between. */
	const INTERP_DELAY_MS = 70;
	/** A jump this large between snapshots is a reset (goal / serve), not motion — snap instead of sliding. */
	const TELEPORT_DISTANCE = 150;

	interface Snapshot {
		t: number;
		ballX: number;
		ballY: number;
		left: number;
		right: number;
	}

	let canvas: HTMLCanvasElement;
	let room: PongRoom | undefined;
	let status = 'Connecting…';
	let error = '';

	// Reactive copies of the bits of state the HTML overlay shows.
	let phase: PongState['phase'] = 'waiting';
	let countdown = 0;
	let winner = '';
	let me: PlayerState | undefined;
	let left: PlayerState | undefined;
	let right: PlayerState | undefined;

	let snapshots: Snapshot[] = [];
	let dir: -1 | 0 | 1 = 0;
	let predictedY: number | undefined;
	let lastFrame = 0;
	let rafId = 0;
	const keys = new Set<string>();

	function readPlayers(state: PongState) {
		left = right = undefined;
		for (const p of state.players.values()) {
			if (p.side === 'left') left = p;
			else right = p;
		}
		me = room ? state.players.get(room.sessionId) : undefined;
	}

	function onState(state: PongState) {
		phase = state.phase;
		countdown = state.countdown;
		winner = state.winner;
		readPlayers(state);
		snapshots.push({
			t: performance.now(),
			ballX: state.ball.x,
			ballY: state.ball.y,
			left: left?.y ?? state.height / 2,
			right: right?.y ?? state.height / 2
		});
		if (snapshots.length > 30) snapshots = snapshots.slice(-30);
	}

	const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

	function interpolated(now: number): Snapshot | undefined {
		const renderAt = now - INTERP_DELAY_MS;
		for (let i = snapshots.length - 1; i > 0; i--) {
			const a = snapshots[i - 1];
			const b = snapshots[i];
			if (a.t <= renderAt && renderAt <= b.t) {
				const k = (renderAt - a.t) / (b.t - a.t || 1);
				const jumped = Math.hypot(b.ballX - a.ballX, b.ballY - a.ballY) > TELEPORT_DISTANCE;
				return {
					t: renderAt,
					ballX: jumped ? b.ballX : lerp(a.ballX, b.ballX, k),
					ballY: jumped ? b.ballY : lerp(a.ballY, b.ballY, k),
					left: lerp(a.left, b.left, k),
					right: lerp(a.right, b.right, k)
				};
			}
		}
		return snapshots[snapshots.length - 1];
	}

	/**
	 * Client-side prediction for our own paddle: move it immediately on input using the same
	 * speed/clamp as the server, and drift back to the server's value whenever we're idle.
	 */
	function predictOwnPaddle(state: PongState, dt: number) {
		if (!me) return;
		if (predictedY === undefined) predictedY = me.y;
		const canMove = state.phase === 'playing' || state.phase === 'countdown';
		const half = state.paddleHeight / 2;
		if (canMove && dir !== 0) {
			predictedY = Math.max(half, Math.min(state.height - half, predictedY + dir * state.paddleSpeed * dt));
		} else {
			predictedY = lerp(predictedY, me.y, Math.min(1, dt * 12));
		}
	}

	function draw(now: number) {
		rafId = requestAnimationFrame(draw);
		const dt = lastFrame ? (now - lastFrame) / 1000 : 0;
		lastFrame = now;

		const state = room?.state;
		const ctx = canvas?.getContext('2d');
		if (!state || !ctx || !state.width) return;

		if (canvas.width !== state.width) canvas.width = state.width;
		if (canvas.height !== state.height) canvas.height = state.height;

		predictOwnPaddle(state, dt);
		const snap = interpolated(now);
		if (!snap) return;

		const css = getComputedStyle(canvas);
		const leftColor = css.getPropertyValue('--primary-color') || '#4caf50';
		const rightColor = css.getPropertyValue('--secondary-color') || '#f44336';
		const ballColor = css.getPropertyValue('--tertiary-color') || '#c349fc';

		ctx.fillStyle = '#1b1e24';
		ctx.fillRect(0, 0, state.width, state.height);

		// Center line
		ctx.strokeStyle = '#3a3f4b';
		ctx.lineWidth = 4;
		ctx.setLineDash([12, 14]);
		ctx.beginPath();
		ctx.moveTo(state.width / 2, 0);
		ctx.lineTo(state.width / 2, state.height);
		ctx.stroke();
		ctx.setLineDash([]);

		const { paddleWidth: pw, paddleHeight: ph, paddleMargin: pm } = state;
		const leftY = me?.side === 'left' && predictedY !== undefined ? predictedY : snap.left;
		const rightY = me?.side === 'right' && predictedY !== undefined ? predictedY : snap.right;

		if (left) {
			ctx.fillStyle = leftColor;
			ctx.fillRect(pm, leftY - ph / 2, pw, ph);
		}
		if (right) {
			ctx.fillStyle = rightColor;
			ctx.fillRect(state.width - pm - pw, rightY - ph / 2, pw, ph);
		}

		ctx.fillStyle = ballColor;
		ctx.beginPath();
		ctx.arc(snap.ballX, snap.ballY, state.ballRadius, 0, Math.PI * 2);
		ctx.fill();
	}

	// ─── Input ────────────────────────────────────────────────────────────────

	function setDir(next: -1 | 0 | 1) {
		if (next === dir) return;
		dir = next;
		room?.send('input', dir);
	}

	function updateDirFromKeys() {
		const up = keys.has('w') || keys.has('arrowup');
		const down = keys.has('s') || keys.has('arrowdown');
		setDir(up === down ? 0 : up ? -1 : 1);
	}

	function onKeyDown(e: KeyboardEvent) {
		const k = e.key.toLowerCase();
		if (['w', 's', 'arrowup', 'arrowdown'].includes(k)) {
			e.preventDefault();
			keys.add(k);
			updateDirFromKeys();
		}
	}

	function onKeyUp(e: KeyboardEvent) {
		keys.delete(e.key.toLowerCase());
		updateDirFromKeys();
	}

	function onBlur() {
		keys.clear();
		setDir(0);
	}

	/** Touch / mouse: hold on the top or bottom half of the court. */
	function onPointer(e: PointerEvent) {
		if (e.type === 'pointerup' || e.type === 'pointercancel' || e.type === 'pointerleave' || !e.buttons) {
			setDir(0);
			return;
		}
		const rect = canvas.getBoundingClientRect();
		setDir(e.clientY - rect.top < rect.height / 2 ? -1 : 1);
	}

	// ─── Lifecycle ────────────────────────────────────────────────────────────

	onMount(async () => {
		try {
			room = await connect(data.code);
		} catch (err) {
			error = `Couldn't join lobby ${data.code}: ${(err as Error).message}`;
			return;
		}
		status = '';
		room.onStateChange(onState);
		if (room.state?.players) onState(room.state);
		room.onDrop(() => (status = 'Connection lost — reconnecting…'));
		room.onReconnect(() => (status = ''));
		room.onLeave((code) => {
			if (code > 1000) error = 'Disconnected from the game server.';
		});
		rafId = requestAnimationFrame(draw);
	});

	onDestroy(() => {
		cancelAnimationFrame(rafId);
		room?.leave();
	});

	async function leave() {
		forget(data.code);
		await room?.leave();
		room = undefined;
		goto('/');
	}

	function copyCode() {
		navigator.clipboard?.writeText(data.code);
	}

	$: opponent = me ? (me.side === 'left' ? right : left) : undefined;
	$: banner =
		phase === 'waiting'
			? 'Waiting for an opponent…'
			: phase === 'countdown'
				? String(countdown)
				: phase === 'paused'
					? 'Opponent disconnected — waiting for them to come back…'
					: phase === 'finished'
						? winner === me?.side
							? 'You win!'
							: `${(winner === 'left' ? left : right)?.name ?? 'Opponent'} wins`
						: '';
</script>

<svelte:window on:keydown={onKeyDown} on:keyup={onKeyUp} on:blur={onBlur} />

<main>
	<div class="topbar">
		<button class="leave" on:click={leave}>← Leave</button>
		<button class="code" on:click={copyCode} title="Copy lobby code">Lobby <strong>{data.code}</strong></button>
	</div>

	{#if error}
		<p class="error">{error}</p>
		<button class="leave" on:click={leave}>Back to home</button>
	{:else}
		<div class="scoreboard">
			<span class="name left">{left?.name ?? '—'}{left && !left.connected ? ' (away)' : ''}</span>
			<span class="score">{left?.score ?? 0} : {right?.score ?? 0}</span>
			<span class="name right">{right?.name ?? '—'}{right && !right.connected ? ' (away)' : ''}</span>
		</div>

		<div class="court">
			<canvas
				bind:this={canvas}
				on:pointerdown={onPointer}
				on:pointermove={onPointer}
				on:pointerup={onPointer}
				on:pointercancel={onPointer}
				on:pointerleave={onPointer}
			/>
			{#if status || banner}
				<div class="overlay">
					<p class:big={phase === 'countdown'}>{status || banner}</p>
					{#if phase === 'waiting' && !status}
						<p class="hint">Share code <strong>{data.code}</strong> with a friend</p>
					{/if}
					{#if phase === 'finished'}
						<button class="rematch" disabled={me?.wantsRematch} on:click={() => room?.send('rematch')}>
							{me?.wantsRematch ? (opponent?.wantsRematch ? 'Starting…' : 'Waiting for opponent…') : 'Rematch'}
						</button>
					{/if}
				</div>
			{/if}
		</div>

		<p class="controls">
			{#if me}You are <strong class={me.side}>{me.side}</strong> · {/if}Move with <kbd>W</kbd>/<kbd>S</kbd> or
			<kbd>↑</kbd>/<kbd>↓</kbd> · first to {room?.state?.winningScore ?? 7}
		</p>
	{/if}
</main>

<style>
	main {
		font-family: 'Arial', sans-serif;
		color: var(--text-color);
		padding: 16px;
		max-width: 900px;
		margin: 0 auto;
	}

	.topbar {
		display: flex;
		justify-content: space-between;
		margin-bottom: 12px;
	}

	button {
		padding: 8px 14px;
		border: none;
		border-radius: 4px;
		cursor: pointer;
		color: var(--text-color);
		background: #3a3f4b;
	}

	button:hover:enabled {
		background: var(--button-hover-color);
	}

	.code strong {
		letter-spacing: 0.15em;
		color: var(--tertiary-color);
	}

	.scoreboard {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		gap: 12px;
		margin-bottom: 8px;
	}

	.score {
		font-size: 2rem;
		font-weight: bold;
		font-variant-numeric: tabular-nums;
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.name.left,
	strong.left {
		color: var(--primary-color);
		text-align: left;
	}

	.name.right,
	strong.right {
		color: var(--secondary-color);
		text-align: right;
	}

	.court {
		position: relative;
	}

	canvas {
		display: block;
		width: 100%;
		aspect-ratio: 8 / 5;
		border-radius: 6px;
		touch-action: none;
	}

	.overlay {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		background: rgba(0, 0, 0, 0.35);
		border-radius: 6px;
		text-align: center;
		pointer-events: none;
	}

	.overlay button {
		pointer-events: auto;
		background: var(--tertiary-color);
		font-size: 1rem;
	}

	.overlay p {
		font-size: 1.4rem;
		margin: 8px;
	}

	.overlay p.big {
		font-size: 5rem;
		font-weight: bold;
	}

	.overlay .hint {
		font-size: 1rem;
		opacity: 0.8;
	}

	.controls {
		opacity: 0.7;
		text-align: center;
	}

	kbd {
		border: 1px solid #666;
		border-radius: 3px;
		padding: 1px 5px;
		font-size: 0.85em;
	}

	.error {
		color: var(--secondary-color);
	}
</style>
