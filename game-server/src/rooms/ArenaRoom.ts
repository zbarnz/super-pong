import { Room, type Client } from '@colyseus/core';
import type { ArraySchema } from '@colyseus/schema';
import {
	activeWells,
	createMatch,
	encodeSide,
	goalIndex,
	knockOut,
	livesLeft,
	matchSnapshot,
	paint,
	PAINT,
	placeWell,
	POWERUP_KINDS,
	setInput,
	tick,
	usePowerup,
	type LaneInput,
	type MatchEvent,
	type MatchState,
	type PowerupKind,
	type SideKind
} from '@superpong/engine';
import { Bubble, Effect, ExtraBall, GameState, PaintSeg, Player, Well } from './GameState.ts';

const MAX_PLAYERS = 12;
/** Goals a player can let in before being knocked out. The engine supports any number. */
const LIVES = 1;
const TICK_RATE = 60;
/** State updates per second. Faster updates let clients draw the ball closer to real time (less "through my paddle"). */
const PATCH_RATE = 60;
/** Seconds before the first serve of a match. */
const START_COUNTDOWN = 3;
/** A dropped player's seat is held this long; a bot plays for them meanwhile. */
const RECONNECT_SECONDS = 20;

interface CreateOptions {
	private?: boolean;
}
interface JoinOptions {
	name?: string;
}

/** Events worth telling clients about right away (the rest show up in the state). */
const BROADCAST = new Set<MatchEvent['type']>(['goal', 'knockedOut', 'matchOver', 'powerupCollected', 'powerupUsed', 'effectEnded']);

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O, which look like 1/0

