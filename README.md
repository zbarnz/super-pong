# SUPER PONG

Real-time online multiplayer pong.

An npm workspace with three packages:

| Folder         | What                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `engine/`      | `@superpong/engine`: arena geometry, shape changes and physics. Pure TypeScript, no DOM, with tests |
| `frontend/`    | SvelteKit app: UI, canvas rendering, the test arena, and REST routes (`/api/users`) on Postgres     |
| `game-server/` | [Colyseus](https://colyseus.io) server: owns the game state and runs the physics                    |

The arena is an N-sided shape, one goal per player, with round bumpers between neighbouring goals. With two
players left it becomes a classic pong court. Try it at `/arena` (you're P1, move with ↑/↓).

The game server runs the simulation at 60 Hz and sends state to clients 30 times a second. Clients only send
inputs (`up` / `down` / `stop`). They smooth the ball and the opponent's paddle between updates, and move
their own paddle immediately so it feels responsive.

## Running locally

Requires Node 22 (`nvm use`) and Docker (for Postgres).

```sh
npm install     # installs every package in the workspace
npm run db      # start Postgres on localhost:5435
npm run dev     # frontend on http://localhost:5173, game server on ws://localhost:2567
npm test        # engine tests (geometry, shape changes, simulated matches)
npm run check   # type-check all three packages
```

Open two browser tabs and click **Find Game** in both. Or click **Create Lobby** in one tab and enter the code
in the other.

The game works without the database. Only saving users needs Postgres.

## Config

- `frontend`: `PUBLIC_GAME_SERVER_URL` (default `ws://<current host>:2567`), `DATABASE_URL`
  (default `postgres://admin:password@localhost:5435/superpong`)
- `game-server`: `PORT` (default `2567`). Its rectangle-only physics in `game-server/src/constants.ts` is being replaced
  by the engine.
- Arena gameplay tuning (ball speed and size, paddle and bumper sizes, AI speed) is `DEFAULT_TUNING` in
  `engine/src/tuning.ts`. Each match carries its own copy, so powerups and game modes can change it per match.
