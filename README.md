# SUPER PONG

Real-time online multiplayer pong.

| Folder         | What                                                                                   |
| -------------- | -------------------------------------------------------------------------------------- |
| `frontend/`    | SvelteKit app: UI, canvas rendering, and REST routes (`/api/users`) backed by Postgres |
| `game-server/` | [Colyseus](https://colyseus.io) server: owns the game state and runs the physics       |

The game server runs the simulation at 60 Hz and sends state to clients 30 times a second. Clients only send
inputs (`up` / `down` / `stop`). They smooth the ball and the opponent's paddle between updates, and move
their own paddle immediately so it feels responsive.

## Running locally

Requires Node 22 (`nvm use`) and Docker (for Postgres).

```sh
npm run setup   # install all dependencies
npm run db      # start Postgres on localhost:5435
npm run dev     # frontend on http://localhost:5173, game server on ws://localhost:2567
```

Open two browser tabs and click **Find Game** in both. Or click **Create Lobby** in one tab and enter the code
in the other.

The game works without the database. Only saving users needs Postgres.

## Config

- `frontend`: `PUBLIC_GAME_SERVER_URL` (default `ws://<current host>:2567`), `DATABASE_URL`
  (default `postgres://admin:password@localhost:5435/superpong`)
- `game-server`: `PORT` (default `2567`). Gameplay tuning lives in `game-server/src/constants.ts`.
