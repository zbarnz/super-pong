import { Client, type Room } from '@colyseus/sdk';
import { env } from '$env/dynamic/public';
import type { PowerupKind } from '@superpong/engine';

/**
 * The server's GameState as seen by the client (decoded by schema reflection, so collections are
 * Map-like and array-like rather than plain objects). Mirrors game-server/src/rooms/GameState.ts.
 */
export interface RoomPlayer {
	name: string;
	color: number;
	bot: boolean;
	connected: boolean;
	inMatch: boolean;
	lives: number;
	/** Powerup they're holding ('' = none). */
	powerup: string;
	offset: number;
	lengthScale: number;
	depth: number;
	angle: number;
	/** In Free Roam placement; `along` is its position along the goal. */
	free: boolean;
	along: number;
}

export interface ArenaRoomState {
	phase: 'lobby' | 'playing' | 'finished';
	host: string;
	winner: string;
	livesPerPlayer: number;
	maxPlayers: number;
	powerupKinds: ArrayLike<string> & Iterable<string>;
	players: Map<string, RoomPlayer>;
	shapeOffset: number;
	spans: ArrayLike<number> & Iterable<number>;
	from: ArrayLike<string> & Iterable<string>;
	to: ArrayLike<string> & Iterable<string>;
	morphT: number;
	ballX: number;
	ballY: number;
	ballLive: boolean;
	serveIn: number;
	rallyTime: number;
	cornerScale: Map<string, number>;
	tuning: string;
	bubbles: ArrayLike<RoomBubble> & Iterable<RoomBubble>;
	extraBalls: ArrayLike<{ id: number; x: number; y: number }> & Iterable<{ id: number; x: number; y: number }>;
	bubbleRadius: number;
	paint: ArrayLike<RoomPaint> & Iterable<RoomPaint>;
	wells: ArrayLike<{ id: number; owner: string; x: number; y: number; strength: number }> &
		Iterable<{ id: number; owner: string; x: number; y: number; strength: number }>;
	clock: number;
	spinAngle: number;
	effects: ArrayLike<RoomEffect> & Iterable<RoomEffect>;
}

export interface RoomBubble {
	id: number;
	kind: PowerupKind;
	x: number;
	y: number;
}

export interface RoomEffect {
	id: number;
	kind: PowerupKind;
	owner: string;
	remaining: number;
	/** Paint: fraction of ink left. */
	ink: number;
	/** Gravity Well: still choosing where to put it. */
	placing: boolean;
}

export interface RoomPaint {
	id: number;
	owner: string;
	ax: number;
	ay: number;
	bx: number;
	by: number;
	/** Match clock time when it disappears. */
	expires: number;
}

/** Events the server broadcasts as they happen (see ArenaRoom.handleEvents). */
export type RoomEvent =
	| { type: 'goal'; against: string; lastTouch?: string }
	| { type: 'knockedOut'; player: string }
	| { type: 'matchOver'; winner: string }
	| { type: 'powerupCollected'; player: string; kind: PowerupKind; x: number; y: number }
	| { type: 'powerupUsed'; player: string; kind: PowerupKind; reversed?: boolean }
	| { type: 'effectEnded'; kind: PowerupKind; owner: string };

export type ArenaRoom = Room<any, ArenaRoomState>;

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
let pendingRoom: ArenaRoom | undefined;

function remember(room: ArenaRoom) {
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
	const room = await getClient().create<ArenaRoomState>('arena', { name: getSavedName(), private: true });
	remember(room);
	pendingRoom = room;
	return room.roomId;
}

/** Join any open public game, or start one and wait for an opponent. */
export async function quickMatch(): Promise<string> {
	const room = await getClient().joinOrCreate<ArenaRoomState>('arena', { name: getSavedName() });
	remember(room);
	pendingRoom = room;
	return room.roomId;
}

/**
 * Get a connection to the room with this code: reuse the one the home page just made,
 * resume our seat after a page refresh, or join fresh.
 */
export async function connect(code: string): Promise<ArenaRoom> {
	if (pendingRoom?.roomId === code) {
		const room = pendingRoom;
		pendingRoom = undefined;
		return room;
	}

	const token = sessionStorage.getItem(tokenKey(code));
	if (token) {
		try {
			const room = await getClient().reconnect<ArenaRoomState>(token);
			remember(room);
			return room;
		} catch {
			forget(code); // seat expired; fall through to a normal join
		}
	}

	const room = await getClient().joinById<ArenaRoomState>(code, { name: getSavedName() });
	remember(room);
	return room;
}
