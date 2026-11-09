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
		/** Powerup they're holding ('' = none); see engine PowerupKind. */
		powerup: t.string(),
		/** Paddle pose (see engine PaddlePose). `along` only means something when `free` (Free Roam). */
		offset: t.float32(),
		lengthScale: t.float32(),
		depth: t.float32(),
		angle: t.float32(),
		free: t.boolean(),
		along: t.float32()
	},
	'Player'
);
export type Player = SchemaType<typeof Player>;

/** An extra ball in play (Extra Ball powerup). The main ball is `ballX`/`ballY` on the state. */
export const ExtraBall = schema(
	{
		id: t.uint32(),
		x: t.float32(),
		y: t.float32()
	},
	'ExtraBall'
);
export type ExtraBall = SchemaType<typeof ExtraBall>;

/** A powerup bubble waiting in the arena. */
export const Bubble = schema(
	{
		id: t.uint32(),
		kind: t.string(),
		x: t.float32(),
		y: t.float32()
	},
	'Bubble'
);
export type Bubble = SchemaType<typeof Bubble>;

/** A powerup someone has used, still in effect. */
export const Effect = schema(
	{
		id: t.uint32(),
		kind: t.string(),
		owner: t.string(),
		/** Seconds left. */
		remaining: t.float32(),
		/** Paint: fraction of ink left (0..1). */
		ink: t.float32(),
		/** Gravity Well: still choosing where to put it. */
		placing: t.boolean()
	},
	'Effect'
);

/** A Gravity Well pulling on the ball. */
export const Well = schema(
	{
		id: t.uint32(),
		owner: t.string(),
		x: t.float32(),
		y: t.float32(),
		/** 0..1 fade. */
		strength: t.float32()
	},
	'Well'
);
export type Well = SchemaType<typeof Well>;
export type Effect = SchemaType<typeof Effect>;

/** A painted wall segment (Paint powerup). */
export const PaintSeg = schema(
	{
		id: t.uint32(),
		owner: t.string(),
		ax: t.float32(),
		ay: t.float32(),
		bx: t.float32(),
		by: t.float32(),
		/** Match clock time when it disappears (see `clock`). */
		expires: t.float32()
	},
	'PaintSeg'
);
export type PaintSeg = SchemaType<typeof PaintSeg>;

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
		/** Powerups the host has switched on for the next match (engine PowerupKind values). */
		powerupKinds: t.array('string'),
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
		extraBalls: t.array(ExtraBall),
		/** Seconds until the next serve, while the ball isn't live. */
		serveIn: t.float32(),
		rallyTime: t.float32(),
		/** Bumper size multipliers by corner key (missing = 1). */
		cornerScale: t.map('float32'),
		/** The match's Tuning as JSON; it rarely changes, and only between ticks. */
		tuning: t.string(),
		bubbles: t.array(Bubble),
		paint: t.array(PaintSeg),
		wells: t.array(Well),
		/** Seconds since the match began; paint fades by it. */
		clock: t.float32(),
		bubbleRadius: t.float32(),
		/** Spin Arena: rotation since the arena was last at rest (0 = at rest). Clients hold the camera still by this much. */
		spinAngle: t.float32(),
		effects: t.array(Effect)
	},
	'GameState'
);
export type GameState = SchemaType<typeof GameState>;
