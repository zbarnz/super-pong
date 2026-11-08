/**
 * Seeded random numbers (mulberry32). The whole state is one 32-bit integer, so it can live in
 * the match state, be sent over the network, and be replayed: the same seed and the same inputs
 * always produce the same match.
 */
export interface RngState {
	rng: number;
}

/** Next number in [0, 1), advancing `state.rng`. */
export function nextRandom(state: RngState): number {
	state.rng = (state.rng + 0x6d2b79f5) >>> 0;
	let t = state.rng;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** A `() => number` view of a seeded state, for APIs that take a random function. */
export function randomFn(state: RngState): () => number {
	return () => nextRandom(state);
}
