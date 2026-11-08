<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { createLobby, quickMatch, getSavedName, saveName } from '$lib/game/client';

	let userName = '';
	let inputUserNameValue = '';
	let lobbyCode = '';
	let busy = false;
	let message = '';

	onMount(() => {
		userName = getSavedName();
	});

	const handleSubmit = async (event: Event) => {
		event.preventDefault();
		const name = inputUserNameValue.trim();
		if (!name) return;

		userName = name;
		saveName(name);
		inputUserNameValue = '';
		message = '';

		try {
			const res = await fetch('/api/users', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ userName: name })
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? res.statusText);
		} catch (err) {
			// Playing doesn't need the database, so keep the local name and just warn.
			message = `Couldn't save user to the database (${(err as Error).message}). You can still play.`;
		}
	};

	async function enter(action: () => Promise<string>) {
		busy = true;
		message = '';
		try {
			const code = await action();
			await goto(`/game/${code}`);
		} catch (err) {
			message = `Couldn't reach the game server: ${(err as Error).message}`;
		} finally {
			busy = false;
		}
	}

	const joinLobby = () => {
		const code = lobbyCode.trim().toUpperCase();
		if (code) goto(`/game/${code}`);
	};
</script>

<main>
	<header>
		<h1>SUPER PONG</h1>
		<h2>Username: {userName || '—'}</h2>
		<form on:submit={handleSubmit} class="user-input-section">
			<input type="text" bind:value={inputUserNameValue} placeholder="Enter your name" maxlength="20" />
			<button type="submit">Create User</button>
		</form>
	</header>

	{#if message}<p class="message">{message}</p>{/if}

	<section class="game-section">
		<div class="lobby-section">
			<h2>Quick Match</h2>
			<button class="quick-match" disabled={busy} on:click={() => enter(quickMatch)}>Find Game</button>
		</div>

		<div class="lobby-section">
			<h2>Create New Lobby</h2>
			<button class="create-lobby" disabled={busy} on:click={() => enter(createLobby)}>Create Lobby</button>
		</div>

		<form class="lobby-section" on:submit|preventDefault={joinLobby}>
			<h2>Join Lobby</h2>
			<input type="text" bind:value={lobbyCode} placeholder="Enter lobby code" maxlength="8" />
			<button type="submit" class="join-lobby" disabled={busy}>Join Lobby</button>
		</form>

		<div class="lobby-section">
			<h2>Arena Lab</h2>
			<button class="test-arena" on:click={() => goto('/arena')}>Test Arena</button>
		</div>
	</section>
</main>

<style>
	main {
		font-family: 'Arial', sans-serif;
		color: var(--text-color);
		background-color: var(--background-color);
		text-align: center;
		padding: 20px;
		display: flex;
		flex-direction: column;
		align-items: center;
		margin: 0;
	}

	header {
		width: 100%;
		padding: 10px;
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
	}

	.user-input-section {
		display: flex;
		align-items: center;
	}

	.user-input-section button {
		color: #fff;
		background-color: var(--tertiary-color);
	}

	.message {
		color: #ffcc66;
		max-width: 600px;
	}

	.game-section {
		margin-top: 50px;
		animation: fadeIn 2s;
	}

	@keyframes fadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	.lobby-section {
		margin: 20px;
	}

	input,
	button {
		margin: 5px;
		padding: 10px;
		border: none;
		border-radius: 4px;
		transition: background-color 0.3s;
	}

	input {
		background-color: #fff;
		color: #000;
		text-transform: uppercase;
	}

	.user-input-section input {
		text-transform: none;
	}

	button {
		color: var(--text-color);
		cursor: pointer;
	}

	button:disabled {
		opacity: 0.5;
		cursor: wait;
	}

	.quick-match {
		background-color: var(--tertiary-color);
	}

	.create-lobby {
		background-color: var(--primary-color);
	}

	.join-lobby {
		background-color: var(--secondary-color);
	}

	.test-arena {
		background-color: #3a3f4b;
	}

	.test-arena:hover:enabled,
	.quick-match:hover:enabled,
	.create-lobby:hover:enabled,
	.join-lobby:hover:enabled {
		background-color: var(--button-hover-color);
	}

	h1 {
		color: var(--primary-color);
		text-shadow: 2px 2px var(--secondary-color);
	}

	h2 {
		margin: 10px 0;
	}
</style>
