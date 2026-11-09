import { describe, expect, it } from 'vitest';
import {
	bubbleLimit,
	POWERUP_KINDS,
	spawnableKinds,
	canSpawnAt,
	createMatch,
	eliminate,
	paddlesFor,
	spawnBubble,
	tick,
	usePowerup,
	worldSides,
	type MatchEvent,
	type MatchState
} from '../src';
import { aiMatch, DT, run } from './helpers';

const length = (p: { a: { x: number; y: number }; b: { x: number; y: number } }) => Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);

/** Humans who never move, so nothing happens unless the test makes it happen. */
function stillMatch(players: number): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id })), seed: 3 });
}

/** Serve, then put the ball on a path straight through (x, y), last touched by `toucher`. */
function shootThrough(state: MatchState, x: number, y: number, toucher?: number) {
	run(state, state.config.serveDelay + DT);
	Object.assign(state.ball, { x: x - 0.2, y, vx: 1, vy: 0 });
	state.lastTouch = toucher;
	const events: MatchEvent[] = [];
	for (let i = 0; i < 30; i++) events.push(...tick(state, DT));
	return events;
}

describe('where bubbles can spawn', () => {
	it.each([2, 3, 5, 8, 12])('%i players: never in a player zone or the gap in front of a paddle, never touching a wall', (n) => {
		const state = aiMatch(n);
		const cfg = state.powerupConfig;
		const t = state.tuning;
		const goalMargin = t.paddleInset + t.paddleRadius + cfg.paddleClearance + cfg.bubbleRadius;
		const sides = worldSides(state.shape);
		let spawned = 0;
		for (let i = 0; i < 300; i++) {
			state.powerups.bubbles = [];
			const b = spawnBubble(state);
			if (!b) continue;
			spawned++;
			sides.forEach((s, j) => {
				const d = (b.x - s.a.x) * s.normal.x + (b.y - s.a.y) * s.normal.y;
				const kind = state.arena.sides[j].type;
				expect(d).toBeGreaterThanOrEqual(kind === 'goal' ? goalMargin : cfg.bubbleRadius);
			});
			// And clear of every paddle, wherever it slides.
			for (const offset of [-1, 0, 1]) {
				for (const p of state.players.values()) p.paddle.offset = offset;
				for (const p of paddlesFor(state, state.arena.sides)) {
					if (!p) continue;
					expect(Math.hypot(b.x - p.center.x, b.y - p.center.y)).toBeGreaterThan(cfg.bubbleRadius + t.paddleRadius);
				}
			}
		}
		expect(spawned).toBeGreaterThan(250); // the open area is never empty
	});

	it('not on top of the ball or another bubble', () => {
		const state = aiMatch(4);
		state.ball.x = 0.1;
		expect(canSpawnAt(state, { x: 0.1, y: 0 })).toBe(false);
		state.powerups.bubbles.push({ id: 99, kind: 'shrinkOpponents', x: -0.3, y: 0, age: 0 });
		expect(canSpawnAt(state, { x: -0.3, y: 0.05 })).toBe(false);
		expect(canSpawnAt(state, { x: -0.3, y: 0.4 })).toBe(true);
	});
});

describe('spawning over time', () => {
	it('keeps up to the max on the field, and old ones pop', () => {
		const state = aiMatch(5);
		const events: MatchEvent[] = [];
		for (let i = 0; i < 60 / DT; i++) {
			events.push(...tick(state, DT));
			expect(state.powerups.bubbles.length).toBeLessThanOrEqual(bubbleLimit(state));
		}
		expect(events.filter((e) => e.type === 'bubbleSpawned').length).toBeGreaterThan(3);
		expect(state.powerups.bubbles.every((b) => b.age < state.powerupConfig.bubbleLifetime)).toBe(true);
	});

	it('a shape change clears them (their spots belong to the old shape)', () => {
		const state = aiMatch(5);
		spawnBubble(state);
		eliminate(state, 1);
		expect(state.powerups.bubbles).toEqual([]);
	});
});

describe('how many bubbles at once', () => {
	it.each([
		[2, 1],
		[3, 2],
		[4, 2],
		[5, 3],
		[8, 4],
		[12, 6]
	])('%i players: up to %i, and the field fills to that', (players, limit) => {
		const state = aiMatch(players, 3, { powerups: { spawnEvery: [0.5, 0.5], bubbleLifetime: 999 } });
		expect(bubbleLimit(state)).toBe(limit);
		let most = 0;
		for (let i = 0; i < 20 / DT; i++) {
			tick(state, DT);
			most = Math.max(most, state.powerups.bubbles.length);
		}
		expect(most).toBe(limit);
	});

	it('drops as players are knocked out', () => {
		const state = aiMatch(6);
		expect(bubbleLimit(state)).toBe(3);
		eliminate(state, 0);
		run(state, state.config.morphDuration + DT);
		eliminate(state, 1);
		run(state, state.config.morphDuration + DT);
		expect(bubbleLimit(state)).toBe(2);
	});

	it('a fixed number in the config overrides it', () => {
		expect(bubbleLimit(aiMatch(12, 1, { powerups: { maxBubbles: 1 } }))).toBe(1);
	});
});

