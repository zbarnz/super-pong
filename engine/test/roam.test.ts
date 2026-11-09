import { describe, expect, it } from 'vitest';
import {
	createMatch,
	depthOf,
	endsOf,
	maxDepth,
	paddlesFor,
	setInput,
	tick,
	usePowerup,
	worldSides,
	type MatchEvent,
	type MatchState
} from '../src';
import { aiMatch, DT, run } from './helpers';

function match(players = 4): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id })), seed: 9, powerups: { enabled: false } });
}

function roam(state: MatchState, id: number, duration = 10) {
	state.players.get(id)!.held = { kind: 'freeRoam', heldFor: 0 };
	usePowerup(state, id);
	state.powerups.effects.at(-1)!.duration = duration;
}

describe('Free Roam for a player', () => {
	it('moves the paddle off its goal line with the depth control, up to the deepest spot that fits', () => {
		const state = match();
		const pose = state.players.get(0)!.paddle;
		setInput(state, 0, 0, 1);
		run(state, 1);
		expect(pose.depth).toBe(state.tuning.paddleInset); // no effect yet: depth control does nothing

		roam(state, 0);
		run(state, 0.2);
		expect(pose.depth).toBeGreaterThan(state.tuning.paddleInset + 0.1);
		run(state, 2);
		const side = worldSides(state.shape)[0];
		expect(pose.depth).toBeCloseTo(maxDepth(side, endsOf(state, state.arena.sides, 0), pose, state.tuning), 9);

		setInput(state, 0, 0, -1);
		run(state, 2);
		expect(pose.depth).toBe(state.tuning.paddleInset);
	});

	it('glides back to the goal line when it ends', () => {
		const state = match();
		roam(state, 0, 1);
		setInput(state, 0, 0, 1);
		run(state, 1);
		const deep = state.players.get(0)!.paddle.depth;
		expect(deep).toBeGreaterThan(0.3);
		run(state, 0.1);
		expect(state.players.get(0)!.paddle.depth).toBeLessThan(deep); // effect over: heading back
		run(state, 1);
		expect(state.players.get(0)!.paddle.depth).toBe(state.tuning.paddleInset);
	});

	it.each([2, 3, 4, 6, 12])('%i players: at its deepest, anywhere along, the paddle stays inside the arena', (n) => {
		const state = match(n);
		const pose = state.players.get(0)!.paddle;
		const goal = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === 0);
		const sides = worldSides(state.shape);
		pose.depth = maxDepth(sides[goal], endsOf(state, state.arena.sides, goal), pose, state.tuning);
		expect(pose.depth).toBeGreaterThan(0.15); // and it really can roam
		for (const offset of [-1, -0.5, 0, 0.5, 1]) {
			pose.offset = offset;
			const p = paddlesFor(state, state.arena.sides)[goal]!;
			for (const end of [p.a, p.b]) {
				for (const s of sides) expect(depthOf(s, end)).toBeGreaterThan(state.tuning.paddleRadius - 1e-9);
			}
		}
	});
});

describe('Free Roam for a bot', () => {
	const play = (seed: number, withRoam: boolean) => {
		// A faster ball so goals happen often enough to compare.
		const state = aiMatch(4, seed, { powerups: { enabled: false }, tuning: { ballSpeed: 1.5, maxSpeedMultiplier: 1 } });
		if (withRoam) state.powerups.effects.push({ id: 1, kind: 'freeRoam', owner: 0, elapsed: 0, duration: 1e9 });
		const r = { conceded: 0, deepFrames: 0, escapes: 0, frames: 0 };
		for (let i = 0; i < 300 / DT; i++) {
			for (const e of tick(state, DT) as MatchEvent[]) if (e.type === 'goal' && e.against === 0) r.conceded++;
			if (state.players.get(0)!.paddle.depth > 0.1) r.deepFrames++;
			if (Math.hypot(state.ball.x, state.ball.y) > 1.3) r.escapes++;
			r.frames++;
		}
		return r;
	};

	it('leaves the goal line to meet the ball, and concedes fewer goals than without it', { timeout: 120_000 }, () => {
		let withRoam = 0;
		let without = 0;
		for (const seed of [1, 2, 3, 4]) {
			const on = play(seed, true);
			const off = play(seed, false);
			expect(on.escapes).toBe(0);
			expect(on.deepFrames / on.frames).toBeGreaterThan(0.3); // it really roams
			withRoam += on.conceded;
			without += off.conceded;
		}
		expect(withRoam).toBeLessThan(without);
	});
});
