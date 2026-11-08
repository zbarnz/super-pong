// Playfield dimensions are sent to clients in the room state,
// so the frontend never needs to hard-code them.
export const FIELD_WIDTH = 800;
export const FIELD_HEIGHT = 500;

export const PADDLE_WIDTH = 12;
export const PADDLE_HEIGHT = 90;
export const PADDLE_MARGIN = 24; // gap between the wall and the paddle's outer edge
export const PADDLE_SPEED = 420; // px per second

export const BALL_RADIUS = 8;
export const BALL_START_SPEED = 360; // px per second
export const BALL_SPEEDUP = 1.06; // multiplier applied on every paddle hit
export const BALL_MAX_SPEED = 900;
export const MAX_BOUNCE_ANGLE = Math.PI / 3; // 60° when hitting the paddle's tip

export const WINNING_SCORE = 7;
export const COUNTDOWN_SECONDS = 3;
export const SERVE_DELAY_MS = 1000;
export const RECONNECT_SECONDS = 20;

export const TICK_RATE = 60; // simulation steps per second
export const PATCH_RATE = 30; // state broadcasts per second
