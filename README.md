# SUPER PONG

Real-time online multiplayer pong.

An npm workspace with three packages:

| Folder         | What                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `engine/`      | `@superpong/engine`: arena geometry, shape changes and physics. Pure TypeScript, no DOM, with tests |
| `frontend/`    | SvelteKit app: UI, canvas rendering, and REST routes (`/api/users`) on Postgres                     |
| `game-server/` | [Colyseus](https://colyseus.io) server: lobbies, and runs matches with the engine                  |

The arena is an N-sided shape, one goal per player, with round bumpers between neighbouring goals. With two
players left it becomes a classic pong court.

The game server runs the engine at 60 Hz and sends a compact snapshot of the arena 30 times a second. Clients
only send paddle input. They smooth everything between snapshots, and move their own paddle immediately so it
feels responsive. Every player has 1 life by default (`LIVES` in `ArenaRoom.ts`): concede and your goal collapses. The last
player standing wins.

**Powerups** float in bubbles (up to half the players still in, rounded up) in the open middle of the arena (never in a player's zone or right in front of a
paddle). Send the ball through one and it goes to whoever touched the ball last; press **Space** to use it.
Each player holds one at a time. Current powerups: Shrink Opponents, Remove Barriers, Spin Arena (use it again
mid-spin to reverse it) and Free Roam (go anywhere except right in front of an enemy goal: ←/→ or A/D to roam,
Q/E to turn your paddle and aim) and Paint (drag on the arena to draw walls the ball bounces off, until your
ink bar runs out; you can only paint in the open middle where bubbles spawn), Grow Paddle, and the rare gold
Extra Ball (a second ball splits off the first and heads the opposite way), and Gravity Well (click to place a
point that bends the ball's path toward it without changing its speed or ever capturing it). The lobby host picks
which powerups can spawn. Powerups live in `engine/src/powerups.ts`; adding one is an entry in
`POWERUPS` plus its effect in `applyEffects`. Ideas still to build are in `powerup_ideas.md`.

## Running locally

Requires Node 22 (`nvm use`) and Docker (for Postgres).

```sh
npm install     # installs every package in the workspace
npm run db      # start Postgres on localhost:5435
npm run dev     # frontend on http://localhost:5173, game server on ws://localhost:2567
npm run dev:lan # same, but reachable from other devices on your network (http://<your-pc-ip>:5173)
npm test        # engine tests (geometry, shape changes, simulated matches)
npm run check   # type-check all three packages
```

Click **Create Lobby**, then **+ Add bot** a few times and **Start match** to play alone. To play with others,
share the lobby code (or have everyone click **Find Game**); the host starts the match once 2+ players are in.

The game works without the database. Only saving users needs Postgres.

## Config

- `frontend`: `PUBLIC_GAME_SERVER_URL` (default `ws://<current host>:2567`), `DATABASE_URL`
  (default `postgres://admin:password@localhost:5435/superpong`)
- `game-server`: `PORT` (default `2567`). Lives, max players and the start countdown are at the top of
  `game-server/src/rooms/ArenaRoom.ts`.
- Arena gameplay tuning (ball speed and size, paddle and bumper sizes, AI speed) is `DEFAULT_TUNING` in
  `engine/src/tuning.ts`. Each match carries its own copy, so powerups and game modes can change it per match.
