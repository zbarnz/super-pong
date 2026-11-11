<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import {
		arenaView,
		bumperRadiusAt,
		decodeSide,
		DEFAULT_POWERUP_CONFIG,
		DEFAULT_TUNING,
		goalEnds,
		goalIndex,
		inPowerupArea,
		PAINT,
		paddleTravel,
		powerupAreaPolygon,
		POWERUP_KINDS,
		POWERUPS,
		roamContext,
		roamStep,
		type ArenaView,
		type LaneInput,
		type PaddlePose,
		type Point,
		type PowerupKind,
		type Tuning
	} from '@superpong/engine';
	import { connect, forget, type ArenaRoom, type ArenaRoomState, type RoomEvent } from '$lib/game/client';
	import { Camera, drawArena, playerColor, prepareCanvas, type DrawPop } from '$lib/arena/renderer';
	import SpeedClock from '$lib/arena/SpeedClock.svelte';

	export let data: { code: string };

	/** Render this far behind the newest snapshot so there are always two to interpolate between. */
	const INTERP_DELAY_MS = 45;
	/** The render delay adapts to the connection: at least INTERP_DELAY_MS, more on jittery Wi-Fi. */
	const MAX_DELAY_MS = 250;
	/** If updates run late, keep the ball gliding along its path for up to this long instead of freezing. */
	const MAX_EXTRAPOLATE_MS = 100;
	/** How many recent updates to judge the connection by (~2 seconds). */
	const TIMING_SAMPLES = 120;
	/** A ball jump this large between snapshots is a serve or reset, not motion: snap instead of sliding. */
	const TELEPORT_DISTANCE = 0.3;
	const GOAL_FLASH_MS = 500;
	const TOAST_MS = 2500;
	const BUBBLE_GROW_MS = 300;
	const POP_MS = 400;

	/** One server update, copied out of the live (mutable) room state. */
	interface Snapshot {
		at: number;
		offset: number;
		spans: number[];
		from: string[];
		to: string[];
		morphT: number;
		ball: Point;
		poses: Map<string, PaddlePose>;
		bubbles: { id: number; kind: PowerupKind; x: number; y: number }[];
		spinAngle: number;
		paint: { id: number; owner: string; a: Point; b: Point; expires: number }[];
		clock: number;
		extraBalls: { id: number; x: number; y: number }[];
		wells: { id: number; owner: string; x: number; y: number; strength: number }[];
	}

	interface LobbyPlayer {
		id: string;
		name: string;
		color: string;
		bot: boolean;
		connected: boolean;
		inMatch: boolean;
		lives: number;
		isHost: boolean;
		isMe: boolean;
	}

	let room: ArenaRoom | undefined;
	let status = 'Connecting…';
	let error = '';

	// Reactive copies for the HTML (updated only when something visible changes).
	let phase: ArenaRoomState['phase'] = 'lobby';
	let lobby: LobbyPlayer[] = [];
	let amHost = false;
	let maxPlayers = 12;
	let countdown = 0;
	let winnerName = '';
	let rallyTime = 0;
	let toast = '';
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	let lobbySignature = '';
	/** Powerup you're holding, and powerups in play, for the bar under the arena. */
	let myPowerup: PowerupKind | '' = '';
	let activeEffects: { id: number; name: string; who: string; color: string; seconds: number }[] = [];
	let effectsSignature = '';

	/** When each bubble first appeared (for its grow-in) and recent collect animations. */
	const bubbleSeen = new Map<number, number>();
	let pops: (DrawPop & { start: number })[] = [];

	let snapshots: Snapshot[] = [];
	let tuning: Tuning = DEFAULT_TUNING;
	let tuningJson = '';
	let flash: { id: string; until: number } | undefined;

	// Your own paddle is predicted locally so it responds instantly.
	let predicted: PaddlePose | undefined;
	let sentInput = { lane: 0 as LaneInput, depth: 0 as LaneInput, turn: 0 as LaneInput };
	/** You have Free Roam right now (←/→ move your paddle around, Q/E turn it). */
	let roaming = false;
	/** Gravity Well: you're choosing where to put yours, and seconds left to choose. */
	let placingWell = false;
	let placeSeconds = 0;
	/** Paint: you're painting right now, how much ink is left (0..1) and seconds left to paint. */
	let painting = false;
	let ink = 0;
	let paintSeconds = 0;
	/** Your stroke in progress (arena coordinates), shown until the server's paint catches up. */
	let stroke: Point[] = [];
	let penDown = false;
	let lastPaintSent: Point | undefined;
	let latestView: ArenaView<string> | undefined;
	/** Powerups the host has switched on for the next match. */
	let enabledPowerups: PowerupKind[] = [...POWERUP_KINDS];
	/**
	 * How far the camera is turned to cancel your goal's movement during Spin Arena (so you see
	 * the arena turn). Follows the spin while it lasts, then eases back to 0.
	 */
	let cameraSpin = 0;
	const keys = new Set<string>();

	let container: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let size = 600;
	const camera = new Camera(size);
	let rafId = 0;
	let lastFrame = 0;
	let resizeObserver: ResizeObserver | undefined;

	/** Your session id; set as soon as you've joined, before the first state arrives. */
	let me = '';

	// ─── State from the server ────────────────────────────────────────────────

	function onState(s: ArenaRoomState) {
		if (s.tuning && s.tuning !== tuningJson) {
			tuningJson = s.tuning;
			tuning = { ...DEFAULT_TUNING, ...JSON.parse(s.tuning) };
		}
		if (s.phase === 'playing' || s.phase === 'finished') {
			const poses = new Map<string, PaddlePose>();
			for (const [id, p] of s.players) {
				poses.set(id, { offset: p.offset, lengthScale: p.lengthScale, depth: p.depth, angle: p.angle ?? 0, along: p.free ? p.along : undefined });
			}
			// Time each update by the server's own clock, not when it happened to arrive: on Wi-Fi updates
			// arrive in uneven clumps, and timing by arrival made the ball stutter.
			const at = (s.clock ?? 0) * 1000;
			const last = snapshots[snapshots.length - 1];
			if (last && at < last.at) {
				// The clock went backwards: a new match started.
				snapshots = [];
				arrivalLag = [];
			} else if (last && at === last.at) {
				snapshots.pop(); // same moment again; keep the newer copy
			}
			noteArrival(at);
			snapshots.push({
				at,
				offset: s.shapeOffset,
				spans: Array.from(s.spans),
				from: Array.from(s.from),
				to: Array.from(s.to),
				morphT: s.morphT,
				ball: { x: s.ballX, y: s.ballY },
				poses,
				bubbles: [...(s.bubbles ?? [])].map((b) => ({ id: b.id, kind: b.kind, x: b.x, y: b.y })),
				spinAngle: s.spinAngle ?? 0,
				paint: [...(s.paint ?? [])].map((p) => ({
					id: p.id,
					owner: p.owner,
					a: { x: p.ax, y: p.ay },
					b: { x: p.bx, y: p.by },
					expires: p.expires
				})),
				clock: s.clock ?? 0,
				extraBalls: [...(s.extraBalls ?? [])].map((b) => ({ id: b.id, x: b.x, y: b.y })),
				wells: [...(s.wells ?? [])].map((w) => ({ id: w.id, owner: w.owner, x: w.x, y: w.y, strength: w.strength }))
			});
			if (snapshots.length > 30) snapshots = snapshots.slice(-30);
		}
		syncHud(s);
	}

	/** Copy what the HTML shows into Svelte variables, only when it changes. */
	function syncHud(s: ArenaRoomState) {
		if (phase !== s.phase) {
			if (s.phase === 'playing') {
				snapshots = [];
				arrivalLag = [];
				predicted = undefined;
			}
			phase = s.phase;
		}
		maxPlayers = s.maxPlayers || 12;
		if (s.rallyTime !== rallyTime) rallyTime = s.rallyTime;
		const next = !s.ballLive && s.serveIn > 0.9 && s.phase === 'playing' ? Math.ceil(s.serveIn) : 0;
		if (next !== countdown) countdown = next;
		const winner = s.winner ? (s.players.get(s.winner)?.name ?? 'Someone') : '';
		if (winner !== winnerName) winnerName = winner;

		const players: LobbyPlayer[] = [...s.players.entries()].map(([id, p]) => ({
			id,
			name: p.name,
			color: playerColor(p.color),
			bot: p.bot,
			connected: p.connected,
			inMatch: p.inMatch,
			lives: p.lives,
			isHost: id === s.host,
			isMe: id === me
		}));
		const signature = JSON.stringify(players);
		if (signature !== lobbySignature) {
			lobbySignature = signature;
			lobby = players;
		}
		if (amHost !== (s.host === me)) amHost = s.host === me;

		const kinds = [...(s.powerupKinds ?? [])] as PowerupKind[];
		if (kinds.join() !== enabledPowerups.join()) enabledPowerups = kinds;
		const myWell = [...(s.effects ?? [])].find((e) => e.kind === 'gravityWell' && e.owner === me && e.placing);
		if (!!myWell !== placingWell) placingWell = !!myWell;
		if (myWell && Math.ceil(myWell.remaining) !== placeSeconds) placeSeconds = Math.ceil(myWell.remaining);
		const myPaint = [...(s.effects ?? [])].find((e) => e.kind === 'paint' && e.owner === me);
		if (!!myPaint !== painting) {
			painting = !!myPaint;
			if (!painting) endStroke();
		}
		if (myPaint) {
			if (Math.abs(myPaint.ink - ink) > 0.005) ink = myPaint.ink;
			if (Math.ceil(myPaint.remaining) !== paintSeconds) paintSeconds = Math.ceil(myPaint.remaining);
		}
		const nowRoaming = [...(s.effects ?? [])].some((e) => e.kind === 'freeRoam' && e.owner === me);
		if (nowRoaming !== roaming) roaming = nowRoaming;
		const held = (s.players.get(me)?.powerup ?? '') as PowerupKind | '';
		if (held !== myPowerup) myPowerup = held;
		const effects = [...(s.effects ?? [])].map((e) => {
			const owner = s.players.get(e.owner);
			return {
				id: e.id,
				name: POWERUPS[e.kind]?.name ?? e.kind,
				who: e.owner === me ? 'You' : (owner?.name ?? '?'),
				color: playerColor(owner?.color ?? 0),
				seconds: Math.ceil(e.remaining)
			};
		});
		const sig = JSON.stringify(effects);
		if (sig !== effectsSignature) {
			effectsSignature = sig;
			activeEffects = effects;
		}
	}

	function onEvent(e: RoomEvent) {
		const name = (id?: string) => (id && room?.state.players.get(id)?.name) || 'Someone';
		if (e.type === 'goal') flash = { id: e.against, until: performance.now() + GOAL_FLASH_MS };
		if (e.type === 'knockedOut') showToast(e.player === me ? 'You were knocked out' : `${name(e.player)} was knocked out`);
		if (e.type === 'powerupCollected') {
			const color = playerColor(room?.state.players.get(e.player)?.color ?? 0);
			// Starts after the render delay, so it lines up with the ball reaching the bubble on screen.
			const start = performance.now() + renderDelay;
			pops = [...pops, { x: e.x, y: e.y, radius: room?.state.bubbleRadius ?? 0.06, color, progress: 0, start }];
			if (e.player === me) showToast(`You got ${POWERUPS[e.kind].name}! Press Space to use it`);
		}
		if (e.type === 'powerupUsed') {
			const who = e.player === me ? 'You' : name(e.player);
			showToast(e.reversed ? `${who} reversed the spin!` : `${who} used ${POWERUPS[e.kind].name}`);
		}
	}

	function showToast(text: string) {
		toast = text;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = ''), TOAST_MS);
	}

	// ─── Interpolation ────────────────────────────────────────────────────────

	const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
	/** Blend two angles the short way round (a paddle crossing half a turn shouldn't spin backwards). */
	const lerpAngle = (a: number, b: number, k: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

	// ─── Connection timing ────────────────────────────────────────────────────

	/** For each recent update: local arrival time minus server time (ms). Its spread is the jitter. */
	let arrivalLag: number[] = [];
	/** Smallest lag seen recently: local time ≈ server time + this, for the fastest updates. */
	let clockOffset = 0;
	let jitter = 0;
	/** How far behind the newest server time we draw. Grows on jittery connections, shrinks back slowly. */
	let renderDelay = INTERP_DELAY_MS;
	let updatesThisSecond = 0;
	let updatesPerSecond = 0;
	let updateCountStart = 0;
	/** Show the connection readout (add `?net` to the URL). */
	const showNet = typeof location !== 'undefined' && new URLSearchParams(location.search).has('net');
	let netText = '';

	function noteArrival(serverMs: number) {
		const now = performance.now();
		arrivalLag.push(now - serverMs);
		if (arrivalLag.length > TIMING_SAMPLES) arrivalLag.shift();
		const sorted = [...arrivalLag].sort((x, y) => x - y);
		clockOffset = sorted[0];
		jitter = sorted[Math.floor(sorted.length * 0.95)] - sorted[0];
		updatesThisSecond++;
		if (now - updateCountStart >= 1000) {
			updatesPerSecond = updatesThisSecond;
			updatesThisSecond = 0;
			updateCountStart = now;
		}
	}

	/** Ease the render delay toward what the connection needs: up fast (to stop stalls), down slowly. */
	function adaptDelay(dt: number) {
		const target = Math.min(MAX_DELAY_MS, Math.max(INTERP_DELAY_MS, jitter + 1000 / 60 + 10));
		const rate = target > renderDelay ? 4 : 0.5; // per second
		renderDelay += (target - renderDelay) * Math.min(1, rate * dt);
		if (showNet) {
			const text = `${updatesPerSecond} updates/s · jitter ${Math.round(jitter)}ms · drawing ${Math.round(renderDelay)}ms behind`;
			if (text !== netText) netText = text;
		}
	}

	/** The arena as of `renderDelay` behind the newest server time, blended between the two snapshots around then. */
	function interpolated(now: number): Snapshot | undefined {
		const renderAt = now - clockOffset - renderDelay;
		const newest = snapshots[snapshots.length - 1];
		if (newest && renderAt > newest.at) return extrapolated(renderAt);
		for (let i = snapshots.length - 1; i > 0; i--) {
			const a = snapshots[i - 1];
			const b = snapshots[i];
			if (a.at > renderAt || renderAt > b.at) continue;
			// Different side lists (a shape change just started or ended): nothing sensible to blend.
			const sameSides =
				a.spans.length === b.spans.length && a.from.join() === b.from.join() && a.to.join() === b.to.join();
			if (!sameSides) return b;
			const k = (renderAt - a.at) / (b.at - a.at || 1);
			const jumped = Math.hypot(b.ball.x - a.ball.x, b.ball.y - a.ball.y) > TELEPORT_DISTANCE;
			const poses = new Map<string, PaddlePose>();
			for (const [id, pb] of b.poses) {
				const pa = a.poses.get(id);
				if (!pa) {
					poses.set(id, pb);
					continue;
				}
				poses.set(id, {
					...pb,
					offset: lerp(pa.offset, pb.offset, k),
					depth: lerp(pa.depth, pb.depth, k),
					angle: lerpAngle(pa.angle, pb.angle, k),
					along: pa.along !== undefined && pb.along !== undefined ? lerp(pa.along, pb.along, k) : pb.along
				});
			}
			return {
				at: renderAt,
				offset: lerp(a.offset, b.offset, k),
				spans: a.spans.map((s, j) => lerp(s, b.spans[j], k)),
				from: b.from,
				to: b.to,
				morphT: lerp(a.morphT, b.morphT, k),
				ball: jumped ? b.ball : { x: lerp(a.ball.x, b.ball.x, k), y: lerp(a.ball.y, b.ball.y, k) },
				poses,
				// Show the older snapshot's set of bubbles so one vanishes when the (delayed) ball actually
				// reaches it, but slide each toward its newer position (they move when the arena spins).
				bubbles: a.bubbles.map((ba) => {
					const bb = b.bubbles.find((x) => x.id === ba.id);
					return bb ? { ...ba, x: lerp(ba.x, bb.x, k), y: lerp(ba.y, bb.y, k) } : ba;
				}),
				// 0 means the spin just ended; don't blend from a big angle down to 0.
				spinAngle: b.spinAngle === 0 || a.spinAngle === 0 ? b.spinAngle : lerp(a.spinAngle, b.spinAngle, k),
				// Newest paint (so your strokes show up as soon as possible), sliding with the arena if it spins.
				paint: b.paint.map((pb) => {
					const pa = a.paint.find((x) => x.id === pb.id);
					if (!pa) return pb;
					return {
						...pb,
						a: { x: lerp(pa.a.x, pb.a.x, k), y: lerp(pa.a.y, pb.a.y, k) },
						b: { x: lerp(pa.b.x, pb.b.x, k), y: lerp(pa.b.y, pb.b.y, k) }
					};
				}),
				clock: lerp(a.clock, b.clock, k),
				// Extra balls slide between updates like the main one (and pop in where they split off).
				extraBalls: b.extraBalls.map((eb) => {
					const ea = a.extraBalls.find((x) => x.id === eb.id);
					if (!ea || Math.hypot(eb.x - ea.x, eb.y - ea.y) > TELEPORT_DISTANCE) return eb;
					return { ...eb, x: lerp(ea.x, eb.x, k), y: lerp(ea.y, eb.y, k) };
				}),
				wells: b.wells.map((wb) => {
					const wa = a.wells.find((x) => x.id === wb.id);
					if (!wa) return wb;
					return { ...wb, x: lerp(wa.x, wb.x, k), y: lerp(wa.y, wb.y, k), strength: lerp(wa.strength, wb.strength, k) };
				})
			};
		}
		return snapshots[0];
	}

	/**
	 * Updates are running late: keep balls gliding along their last direction for a moment rather
	 * than freezing, then hold. Everything else holds at the newest update.
	 */
	function extrapolated(renderAt: number): Snapshot | undefined {
		const b = snapshots[snapshots.length - 1];
		const a = snapshots[snapshots.length - 2];
		if (!a || b.at <= a.at) return b;
		const ahead = Math.min(renderAt - b.at, MAX_EXTRAPOLATE_MS);
		const glide = (pa: Point, pb: Point) => {
			if (Math.hypot(pb.x - pa.x, pb.y - pa.y) > TELEPORT_DISTANCE) return pb;
			const k = ahead / (b.at - a.at);
			return { x: pb.x + (pb.x - pa.x) * k, y: pb.y + (pb.y - pa.y) * k };
		};
		return {
			...b,
			ball: glide(a.ball, b.ball),
			extraBalls: b.extraBalls.map((eb) => {
				const ea = a.extraBalls.find((x) => x.id === eb.id);
				return ea ? { ...eb, ...glide(ea, eb) } : eb;
			})
		};
	}

	function viewOf(snap: Snapshot, mine?: PaddlePose): ArenaView<string> {
		return arenaView<string>({
			shape: { offset: snap.offset, spans: snap.spans },
			from: snap.from.map(decodeSide),
			to: snap.to.map(decodeSide),
			t: snap.morphT,
			tuning,
			pose: (id) => {
				const pose = snap.poses.get(id);
				return pose && id === me && mine ? { ...pose, ...mine } : pose;
			},
			cornerScale: (key) => room?.state.cornerScale.get(key) ?? 1
		});
	}

	// ─── Frame loop ───────────────────────────────────────────────────────────

	function frame(now: number) {
		rafId = requestAnimationFrame(frame);
		const dt = lastFrame ? Math.min(now - lastFrame, 50) / 1000 : 0;
		lastFrame = now;
		camera.size = size;
		if (!room || phase === 'lobby' || !canvas) return;

		adaptDelay(dt);
		const snap = interpolated(now);
		if (!snap) return;
		let view = viewOf(snap);

		// Controls always act as if your goal were on the left, even mid-spin when it isn't.
		let mine = goalIndex(view.to, me);
		if (mine < 0) mine = goalIndex(view.from, me);
		if (mine >= 0) camera.faceLeft(view.sides[mine]);
		else camera.rotation -= cameraSpin; // you're out: keep the last view, minus the spin added below

		const playing = mine >= 0 && phase === 'playing';
		const up = keys.has('arrowup') || keys.has('w');
		const down = keys.has('arrowdown') || keys.has('s');
		const input = playing ? camera.laneInput(view.sides[mine], up === down ? 0 : up ? -1 : 1) : 0;
		// Your goal is on the left, so right = out into the arena, left = back to your goal line.
		const left = keys.has('arrowleft') || keys.has('a');
		const right = keys.has('arrowright') || keys.has('d');
		const depthInput: LaneInput = playing && left !== right ? (right ? 1 : -1) : 0;
		// Q/E turn the paddle (counter-clockwise / clockwise on screen).
		const q = keys.has('q');
		const e = keys.has('e');
		const turnInput: LaneInput = playing && q !== e ? (e ? 1 : -1) : 0;

		// What you see: while the arena spins, hold the camera still so you watch it turn (your goal
		// included); once it stops, swing the camera back the shortest way so your goal is on the left.
		if (snap.spinAngle !== 0) {
			cameraSpin = snap.spinAngle;
		} else if (cameraSpin !== 0) {
			cameraSpin = Math.atan2(Math.sin(cameraSpin), Math.cos(cameraSpin)); // shortest way back
			cameraSpin = Math.abs(cameraSpin) < 0.002 ? 0 : cameraSpin * Math.exp(-dt * 4);
		}
		camera.rotation += cameraSpin;
		if (input !== sentInput.lane || depthInput !== sentInput.depth || turnInput !== sentInput.turn) {
			sentInput = { lane: input, depth: depthInput, turn: turnInput };
			room.send('input', sentInput);
		}

		// Predict your own paddle: move it now with the same speed and limits the server uses,
		// and ease back to the server's position whenever you're not pressing anything.
		const serverMine = snapshots[snapshots.length - 1]?.poses.get(me);
		if (mine >= 0 && serverMine) {
			const ease = Math.min(1, dt * 12);
			const step = tuning.paddleSpeed * dt;
			if (roaming) {
				// Free Roam: the engine's own movement rules, so you slide along limits exactly like the server.
				const ctx = roamContext(view.sides, view.to, mine, tuning, (v) => view.bumpers[v]);
				if (predicted?.along === undefined) predicted = { ...serverMine };
				if (input || depthInput || turnInput) {
					predicted = roamStep(ctx, predicted, {
						along: input * step,
						depth: depthInput * step,
						angle: turnInput * tuning.roamTurnSpeed * dt
					});
				} else if (serverMine.along !== undefined) {
					predicted = {
						...predicted,
						along: lerp(predicted.along ?? serverMine.along, serverMine.along, ease),
						depth: lerp(predicted.depth, serverMine.depth, ease),
						angle: lerpAngle(predicted.angle, serverMine.angle, ease)
					};
				}
			} else if (serverMine.along !== undefined) {
				predicted = { ...serverMine }; // gliding home after Free Roam: show where the server has it
			} else {
				// On the lane: predict sliding along the goal.
				const side = view.sides[mine];
				const kinds = view.to;
				const scale = (key: string) => room?.state.cornerScale.get(key) ?? 1;
				const ends = goalEnds(kinds, mine, (v) => bumperRadiusAt(kinds, v, tuning, scale));
				let offset = predicted && predicted.along === undefined ? predicted.offset : serverMine.offset;
				if (input !== 0) {
					const travel = paddleTravel(side, ends, serverMine, tuning);
					if (travel > 0) offset = Math.max(-1, Math.min(1, offset + (input * step) / travel));
				} else {
					offset = lerp(offset, serverMine.offset, ease);
				}
				predicted = { ...serverMine, offset };
			}
			view = viewOf(snap, predicted);
		}
		latestView = view;

		const ctx = prepareCanvas(canvas, size);
		if (!ctx) return;
		const state = room.state;

		// Bubbles grow in when they first appear; collect rings expand and fade.
		const live = new Set<number>();
		const bubbles = snap.bubbles.map((b) => {
			live.add(b.id);
			if (!bubbleSeen.has(b.id)) bubbleSeen.set(b.id, now);
			return {
				x: b.x,
				y: b.y,
				radius: state.bubbleRadius || DEFAULT_POWERUP_CONFIG.bubbleRadius,
				glyph: POWERUPS[b.kind]?.glyph ?? '?',
				rare: POWERUPS[b.kind]?.rare ?? false,
				grow: (now - bubbleSeen.get(b.id)!) / BUBBLE_GROW_MS
			};
		});
		for (const id of bubbleSeen.keys()) if (!live.has(id)) bubbleSeen.delete(id);
		pops = pops.filter((p) => now - p.start < POP_MS);
		const visiblePops = pops.filter((p) => now >= p.start);
		for (const p of visiblePops) p.progress = (now - p.start) / POP_MS;

		drawArena({
			ctx,
			camera,
			view,
			ball: snap.ball,
			ballLive: state.ballLive,
			color: (id) => playerColor(state.players.get(id)?.color ?? 0),
			label: (id) => {
				const p = state.players.get(id);
				if (!p) return '';
				return `${p.name}${id === me ? ' (you)' : ''} ${'♥'.repeat(Math.min(p.lives, 9))}`;
			},
			flashing: (id) => !!flash && flash.id === id && now < flash.until,
			bubbles,
			pops: visiblePops,
			extraBalls: snap.extraBalls,
			wells: snap.wells.map((w) => ({ ...w, color: playerColor(state.players.get(w.owner)?.color ?? 0) })),
			time: now,
			paint: snap.paint.map((seg) => ({
				a: seg.a,
				b: seg.b,
				color: playerColor(state.players.get(seg.owner)?.color ?? 0),
				alpha: Math.max(0, Math.min(1, (seg.expires - snap.clock) / PAINT.fade))
			})),
			paintRadius: PAINT.penRadius,
			paintArea:
				painting || placingWell ? powerupAreaPolygon(view.sides, view.to, tuning, DEFAULT_POWERUP_CONFIG, PAINT.penRadius) : undefined,
			paintPreview: painting && stroke.length > 1 ? { points: stroke, color: playerColor(state.players.get(me)?.color ?? 0) } : undefined
		});
	}

	// ─── Input & lobby actions ────────────────────────────────────────────────

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === ' ' && phase === 'playing') {
			e.preventDefault(); // don't scroll or click the focused button
			if (!e.repeat) room?.send('usePowerup');
			return;
		}
		const k = e.key.toLowerCase();
		if (['w', 's', 'a', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
			e.preventDefault();
			keys.add(k);
		}
	}

	function onKeyUp(e: KeyboardEvent) {
		keys.delete(e.key.toLowerCase());
	}

	const start = () => room?.send('start');

	// ─── Painting ─────────────────────────────────────────────────────────────

	/** Pointer position on the canvas → arena coordinates. */
	function pointerToWorld(e: PointerEvent): Point {
		const rect = canvas.getBoundingClientRect();
		return camera.toWorld({ x: ((e.clientX - rect.left) / rect.width) * size, y: ((e.clientY - rect.top) / rect.height) * size });
	}

	function onPointerDown(e: PointerEvent) {
		if (placingWell) {
			e.preventDefault();
			room?.send('placeWell', pointerToWorld(e));
			return;
		}
		if (!painting) return;
		e.preventDefault();
		canvas.setPointerCapture?.(e.pointerId);
		penDown = true;
		stroke = [];
		lastPaintSent = undefined;
		onPointerMove(e);
	}

	function onPointerMove(e: PointerEvent) {
		if (!painting || !penDown || !room) return;
		const p = pointerToWorld(e);
		if (lastPaintSent && Math.hypot(p.x - lastPaintSent.x, p.y - lastPaintSent.y) < 0.015) return;
		lastPaintSent = p;
		room.send('paint', p);
		// Preview only where paint can actually go; leaving the area lifts the pen, like on the server.
		const v = latestView;
		const allowed = !v || inPowerupArea(v.sides, v.to, tuning, DEFAULT_POWERUP_CONFIG, p, PAINT.penRadius);
		stroke = allowed && ink > 0 ? [...stroke, p] : [];
	}

	function endStroke() {
		if (penDown) room?.send('paint', null);
		penDown = false;
		lastPaintSent = undefined;
		// Leave the preview up briefly so it hands over smoothly to the server's paint.
		const done = stroke;
		setTimeout(() => {
			if (stroke === done) stroke = [];
		}, 250);
	}
	function togglePowerup(kind: PowerupKind) {
		const next = enabledPowerups.includes(kind) ? enabledPowerups.filter((k) => k !== kind) : [...enabledPowerups, kind];
		room?.send('setPowerups', next);
	}
	const addBot = () => room?.send('addBot');
	const removeBot = (id: string) => room?.send('removeBot', id);

	async function leave() {
		forget(data.code);
		await room?.leave();
		room = undefined;
		goto('/');
	}

	function copyCode() {
		navigator.clipboard?.writeText(data.code);
		showToast('Lobby code copied');
	}

	function fitCanvas(width = container?.clientWidth ?? 600) {
		const top = container?.getBoundingClientRect().top ?? 160;
		size = Math.max(240, Math.floor(Math.min(width, window.innerHeight - top - 16)));
	}

	onMount(async () => {
		try {
			room = await connect(data.code);
		} catch (err) {
			error = `Couldn't join lobby ${data.code}: ${(err as Error).message}`;
			return;
		}
		me = room.sessionId;
		status = '';
		room.onStateChange(onState);
		if (room.state?.players) onState(room.state);
		room.onMessage('event', onEvent);
		room.onDrop(() => (status = 'Connection lost. Reconnecting…'));
		room.onReconnect(() => (status = ''));
		room.onLeave((code) => {
			if (code > 1000) error = 'Disconnected from the game server.';
		});
		rafId = requestAnimationFrame(frame);
	});

	$: if (container) {
		resizeObserver?.disconnect();
		resizeObserver = new ResizeObserver(([entry]) => fitCanvas(entry.contentRect.width));
		resizeObserver.observe(container);
	}

	onDestroy(() => {
		if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId);
		resizeObserver?.disconnect();
		clearTimeout(toastTimer);
		room?.leave();
	});