function randomCode(length = 4): string {
	let code = '';
	for (let i = 0; i < length; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
	return code;
}

/**
 * One lobby and the matches played in it. Players gather in the lobby, the host starts a match,
 * and the engine runs it here; clients only send paddle input.
 */
export class ArenaRoom extends Room<{ state: GameState }> {
	maxClients = MAX_PLAYERS;
	state = new GameState();

	private match?: MatchState;
	private nextBot = 1;

	async onCreate(options: CreateOptions = {}) {
		// Short, human-friendly lobby code doubles as the room id, so joinById(code) works.
		this.roomId = randomCode();
		this.state.phase = 'lobby';
		this.state.livesPerPlayer = LIVES;
		this.state.maxPlayers = MAX_PLAYERS;
		this.state.morphT = 1;
		this.state.powerupKinds.push(...POWERUP_KINDS);
		// Private lobbies are reachable only by code; public ones are used for quick match.
		if (options.private) await this.setPrivate(true);

		// { lane, depth, turn }: slide along the goal; with Free Roam also move off the goal line and
		// turn the paddle. Each -1, 0 or 1.
		this.onMessage('input', (client, msg: unknown) => {
			if (!this.match || typeof msg !== 'object' || msg === null) return;
			const { lane, depth, turn = 0 } = msg as { lane?: unknown; depth?: unknown; turn?: unknown };
			const valid = (v: unknown): v is LaneInput => v === -1 || v === 0 || v === 1;
			if (valid(lane) && valid(depth) && valid(turn)) setInput(this.match, client.sessionId, lane, depth, turn);
		});
		// Paint: { x, y } moves the pen (in arena coordinates), null lifts it.
		this.onMessage('paint', (client, msg: unknown) => {
			if (!this.match || this.state.phase !== 'playing') return;
			if (msg === null) {
				paint(this.match, client.sessionId, null);
				return;
			}
			const { x, y } = (msg ?? {}) as { x?: unknown; y?: unknown };
			if (typeof x === 'number' && typeof y === 'number' && Math.abs(x) <= 2 && Math.abs(y) <= 2) {
				this.handleEvents(paint(this.match, client.sessionId, { x, y }));
			}
		});
		// Gravity Well: { x, y } puts your well there (arena coordinates).
		this.onMessage('placeWell', (client, msg: unknown) => {
			if (!this.match || this.state.phase !== 'playing') return;
			const { x, y } = (msg ?? {}) as { x?: unknown; y?: unknown };
			if (typeof x === 'number' && typeof y === 'number' && Math.abs(x) <= 2 && Math.abs(y) <= 2) {
				this.handleEvents(placeWell(this.match, client.sessionId, { x, y }));
			}
		});
		// Host picks which powerups can spawn (between matches).
		this.onMessage('setPowerups', (client, kinds: unknown) => {
			if (!this.isHost(client) || this.state.phase === 'playing' || !Array.isArray(kinds)) return;
			const chosen = POWERUP_KINDS.filter((k) => kinds.includes(k));
			this.state.powerupKinds.clear();
			this.state.powerupKinds.push(...chosen);
		});
		this.onMessage('usePowerup', (client) => {
			if (this.match && this.state.phase === 'playing') this.handleEvents(usePowerup(this.match, client.sessionId));
		});
		this.onMessage('start', (client) => {
			if (this.isHost(client) && this.state.phase !== 'playing') this.startMatch();
		});
		this.onMessage('addBot', (client) => {
			if (this.isHost(client) && this.state.phase !== 'playing' && this.state.players.size < MAX_PLAYERS) this.addBot();
		});
		this.onMessage('removeBot', (client, id: unknown) => {
			if (!this.isHost(client) || this.state.phase === 'playing' || typeof id !== 'string') return;
			if (this.state.players.get(id)?.bot) this.state.players.delete(id);
		});

		this.setPatchRate(1000 / PATCH_RATE);
		this.setSimulationInterval((ms) => this.update(ms / 1000), 1000 / TICK_RATE);
	}

	onJoin(client: Client, options: JoinOptions = {}) {
		const player = this.newPlayer(options.name || `Player ${this.state.players.size + 1}`, false);
		this.state.players.set(client.sessionId, player);
		if (!this.state.host) this.state.host = client.sessionId;
	}

	onDrop(client: Client) {
		const player = this.state.players.get(client.sessionId);
		if (!player) return;
		player.connected = false;
		// A bot keeps their paddle moving while we wait for them.
		const inMatch = this.match?.players.get(client.sessionId);
		if (inMatch) inMatch.ai = true;
		this.allowReconnection(client, RECONNECT_SECONDS).catch(() => this.removeHuman(client.sessionId));
	}

	onReconnect(client: Client) {
		const player = this.state.players.get(client.sessionId);
		if (!player) return;
		player.connected = true;
		const inMatch = this.match?.players.get(client.sessionId);
		if (inMatch) {
			inMatch.ai = false;
			inMatch.input = 0;
		}
	}

	onLeave(client: Client) {
		this.removeHuman(client.sessionId);
	}

	// ─── Lobby ───────────────────────────────────────────────────────────────

	private isHost(client: Client) {
		return client.sessionId === this.state.host;
	}

	private newPlayer(name: string, bot: boolean) {
		const used = new Set([...this.state.players.values()].map((p) => p.color));
		let color = 0;
		while (used.has(color)) color++;
		const player = new Player();
		player.name = name.trim().slice(0, 20);
		player.color = color;
		player.bot = bot;
		player.connected = true;
		player.inMatch = false;
		player.lives = LIVES;
		player.powerup = '';
		player.offset = 0;
		player.lengthScale = 1;
		player.depth = 0;
		player.angle = 0;
		player.free = false;
		player.along = 0;
		return player;
	}

	private addBot() {
		const id = `bot-${this.nextBot++}`;
		this.state.players.set(id, this.newPlayer(`Bot ${this.nextBot - 1}`, true));
	}

	/** A person left for good: out of the lobby, or knocked out of the running match. */
	private removeHuman(id: string) {
		const player = this.state.players.get(id);
		if (!player) return;
		if (this.match && this.state.phase === 'playing' && player.inMatch) {
			// Keep their record until the match ends so their collapsing goal can still be drawn.
			player.connected = false;
			this.handleEvents(knockOut(this.match, id));
		} else {
			this.state.players.delete(id);
		}
		if (this.state.host === id) this.state.host = this.nextHost() ?? '';
	}

	private nextHost(): string | undefined {
		for (const [id, p] of this.state.players) if (!p.bot && p.connected) return id;
		return undefined;
	}

	// ─── Match ───────────────────────────────────────────────────────────────

	private startMatch() {
		// Drop anyone who left during the previous match.
		for (const [id, p] of this.state.players) if (!p.connected && !p.bot) this.state.players.delete(id);
		const ids = [...this.state.players.keys()];
		if (ids.length < 2) return;

		this.match = createMatch({
			players: ids.map((id) => ({ id, ai: this.state.players.get(id)!.bot })),
			seed: Math.floor(Math.random() * 2 ** 32),
			config: { lives: LIVES, maxPlayers: MAX_PLAYERS },
			powerups: { kinds: [...this.state.powerupKinds] as PowerupKind[], enabled: this.state.powerupKinds.length > 0 }
		});
		this.match.serveIn = START_COUNTDOWN;
		this.state.tuning = JSON.stringify(this.match.tuning);
		this.state.bubbleRadius = this.match.powerupConfig.bubbleRadius;
		this.state.winner = '';
		this.state.phase = 'playing';
		for (const p of this.state.players.values()) p.inMatch = true;
		this.lock();
		this.writeSnapshot();
	}

	private update(dt: number) {
		if (!this.match || this.state.phase !== 'playing') return;
		this.handleEvents(tick(this.match, dt));
		this.writeSnapshot();
	}

	private handleEvents(events: MatchEvent[]) {
		for (const e of events) {
			if (BROADCAST.has(e.type)) this.broadcast('event', e);
			if (e.type === 'matchOver') {
				this.state.phase = 'finished';
				this.state.winner = String(e.winner);
				// New people can join for the rematch.
				this.unlock();
			}
		}
	}

	/** Copy the match into the synced state. Only changed values go over the wire. */
	private writeSnapshot() {
		const match = this.match!;
		const snap = matchSnapshot(match);
		const s = this.state;
		s.shapeOffset = snap.shape.offset;
		syncArray(s.spans, snap.shape.spans);
		syncArray(s.from, (snap.from as SideKind<string>[]).map(encodeSide));
		syncArray(s.to, (snap.to as SideKind<string>[]).map(encodeSide));
		s.morphT = snap.t;
		s.ballX = match.ball.x;
		s.ballY = match.ball.y;
		s.ballLive = match.ballLive;
		syncList(s.extraBalls, match.extraBalls, () => new ExtraBall(), (out, b) => {
			out.id = b.id;
			out.x = b.x;
			out.y = b.y;
		});
		s.serveIn = match.ballLive ? 0 : Math.max(0, match.serveIn);
		s.rallyTime = match.rallyTime;
		s.spinAngle = match.powerups.spin.angle;
		for (const [key, scale] of match.cornerScale) if (s.cornerScale.get(key) !== scale) s.cornerScale.set(key, scale);
		for (const key of [...s.cornerScale.keys()]) if (!match.cornerScale.has(key)) s.cornerScale.delete(key);

		syncList(s.bubbles, match.powerups.bubbles, () => new Bubble(), (out, b) => {
			out.id = b.id;
			out.kind = b.kind;
			out.x = b.x;
			out.y = b.y;
		});
		syncList(s.effects, match.powerups.effects, () => new Effect(), (out, e) => {
			out.id = e.id;
			out.kind = e.kind;
			out.owner = String(e.owner);
			out.remaining = Math.max(0, e.duration - e.elapsed);
			out.ink = e.paint ? e.paint.ink / PAINT.ink : 0;
			out.placing = !!e.placing;
		});
		const wellEffects = match.powerups.effects.filter((e) => e.well);
		const strengths = new Map(wellEffects.map((e, i) => [e.id, activeWells(match)[i]?.strength ?? 0]));
		syncList(s.wells, wellEffects, () => new Well(), (out, e) => {
			out.id = e.id;
			out.owner = String(e.owner);
			out.x = e.well!.x;
			out.y = e.well!.y;
			out.strength = strengths.get(e.id) ?? 0;
		});
		s.clock = match.time;
		syncList(s.paint, match.powerups.paint, () => new PaintSeg(), (out, seg) => {
			out.id = seg.id;
			out.owner = String(seg.owner);
			out.ax = seg.a.x;
			out.ay = seg.a.y;
			out.bx = seg.b.x;
			out.by = seg.b.y;
			out.expires = seg.expires;
		});

		const sides = match.morph ? match.morph.change.to : match.arena.sides;
		for (const [id, p] of s.players) {
			const mp = match.players.get(id);
			p.inMatch = goalIndex(sides, id) >= 0 || goalIndex(match.arena.sides, id) >= 0;
			if (!mp) {
				p.lives = 0; // knocked out
				p.powerup = '';
				continue;
			}
			p.powerup = mp.held?.kind ?? '';
			p.lives = Math.min(255, livesLeft(match, id));
			p.offset = mp.paddle.offset;
			p.lengthScale = mp.paddle.lengthScale;
			p.depth = mp.paddle.depth;
			p.angle = mp.paddle.angle;
			p.free = mp.paddle.along !== undefined;
			p.along = mp.paddle.along ?? 0;
		}
	}
}

/**
 * Make a synced list of schema objects match `items` (matched by `id`): drop gone ones, add new
 * ones, and update the rest in place, so only what changed goes over the wire (paint can have
 * a hundred segments; adding one shouldn't resend them all).
 */
function syncList<S extends { id: number }, T extends { id: number }>(
	list: ArraySchema<S>,
	items: T[],
	create: () => S,
	write: (out: S, item: T) => void
) {
	const byId = new Map(items.map((item) => [item.id, item]));
	for (let i = list.length - 1; i >= 0; i--) {
		if (!byId.has(list.at(i)!.id)) list.splice(i, 1);
	}
	const have = new Set<number>();
	for (let i = 0; i < list.length; i++) {
		const out = list.at(i)!;
		have.add(out.id);
		write(out, byId.get(out.id)!);
	}
	for (const item of items) {
		if (have.has(item.id)) continue;
		const out = create();
		write(out, item);
		list.push(out);
	}
}

/** Make a synced array equal `values`, touching only what changed. */
function syncArray<T>(arr: ArraySchema<T>, values: T[]) {
	if (arr.length !== values.length) {
		arr.clear();
		arr.push(...values);
		return;
	}
	values.forEach((v, i) => {
		if (arr.at(i) !== v) arr[i] = v;
	});
}
