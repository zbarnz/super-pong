import { schema, t, type SchemaType } from '@colyseus/schema';

export const Player = schema(
	{
		name: t.string(),
		side: t.string(), // 'left' | 'right'
		y: t.float32(), // paddle center
		score: t.uint8(),
		connected: t.boolean(),
		wantsRematch: t.boolean()
	},
	'Player'
);
export type Player = SchemaType<typeof Player>;

export const Ball = schema(
	{
		x: t.float32(),
		y: t.float32()
	},
	'Ball'
);

export const PongState = schema(
	{
		width: t.uint16(),
		height: t.uint16(),
		paddleWidth: t.uint8(),
		paddleHeight: t.uint8(),
		paddleMargin: t.uint8(),
		paddleSpeed: t.uint16(), // px per second, lets clients predict their own paddle
		ballRadius: t.uint8(),
		winningScore: t.uint8(),

		// 'waiting' | 'countdown' | 'playing' | 'paused' | 'finished'
		phase: t.string(),
		countdown: t.uint8(),
		winner: t.string(), // side of the winner, '' while undecided
		ball: Ball,
		players: t.map(Player)
	},
	'PongState'
);
export type PongState = SchemaType<typeof PongState>;
