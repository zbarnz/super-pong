/**
 * The hooks powerups will use. Each test changes only data on the match state, the way a
 * powerup would, and checks the game reacts.
 */
import { describe, expect, it } from 'vitest';
import {
	buildColliders,
	cornerKey,
	createMatch,
	DEFAULT_TUNING,
	eliminate,
	paddlesFor,
	paddleTravel,
	endsOf,
	tick,
	vertices,
	worldSides,
	type MatchEvent
} from '../src';
import { aiMatch, DT, run } from './helpers';

const T = DEFAULT_TUNING;
const length = (p: { a: { x: number; y: number }; b: { x: number; y: number } }) => Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);

describe('tuning (e.g. faster ball, bigger bumpers)', () => {
	it('is per match and drives the physics', () => {
		const state = createMatch({ players: [{ id: 0 }, { id: 1 }, { id: 2 }], tuning: { ballSpeed: 1.2 } });
		run(state, state.config.serveDelay + 0.1);
		expect(Math.hypot(state.ball.vx, state.ball.vy)).toBeCloseTo(1.2, 9);
		expect(aiMatch(3).tuning.ballSpeed).toBe(T.ballSpeed); // other matches unaffected
	});
});

describe('paddle pose (e.g. "shrink opponents", "free roam")', () => {
	it('lengthScale shrinks a paddle and lets it travel further', () => {
		const state = aiMatch(5);
		const side = worldSides(state.shape)[0];
		const ends = endsOf(state, state.arena.sides, 0);
		const pose = state.players.get(0)!.paddle;
		const before = { len: length(paddlesFor(state, state.arena.sides)[0]!), travel: paddleTravel(side, ends, pose, T) };

		pose.lengthScale = 0.5;
		const after = { len: length(paddlesFor(state, state.arena.sides)[0]!), travel: paddleTravel(side, ends, pose, T) };
		expect(after.len).toBeCloseTo(before.len / 2, 9);
		expect(after.travel).toBeGreaterThan(before.travel);
	});

	it('depth moves a paddle off its goal line, and even close to the line it never touches a bumper', () => {
		for (const depth of [0.01, 0.047, 0.2]) {
			const state = aiMatch(6);
			const pose = state.players.get(0)!.paddle;
			pose.depth = depth;
			const side = worldSides(state.shape)[0];
			for (const offset of [-1, 1]) {
				pose.offset = offset;
				const p = paddlesFor(state, state.arena.sides)[0]!;
				const fromLine = (p.center.x - side.a.x) * side.normal.x + (p.center.y - side.a.y) * side.normal.y;
				expect(fromLine).toBeCloseTo(depth, 9);
				for (const corner of [side.a, side.b]) {
					for (const end of [p.a, p.b]) {
						const gap = Math.hypot(end.x - corner.x, end.y - corner.y) - T.paddleRadius - T.bumperRadius;
						expect(gap).toBeGreaterThan(-1e-9);
					}
				}
			}
		}
	});
});

describe('cornerScale (e.g. "remove barriers")', () => {
	it('removing a corner bumper removes its collider, and a shot into that corner scores', () => {
		const state = aiMatch(4);
		const key = cornerKey(state.arena.sides, 1)!;
		expect(key).toBe('0|1');

		state.cornerScale.set(key, 0);
		const colliders = buildColliders(state);
		const bumpers = colliders.filter((c) => c.tag.type === 'bumper').map((c) => (c.tag as { vertex: number }).vertex);
		expect(bumpers).toEqual([0, 2, 3]);

		// Fire the ball straight at the open corner, with every paddle pushed away from it.
		state.players.get(0)!.paddle.offset = -1;
		state.players.get(1)!.paddle.offset = 1;
		for (const p of state.players.values()) p.ai = false;
		const corner = vertices(state.shape, { x: 0, y: 0 }, 1)[1];
		run(state, state.config.serveDelay + DT);
		Object.assign(state.ball, { x: 0, y: 0, vx: corner.x, vy: corner.y });
		const events: MatchEvent[] = [];
		for (let i = 0; i < 180 && !events.some((e) => e.type === 'goal'); i++) events.push(...tick(state, DT));
		expect(events.some((e) => e.type === 'bumperHit')).toBe(false);
		expect(events.some((e) => e.type === 'goal')).toBe(true);
	});

	it('the corner key follows the two players through a shape change', () => {
		const state = aiMatch(5);
		const before = state.arena.sides.map((_, v) => cornerKey(state.arena.sides, v));
		expect(before).toContain('2|3');
		state.cornerScale.set('2|3', 2);
		// Eliminating player 0 shifts every index, but the corner between 2 and 3 keeps its key.
		eliminate(state, 0);
		run(state, state.config.morphDuration + DT);
		const v = state.arena.sides.findIndex((_, i) => cornerKey(state.arena.sides, i) === '2|3');
		expect(v).toBeGreaterThanOrEqual(0);
		const bumper = buildColliders(state).find((c) => c.tag.type === 'bumper' && c.tag.vertex === v);
		expect(bumper && bumper.shape === 'circle' && bumper.radius).toBeCloseTo(T.bumperRadius * 2, 12);
	});
});

describe('obstacles (e.g. "draw on arena")', () => {
	it('an added capsule blocks the ball and reports hits with its id', () => {
		const state = aiMatch(4);
		// A wall of "ink" right across the middle, in every direction the serve could go.
		for (let k = 0; k < 8; k++) {
			const a = (k * Math.PI) / 4;
			state.obstacles.push({
				shape: 'capsule',
				tag: { type: 'obstacle', id: `ink-${k}` },
				a: { x: Math.cos(a) * 0.3, y: Math.sin(a) * 0.3 },
				b: { x: Math.cos(a + Math.PI / 4) * 0.3, y: Math.sin(a + Math.PI / 4) * 0.3 },
				radius: 0.01
			});
		}
		const events: MatchEvent[] = [];
		for (let i = 0; i < 120; i++) events.push(...tick(state, DT));
		expect(events.some((e) => e.type === 'obstacleHit' && e.id.startsWith('ink-'))).toBe(true);
		expect(Math.hypot(state.ball.x, state.ball.y)).toBeLessThan(0.3); // still trapped inside the ring
	});
});

