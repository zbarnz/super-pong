import { describe, expect, it } from 'vitest';
import {
	createMatch,
	decodeSide,
	encodeSide,
	goalCount,
	knockOut,
	livesLeft,
	matchView,
	tick,
	type MatchEvent,
	type MatchState
} from '../src';
import { DT, run } from './helpers';

function match(players: number, lives?: number): MatchState {
	return createMatch({ players: Array.from({ length: players }, (_, id) => ({ id, ai: true })), config: { lives } });
}

/** Score on `id` by sending the ball straight through the middle of their goal with their paddle moved away. */
function scoreOn(state: MatchState, id: number): MatchEvent[] {
	const events: MatchEvent[] = [];
	for (let i = 0; i < 200 && !state.ballLive; i++) events.push(...tick(state, DT));
	const view = matchView(state);
	const index = state.arena.sides.findIndex((k) => k.type === 'goal' && k.player === id);
	const side = view.sides[index];
	for (const p of state.players.values()) p.ai = false;
	state.players.get(id)!.paddle.offset = 1;
	Object.assign(state.ball, {
		x: side.mid.x - side.tangent.x * side.length * 0.35 + side.normal.x * 0.1,
		y: side.mid.y - side.tangent.y * side.length * 0.35 + side.normal.y * 0.1,
		vx: -side.normal.x,
		vy: -side.normal.y
	});
	for (let i = 0; i < 60 && !events.some((e) => e.type === 'goal'); i++) events.push(...tick(state, DT));
	for (const p of state.players.values()) p.ai = true;
	return events;
}

describe('lives', () => {
	it('unlimited by default: goals never knock anyone out', () => {
		const state = match(3);
		for (let i = 0; i < 5; i++) expect(scoreOn(state, 1).some((e) => e.type === 'knockedOut')).toBe(false);
		expect(livesLeft(state, 1)).toBe(Infinity);
		expect(goalCount(state.arena)).toBe(3);
	});

	it('running out knocks you out and collapses your goal', () => {
		const state = match(4, 2);
		expect(scoreOn(state, 2).some((e) => e.type === 'knockedOut')).toBe(false);
		expect(livesLeft(state, 2)).toBe(1);
		const events = scoreOn(state, 2);
		expect(events).toContainEqual({ type: 'knockedOut', player: 2 });
		expect(events).toContainEqual({ type: 'morphStart', kind: 'remove', player: 2 });
		run(state, state.config.morphDuration + DT);
		expect(goalCount(state.arena)).toBe(3);
	});

	it('with two left, the last knockout ends the match and nothing moves after', () => {
		const state = match(2, 1);
		const events = scoreOn(state, 0);
		expect(events).toContainEqual({ type: 'matchOver', winner: 1 });
		expect(state.winner).toBe(1);
		expect(tick(state, 1)).toEqual([]);
		expect(state.ballLive).toBe(false);
	});

	it('a knockout during a shape change waits until the arena settles', () => {
		const state = match(5);
		knockOut(state, 0);
		expect(knockOut(state, 1)).toEqual([]); // queued
		const events: MatchEvent[] = [];
		for (let i = 0; i < 3 * (state.config.morphDuration / DT); i++) events.push(...tick(state, DT));
		expect(events.filter((e) => e.type === 'knockedOut').map((e) => (e as { player: number }).player)).toEqual([1]);
		expect(goalCount(state.arena)).toBe(3);
	});
});

describe('network side encoding', () => {
	it('round-trips goals, walls and collapsing sides', () => {
		for (const kind of [{ type: 'goal', player: 'abc:1' }, { type: 'wall' }, { type: 'none' }] as const) {
			expect(decodeSide(encodeSide(kind))).toEqual(kind);
		}
	});
});
