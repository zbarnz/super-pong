import { schema, t, type SchemaType } from '@colyseus/schema';

/** A person or bot in the room. Keyed by session id (bots: "bot-N"). */
export const Player = schema(
	{
		name: t.string(),
		/** Index into the client's color palette; stable for the life of the room. */
		color: t.uint8(),
		bot: t.boolean(),
		connected: t.boolean(),
		/** Still has a goal in the current match. */
		inMatch: t.boolean(),
		/** Goals they can still let in before being knocked out. */
		lives: t.uint8(),
		/** Paddle pose (see engine PaddlePose). */
		offset: t.float32(),
		lengthScale: t.float32(),
		depth: t.float32()
	},
	'Player'
);
export type Player = SchemaType<typeof Player>;

/**
 * Lobby info plus a compact snapshot of the running match. Clients rebuild the arena from the
 * snapshot with the engine's `arenaView`, so they draw exactly the geometry the server simulates.
 */
export const GameState = schema(
	{
		/** 'lobby' | 'playing' | 'finished' */
		phase: t.string(),
		host: t.string(),
		winner: t.string(),
		livesPerPlayer: t.uint8(),
		maxPlayers: t.uint8(),
		players: t.map(Player),

		// ─── Match snapshot ─────────────────────────────────────────────────
		/** Engine Shape: vertex-0 angle and the angular span of each side. */
		shapeOffset: t.float64(),
		spans: t.array('float64'),
		/** Sides before/after the current shape change, encoded with the engine's `encodeSide`. */
		from: t.array('string'),
		to: t.array('string'),
		/** Eased progress of the shape change (1 when settled). */
		morphT: t.float32(),
		ballX: t.float32(),
		ballY: t.float32(),
		ballLive: t.boolean(),
		/** Seconds until the next serve, while the ball isn't live. */
		serveIn: t.float32(),
		rallyTime: t.float32(),
		/** Bumper size multipliers by corner key (missing = 1). */
		cornerScale: t.map('float32'),
		/** The match's Tuning as JSON; it rarely changes, and only between ticks. */
		tuning: t.string()
	},
	'GameState'
);
export type GameState = SchemaType<typeof GameState>;