describe('which powerups can spawn', () => {
	it('everything switched on, normally', () => {
		expect(spawnableKinds(aiMatch(4)).sort()).toEqual([...POWERUP_KINDS].sort());
	});

	it('no Remove Barriers on the 2-player court (it has no bumpers)', () => {
		const state = aiMatch(2);
		expect(spawnableKinds(state)).not.toContain('removeBarriers');
		for (let i = 0; i < 200; i++) {
			state.powerups.bubbles = [];
			expect(spawnBubble(state)?.kind).not.toBe('removeBarriers');
		}
	});

	it('no gold Extra Ball once the balls in play plus gold bubbles waiting reach the limit', () => {
		const state = aiMatch(4);
		state.extraBalls.push(
			{ id: 90, x: 0, y: 0, vx: 1, vy: 0 },
			{ id: 91, x: 0, y: 0, vx: -1, vy: 0 }
		);
		expect(spawnableKinds(state)).toContain('extraBall'); // 3 balls: room for one more
		state.powerups.bubbles.push({ id: 92, kind: 'extraBall', x: 0.3, y: 0, age: 0 });
		expect(spawnableKinds(state)).not.toContain('extraBall'); // that one's already waiting
		state.powerups.bubbles = [];
		state.extraBalls.push({ id: 93, x: 0, y: 0, vx: 0, vy: 1 });
		expect(spawnableKinds(state)).not.toContain('extraBall'); // 4 balls in play
	});

	it('nothing spawns if nothing useful is left', () => {
		const state = aiMatch(2, 1, { powerups: { kinds: ['removeBarriers'] } });
		expect(spawnBubble(state)).toBeUndefined();
	});
});

describe('collecting', () => {
	const bubbleAt = (state: MatchState) => {
		state.powerups.bubbles.push({ id: 7, kind: 'shrinkOpponents', x: 0, y: 0.1, age: 0 });
	};

	it('goes to whoever touched the ball last', () => {
		const state = stillMatch(4);
		bubbleAt(state);
		const events = shootThrough(state, 0, 0.1, 2);
		expect(events).toContainEqual({ type: 'powerupCollected', player: 2, kind: 'shrinkOpponents', x: 0, y: 0.1 });
		expect(state.players.get(2)!.held?.kind).toBe('shrinkOpponents');
		expect(state.powerups.bubbles).toEqual([]);
	});

	it('nobody gets it straight off a serve; the ball passes through', () => {
		const state = stillMatch(4);
		bubbleAt(state);
		shootThrough(state, 0, 0.1, undefined);
		expect(state.powerups.bubbles).toHaveLength(1);
	});

	it('a player already holding one passes through, leaving it for others', () => {
		const state = stillMatch(4);
		bubbleAt(state);
		state.players.get(2)!.held = { kind: 'removeBarriers', heldFor: 0 };
		shootThrough(state, 0, 0.1, 2);
		expect(state.players.get(2)!.held?.kind).toBe('removeBarriers');
		expect(state.powerups.bubbles).toHaveLength(1);
	});
});

describe('Shrink Opponents', () => {
	it("shrinks everyone else's paddle for its duration, then they grow back", () => {
		const state = stillMatch(4);
		const lengths = () => paddlesFor(state, state.arena.sides).map((p) => length(p!));
		const before = lengths();

		state.players.get(1)!.held = { kind: 'shrinkOpponents', heldFor: 0 };
		expect(usePowerup(state, 1)).toEqual([{ type: 'powerupUsed', player: 1, kind: 'shrinkOpponents' }]);
		expect(state.players.get(1)!.held).toBeUndefined();
		run(state, 1);
		const during = lengths();
		expect(during[1]).toBeCloseTo(before[1], 9);
		for (const i of [0, 2, 3]) expect(during[i]).toBeCloseTo(before[i] * 0.55, 6);

		const events: MatchEvent[] = [];
		for (let i = 0; i < 10 / DT; i++) events.push(...tick(state, DT));
		expect(events).toContainEqual({ type: 'effectEnded', kind: 'shrinkOpponents', owner: 1 });
		lengths().forEach((l, i) => expect(l).toBeCloseTo(before[i], 9));
	});

	it('does nothing without one to use', () => {
		expect(usePowerup(stillMatch(3), 0)).toEqual([]);
	});
});

describe('bots', () => {
	it('pick up powerups during play and use them within a few seconds', () => {
		const state = aiMatch(4, 11);
		const events: MatchEvent[] = [];
		for (let i = 0; i < 180 / DT; i++) events.push(...tick(state, DT));
		const collected = events.filter((e) => e.type === 'powerupCollected');
		const used = events.filter((e) => e.type === 'powerupUsed');
		expect(collected.length).toBeGreaterThan(0);
		expect(used.length).toBeGreaterThanOrEqual(collected.length - state.players.size);
	});
});
