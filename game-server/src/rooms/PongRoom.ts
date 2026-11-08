import { Room, type Client, type Delayed } from '@colyseus/core';
import { Ball, Player, PongState } from './PongState.ts';
import * as C from '../constants.ts';

type Direction = -1 | 0 | 1;

interface CreateOptions {
	private?: boolean;
}
interface JoinOptions {
	name?: string;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion with 1/0

function randomCode(length = 4): string {
	let code = '';
	for (let i = 0; i < length; i++) {
		code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
	}
	return code;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export class PongRoom extends Room<{ state: PongState }> {
	maxClients = 2;
	state = new PongState();

	/** Latest input direction per session. Inputs are intents, not positions — the server moves paddles. */
	private paddleInputs = new Map<string, Direction>();
	private velocity = { x: 0, y: 0 };
	private speed = C.BALL_START_SPEED;
	/** Milliseconds until the ball is served. While > 0 the ball sits still at center. */
	private serveIn = 0;
	private countdownTimer?: Delayed;
	/** Phase to return to after a paused game resumes. */
	private phaseBeforePause = '';

	async onCreate(options: CreateOptions = {}) {
		// Short, human-friendly lobby code doubles as the room id (so joinById(code) works).
		this.roomId = randomCode();

		const s = this.state;
		s.width = C.FIELD_WIDTH;
		s.height = C.FIELD_HEIGHT;
		s.paddleWidth = C.PADDLE_WIDTH;
		s.paddleHeight = C.PADDLE_HEIGHT;
		s.paddleMargin = C.PADDLE_MARGIN;
		s.paddleSpeed = C.PADDLE_SPEED;
		s.ballRadius = C.BALL_RADIUS;
		s.winningScore = C.WINNING_SCORE;
		s.phase = 'waiting';
		s.winner = '';
		s.ball = new Ball();
		this.centerBall();

		// Private lobbies are only reachable by code; public ones are used for quick match.
		if (options.private) await this.setPrivate(true);

		this.onMessage('input', (client, dir: unknown) => {
			if (dir === -1 || dir === 0 || dir === 1) this.paddleInputs.set(client.sessionId, dir);
		});

		this.onMessage('rematch', (client) => {
			if (this.state.phase !== 'finished') return;
			const player = this.state.players.get(client.sessionId);
			if (!player) return;
			player.wantsRematch = true;
			const all = [...this.state.players.values()];
			if (all.length === 2 && all.every((p) => p.wantsRematch)) this.startMatch();
		});

		this.setPatchRate(1000 / C.PATCH_RATE);
		this.setSimulationInterval((dt) => this.tick(dt), 1000 / C.TICK_RATE);
	}

	onJoin(client: Client, options: JoinOptions = {}) {
		const taken = new Set([...this.state.players.values()].map((p) => p.side));
		const side = taken.has('left') ? 'right' : 'left';

		const player = new Player();
		player.name = (options.name ?? '').trim().slice(0, 20) || (side === 'left' ? 'Player 1' : 'Player 2');
		player.side = side;
		player.y = C.FIELD_HEIGHT / 2;
		player.score = 0;
		player.connected = true;
		player.wantsRematch = false;
		this.state.players.set(client.sessionId, player);

		if (this.state.players.size === 2) this.startMatch();
	}

	onDrop(client: Client) {
		const player = this.state.players.get(client.sessionId);
		if (!player) return;

		player.connected = false;
		this.paddleInputs.delete(client.sessionId);
		if (this.state.phase === 'countdown' || this.state.phase === 'playing') {
			this.phaseBeforePause = this.state.phase;
			this.countdownTimer?.pause();
			this.state.phase = 'paused';
		}

		this.allowReconnection(client, C.RECONNECT_SECONDS).catch(() => this.removePlayer(client.sessionId));
	}

	onReconnect(client: Client) {
		const player = this.state.players.get(client.sessionId);
		if (!player) return;

		player.connected = true;
		const everyoneBack = [...this.state.players.values()].every((p) => p.connected);
		if (this.state.phase === 'paused' && everyoneBack) {
			// Give players a fresh countdown rather than resuming mid-rally with no warning.
			this.startCountdown();
		}
	}

	onLeave(client: Client) {
		this.removePlayer(client.sessionId);
	}

	onDispose() {
		this.countdownTimer?.clear();
	}

	// ─── Match flow ──────────────────────────────────────────────────────────

	private removePlayer(sessionId: string) {
		if (!this.state.players.has(sessionId)) return;
		this.state.players.delete(sessionId);
		this.paddleInputs.delete(sessionId);

		// Opponent left: reset to the lobby so someone new can join with the same code.
		this.countdownTimer?.clear();
		this.state.phase = 'waiting';
		this.state.winner = '';
		this.centerBall();
		for (const p of this.state.players.values()) {
			p.score = 0;
			p.wantsRematch = false;
		}
	}

	private startMatch() {
		for (const p of this.state.players.values()) {
			p.score = 0;
			p.wantsRematch = false;
			p.y = C.FIELD_HEIGHT / 2;
		}
		this.state.winner = '';
		this.startCountdown();
	}

	private startCountdown() {
		this.countdownTimer?.clear();
		this.centerBall();
		this.state.phase = 'countdown';
		this.state.countdown = C.COUNTDOWN_SECONDS;

		this.countdownTimer = this.clock.setInterval(() => {
			this.state.countdown--;
			if (this.state.countdown <= 0) {
				this.countdownTimer?.clear();
				this.state.phase = 'playing';
				this.serve(Math.random() < 0.5 ? -1 : 1, 0);
			}
		}, 1000);
	}

	private centerBall() {
		this.state.ball.x = C.FIELD_WIDTH / 2;
		this.state.ball.y = C.FIELD_HEIGHT / 2;
		this.velocity.x = 0;
		this.velocity.y = 0;
	}

	/** Reset the ball and launch it toward `towards` (-1 = left, 1 = right) after `delayMs`. */
	private serve(towards: -1 | 1, delayMs = C.SERVE_DELAY_MS) {
		this.centerBall();
		this.speed = C.BALL_START_SPEED;
		const angle = (Math.random() - 0.5) * (Math.PI / 3); // ±30°
		this.velocity.x = towards * Math.cos(angle) * this.speed;
		this.velocity.y = Math.sin(angle) * this.speed;
		this.serveIn = delayMs;
	}

	// ─── Simulation ──────────────────────────────────────────────────────────

	private tick(dtMs: number) {
		const phase = this.state.phase;
		if (phase !== 'playing' && phase !== 'countdown') return;

		const dt = Math.min(dtMs, 100) / 1000; // clamp so a stalled event loop can't teleport the ball
		this.movePaddles(dt);

		if (phase !== 'playing') return;
		if (this.serveIn > 0) {
			this.serveIn -= dtMs;
			return;
		}
		this.moveBall(dt);
	}

	private movePaddles(dt: number) {
		const half = C.PADDLE_HEIGHT / 2;
		for (const [sessionId, player] of this.state.players) {
			const dir = this.paddleInputs.get(sessionId) ?? 0;
			if (dir === 0) continue;
			player.y = clamp(player.y + dir * C.PADDLE_SPEED * dt, half, C.FIELD_HEIGHT - half);
		}
	}

	private paddleFor(side: 'left' | 'right'): Player | undefined {
		for (const p of this.state.players.values()) if (p.side === side) return p;
		return undefined;
	}

	private moveBall(dt: number) {
		const ball = this.state.ball;
		const r = C.BALL_RADIUS;
		const prevX = ball.x;
		let x = ball.x + this.velocity.x * dt;
		let y = ball.y + this.velocity.y * dt;

		// Top / bottom walls
		if (y - r < 0) {
			y = r;
			this.velocity.y = Math.abs(this.velocity.y);
		} else if (y + r > C.FIELD_HEIGHT) {
			y = C.FIELD_HEIGHT - r;
			this.velocity.y = -Math.abs(this.velocity.y);
		}

		// Paddles: swept check against each paddle's inner face so a fast ball can't tunnel through.
		const leftFace = C.PADDLE_MARGIN + C.PADDLE_WIDTH;
		const rightFace = C.FIELD_WIDTH - C.PADDLE_MARGIN - C.PADDLE_WIDTH;

		if (this.velocity.x < 0 && prevX - r >= leftFace && x - r < leftFace) {
			const hitY = this.yAtX(prevX, ball.y, x, y, leftFace + r);
			const paddle = this.paddleFor('left');
			if (paddle && Math.abs(hitY - paddle.y) <= C.PADDLE_HEIGHT / 2 + r) {
				this.bounce(1, hitY, paddle.y);
				x = leftFace + r;
				y = hitY;
			}
		} else if (this.velocity.x > 0 && prevX + r <= rightFace && x + r > rightFace) {
			const hitY = this.yAtX(prevX, ball.y, x, y, rightFace - r);
			const paddle = this.paddleFor('right');
			if (paddle && Math.abs(hitY - paddle.y) <= C.PADDLE_HEIGHT / 2 + r) {
				this.bounce(-1, hitY, paddle.y);
				x = rightFace - r;
				y = hitY;
			}
		}

		ball.x = x;
		ball.y = y;

		// Goals
		if (x < -r) this.scorePoint('right');
		else if (x > C.FIELD_WIDTH + r) this.scorePoint('left');
	}

	/** Linear interpolation of the ball's y at a given x along this step's path. */
	private yAtX(x0: number, y0: number, x1: number, y1: number, atX: number): number {
		if (x1 === x0) return y0;
		return y0 + ((atX - x0) / (x1 - x0)) * (y1 - y0);
	}

	/** Reflect off a paddle. Hitting further from center sends the ball at a steeper angle. */
	private bounce(dirX: 1 | -1, hitY: number, paddleY: number) {
		const offset = clamp((hitY - paddleY) / (C.PADDLE_HEIGHT / 2), -1, 1);
		const angle = offset * C.MAX_BOUNCE_ANGLE;
		this.speed = Math.min(this.speed * C.BALL_SPEEDUP, C.BALL_MAX_SPEED);
		this.velocity.x = dirX * Math.cos(angle) * this.speed;
		this.velocity.y = Math.sin(angle) * this.speed;
	}

	private scorePoint(side: 'left' | 'right') {
		const scorer = this.paddleFor(side);
		if (!scorer) return;
		scorer.score++;

		if (scorer.score >= C.WINNING_SCORE) {
			this.state.winner = side;
			this.state.phase = 'finished';
			this.centerBall();
			return;
		}
		// Serve toward the player who just conceded.
		this.serve(side === 'left' ? 1 : -1);
	}
}
