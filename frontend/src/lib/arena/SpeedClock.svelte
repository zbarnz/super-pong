<script lang="ts">
	import { ballSpeedAt, type Tuning } from '@superpong/engine';

	/** Seconds the current rally has been in play (resets after every score). */
	export let rallyTime: number;
	export let tuning: Tuning;

	$: left = Math.ceil(tuning.speedupAfter - rallyTime);
	$: speedingUp = left <= 0;
	$: text = speedingUp
		? `Ball speed ×${(ballSpeedAt(rallyTime, tuning) / tuning.ballSpeed).toFixed(2)}`
		: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
</script>

<div
	class="clock"
	class:speeding={speedingUp}
	title="Each rally the ball keeps the same speed for a minute, then slowly speeds up. Resets after every score."
>
	{#if !speedingUp}<span class="label">Speed-up in</span>{/if}
	{text}
</div>

<style>
	.clock {
		text-align: center;
		font-size: 1.6rem;
		font-weight: bold;
		font-variant-numeric: tabular-nums;
		margin-bottom: 8px;
	}

	.label {
		font-size: 0.9rem;
		font-weight: normal;
		opacity: 0.7;
		margin-right: 6px;
	}

	.speeding {
		color: var(--secondary-color);
	}
</style>
