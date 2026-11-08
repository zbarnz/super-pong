import { Client, type Room } from '@colyseus/sdk';
import { env } from '$env/dynamic/public';

/** Shape of the server's PongState as seen by the client (decoded via schema reflection). */
export interface PlayerState {
	name: string;
	side: 'left' | 'right';
	y: number;
	score: number;
	connected: boolean;
	wantsRematch: boolean;
}

export interface PongState {
	width: number;
	height: number;
	paddleWidth: number;
	paddleHeight: number;
	paddleMargin: number;
	paddleSpeed: number;
	ballRadius: number;
	winningScore: number;
	phase: 'waiting' | 'countdown' | 'playing' | 'paused' | 'finished';
	countdown: number;
	winner: '' | 'left' | 'right';
	ball: { x: number; y: number };
	players: Map<string, PlayerState>;
}

export type PongRoom = Room<any, PongState>;

const NAME_KEY = 'superpong:name';
const tokenKey = (code: string) => `superpong:token:${code}`;

let client: Client | undefined;

function getClient(): Client {
	if (!client) {
		const url = env.PUBLIC_GAME_SERVER_URL || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:2567`;
		client = new Client(url);
	}
	return client;
}

/** A room joined from the home page, handed to the game page on navigation. */
let pendingRoom: PongRoom | undefined;

function remember(room: PongRoom) {
	const save = () => sessionStorage.setItem(tokenKey(room.roomId), room.reconnectionToken);
	save();
	room.onReconnect(save);
}

export function forget(code: string) {
	sessionStorage.removeItem(tokenKey(code));
}

export function getSavedName(): string {
	try {
		return localStorage.getItem(NAME_KEY) ?? '';
	} catch {
		return '';
	}
}

export function saveName(name: string) {
	try {
		localStorage.setItem(NAME_KEY, name);
	} catch {
		/* storage unavailable — name just won't persist */
	}
}

/** Create a private lobby that friends join by code. */
export async function createLobby(): Promise<string> {
	const room = await getClient().create<PongState>('pong', { name: getSavedName(), private: true });
	remember(room);
	pendingRoom = room;
	return room.roomId;
}

/** Join any open public game, or start one and wait for an opponent. */
export async function quickMatch(): Promise<string> {
	const room = await getClient().joinOrCreate<PongState>('pong', { name: getSavedName() });
	remember(room);
	pendingRoom = room;
	return room.roomId;
}

/**
 * Get a connection to the room with this code: reuse the one the home page just made,
 * resume our seat after a page refresh, or join fresh.
 */
export async function connect(code: string): Promise<PongRoom> {
	if (pendingRoom?.roomId === code) {
		const room = pendingRoom;
		pendingRoom = undefined;
		return room;
	}

	const token = sessionStorage.getItem(tokenKey(code));
	if (token) {
		try {
			const room = await getClient().reconnect<PongState>(token);
			remember(room);
			return room;
		} catch {
			forget(code); // seat expired; fall through to a normal join
		}
	}

	const room = await getClient().joinById<PongState>(code, { name: getSavedName() });
	remember(room);
	return room;
}