</script>

<svelte:window on:keydown={onKeyDown} on:keyup={onKeyUp} on:blur={() => keys.clear()} on:resize={() => fitCanvas()} />

<main>
	<div class="topbar">
		<button class="leave" on:click={leave}>← Leave</button>
		<button class="code" on:click={copyCode} title="Copy lobby code">Lobby <strong>{data.code}</strong></button>
	</div>

	{#if error}
		<p class="error">{error}</p>
		<button on:click={leave}>Back to home</button>
	{:else if status}
		<p class="status">{status}</p>
	{:else if phase === 'lobby'}
		<section class="lobby">
			<h2>Lobby</h2>
			<p class="hint">Share code <strong>{data.code}</strong>. {lobby.length}/{maxPlayers} players.</p>
			<ul>
				{#each lobby as p (p.id)}
					<li>
						<span class="dot" style="background: {p.color}" />
						<span class="name">{p.name}</span>
						{#if p.isMe}<span class="tag">you</span>{/if}
						{#if p.isHost}<span class="tag">host</span>{/if}
						{#if p.bot}<span class="tag">bot</span>{/if}
						{#if p.bot && amHost}<button class="small" on:click={() => removeBot(p.id)}>Remove</button>{/if}
					</li>
				{/each}
			</ul>
			<fieldset class="powerups">
				<legend>Powerups{amHost ? '' : ' (host picks)'}</legend>
				{#each POWERUP_KINDS as kind}
					<label>
						<input
							type="checkbox"
							checked={enabledPowerups.includes(kind)}
							disabled={!amHost}
							on:change={() => togglePowerup(kind)}
						/>
						<span class="glyph small-glyph">{POWERUPS[kind].glyph}</span>
						{POWERUPS[kind].name}
					</label>
				{/each}
				{#if !enabledPowerups.length}<p class="hint">No powerups this match.</p>{/if}
			</fieldset>
			{#if amHost}
				<div class="actions">
					<button on:click={addBot} disabled={lobby.length >= maxPlayers}>+ Add bot</button>
					<button class="primary" on:click={start} disabled={lobby.length < 2}>Start match</button>
				</div>
				{#if lobby.length < 2}<p class="hint">You need at least 2 players. Add a bot to practice.</p>{/if}
			{:else}
				<p class="hint">Waiting for the host to start…</p>
			{/if}
		</section>
	{:else}
		{#if phase === 'playing'}<SpeedClock {rallyTime} {tuning} />{/if}
		<div class="arena" bind:this={container}>
			<canvas
				bind:this={canvas}
				class:painting={painting || placingWell}
				style="width: {size}px; height: {size}px"
				on:pointerdown={onPointerDown}
				on:pointermove={onPointerMove}
				on:pointerup={endStroke}
				on:pointercancel={endStroke}
				on:lostpointercapture={endStroke}
			/>
			{#if countdown || phase === 'finished' || toast}
				<div class="overlay">
					{#if phase === 'finished'}
						<p class="big">{winnerName} wins!</p>
						{#if amHost}
							<button class="primary" on:click={start}>Play again</button>
						{:else}
							<p>Waiting for the host to start a rematch…</p>
						{/if}
					{:else if countdown}
						<p class="big">{countdown}</p>
					{/if}
					{#if toast}<p class="toast">{toast}</p>{/if}
				</div>
			{/if}
		</div>
		{#if phase === 'playing'}
			<div class="powerbar">
				{#if placingWell}
					<div class="paintbar" title="Click inside the highlighted area">
						<span>◎ Gravity Well: click the arena to place it</span>
						<span class="secs">{placeSeconds}s</span>
					</div>
				{/if}
				{#if painting}
					<div class="paintbar" title="Drag on the arena to paint walls">
						<span>✎ Paint: drag on the arena</span>
						<span class="ink"><span class="fill" style="width: {Math.round(ink * 100)}%" /></span>
						<span class="secs">{paintSeconds}s</span>
					</div>
				{/if}
				<div class="held" class:ready={myPowerup}>
					{#if myPowerup}
						<span class="glyph">{POWERUPS[myPowerup].glyph}</span>
						<strong>{POWERUPS[myPowerup].name}</strong> · press <kbd>Space</kbd>
					{:else}
						No powerup. Hit the ball through a bubble to get one.
					{/if}
				</div>
				{#each activeEffects as e (e.id)}
					<div class="effect" style="border-color: {e.color}">
						{e.who}: {e.name} <span class="secs">{e.seconds}s</span>
					</div>
				{/each}
			</div>
		{/if}
		{#if showNet}<p class="net">{netText}</p>{/if}
		<p class="hint">
			Your goal is on the left. Move with <kbd>↑</kbd>/<kbd>↓</kbd> or <kbd>W</kbd>/<kbd>S</kbd>.
			{#if roaming}
				<strong class="roam">
					Free Roam: <kbd>←</kbd>/<kbd>→</kbd> (<kbd>A</kbd>/<kbd>D</kbd>) roam the arena, <kbd>Q</kbd>/<kbd>E</kbd> turn your paddle
				</strong>
			{/if}
		</p>
	{/if}
</main>

<style>
	main {
		font-family: 'Arial', sans-serif;
		color: var(--text-color);
		padding: 16px;
		max-width: 1100px;
		margin: 0 auto;
	}

	.topbar {
		display: flex;
		justify-content: space-between;
		margin-bottom: 12px;
	}

	button {
		padding: 8px 14px;
		border: none;
		border-radius: 4px;
		cursor: pointer;
		color: var(--text-color);
		background: #3a3f4b;
		font-size: 1rem;
	}

	button:hover:enabled {
		background: var(--button-hover-color);
	}

	button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	button.primary {
		background: var(--primary-color);
	}

	button.small {
		padding: 2px 8px;
		font-size: 0.8rem;
		margin-left: auto;
	}

	.code strong {
		letter-spacing: 0.15em;
		color: var(--tertiary-color);
	}

	.lobby {
		max-width: 420px;
		margin: 24px auto;
		text-align: center;
	}

	.lobby ul {
		list-style: none;
		padding: 0;
		margin: 16px 0;
		text-align: left;
	}

	.lobby li {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 4px;
		background: #1b1e24;
		margin-bottom: 6px;
	}

	.dot {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		flex: none;
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tag {
		font-size: 0.75rem;
		opacity: 0.7;
		border: 1px solid #555;
		border-radius: 3px;
		padding: 0 4px;
	}

	.powerups {
		text-align: left;
		border: 1px solid #3a3f4b;
		border-radius: 4px;
		margin: 0 0 16px;
		padding: 8px 12px;
	}

	.powerups label {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 3px 0;
	}

	.small-glyph {
		width: 1.2em;
		height: 1.2em;
		line-height: 1.2em;
		font-size: 0.85em;
	}

	.actions {
		display: flex;
		justify-content: center;
		gap: 10px;
	}

	.arena {
		position: relative;
		display: flex;
		justify-content: center;
	}

	canvas {
		display: block;
	}

	.overlay {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		pointer-events: none;
		text-align: center;
	}

	.overlay button {
		pointer-events: auto;
	}

	.overlay p {
		margin: 8px;
		font-size: 1.2rem;
		text-shadow: 0 2px 6px #000;
	}

	.overlay .big {
		font-size: 3.5rem;
		font-weight: bold;
	}

	.toast {
		background: rgba(0, 0, 0, 0.6);
		padding: 6px 12px;
		border-radius: 4px;
	}

	.powerbar {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 8px;
		margin-top: 10px;
	}

	canvas.painting {
		cursor: crosshair;
		touch-action: none;
	}

	.paintbar {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 6px 12px;
		border-radius: 4px;
		background: #1b1e24;
		border: 1px solid var(--tertiary-color);
		box-shadow: 0 0 10px rgba(195, 73, 252, 0.5);
	}

	.ink {
		position: relative;
		width: 140px;
		height: 10px;
		border-radius: 5px;
		background: #3a3f4b;
		overflow: hidden;
	}

	.ink .fill {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--tertiary-color);
		transition: width 0.1s linear;
	}

	.held,
	.effect {
		padding: 6px 12px;
		border-radius: 4px;
		background: #1b1e24;
		border: 1px solid #3a3f4b;
	}

	.held {
		opacity: 0.6;
	}

	.held.ready {
		opacity: 1;
		border-color: var(--tertiary-color);
		box-shadow: 0 0 10px rgba(195, 73, 252, 0.5);
	}

	.glyph {
		display: inline-block;
		width: 1.4em;
		height: 1.4em;
		line-height: 1.4em;
		text-align: center;
		border-radius: 50%;
		border: 2px solid var(--tertiary-color);
		margin-right: 6px;
		font-weight: bold;
	}

	.secs {
		opacity: 0.7;
		font-variant-numeric: tabular-nums;
	}

	.roam {
		display: block;
		margin-top: 4px;
		color: var(--tertiary-color);
		opacity: 1;
	}

	.net {
		text-align: center;
		font-family: monospace;
		font-size: 0.8rem;
		opacity: 0.7;
	}

	.hint,
	.status {
		text-align: center;
		opacity: 0.7;
	}

	kbd {
		border: 1px solid #666;
		border-radius: 3px;
		padding: 1px 5px;
		font-size: 0.85em;
	}

	.error {
		color: var(--secondary-color);
	}
</style>
