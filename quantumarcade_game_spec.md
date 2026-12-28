# Quantum Arcade: game spec

Contract version: 1 (2026-12-23)

Copy this file into each new game's repo and fill in section 1. Sections 2 to 6 are the same for every game.

Quantum Arcade (`quantumarcade.win`) is a site that hosts browser games made by our team. Each game is its own project,
with its own repo, containers and server code, and runs at `<slug>.quantumarcade.win`. The home page and the gateway
that routes traffic to games live in the separate `quantumarcade` repo. That repo holds the master copy of the contract
in section 2; if the two differ, it wins.

## 1. This game

| | |
|---|---|
| **Title** | |
| **Slug** (also the subdomain) | lowercase letters, digits, hyphens |
| **Description** (up to 80 characters) | |
| **How you play and win** | |
| **Players** (min and max) | |
| **Multiplayer type** | none / turn-based / real-time |
| **Controls** | keyboard / mouse / touch / gamepad |
| **Bots?** | |
| **What must be saved between visits?** | nothing, if possible |
| **Differences from the default stack, and why** | |

**First playable version:** list the smallest set of features that is fun to play.

**Not in the first version:** list what is deliberately left out.

## 2. Contract (required)

### 2.1 Packaging and routing

- Ship one or more Docker images with a Compose file.
- Build for both `linux/amd64` and `linux/arm64`.
- Join the external Docker network `arcade`. Containers that receive public traffic have names starting with the slug,
  such as `mygame-web`.
- Publish no ports to the host in production. Traffic arrives through the gateway.
- Serve everything from the game's own subdomain. By convention, WebSockets use `/ws`; the gateway removes `/ws` before
  passing the request on.
- Take public URLs and secrets from environment variables. List them in `.env.example`, and never commit `.env`.
- Set a memory limit and `restart: unless-stopped`.

### 2.2 Status endpoint

`GET /arcade/status` returns:

```json
{ "players": 12 }
```

- `players` is the number of connected humans. Bots do not count. A single-player game with no server returns `0`.
- It needs no login and contains no personal data.
- Send the headers `Access-Control-Allow-Origin: *` and `Cache-Control: no-store`.
- Answer well within 3 seconds, or the home page shows the game as offline.

### 2.3 Player experience

- Show a visible link back to `https://quantumarcade.win`.
- Let people play as guests.
- Show a clear message when the server cannot be reached.

### 2.4 Data

- If the game needs a database, it gets its own database and login. It never reads another game's data.
- The database is never reachable from the internet.
- No endpoint returns personal data to anyone but its owner.
- Do not collect emails, phone numbers or real names. If shared accounts are added, they will belong to the parent site.

## 3. Default stack

Use this unless the game has a reason not to. Record any differences in section 1.

| Part | Default | When to choose something else |
|---|---|---|
| Language | TypeScript | The game needs an engine or library from another language |
| Menus and lobbies | SvelteKit, current version, `adapter-node` | No server-side needs: use `adapter-static` |
| 2D rendering | Canvas | Many sprites or heavy effects: PixiJS. 3D: Three.js |
| Real-time multiplayer | Colyseus | Turn-based: Colyseus still works, but a simpler server may do. Single-player: no game server |
| Database | None | Data must survive a restart: Postgres |

Rendering, physics, tick rate and art style are up to each game.

## 4. Structure

An npm workspace with three packages:

```
<slug>/
  engine/        game rules: plain TypeScript, no browser or network code, with tests
  frontend/      menus, lobby and rendering
  game-server/   rooms and connections; runs matches using the engine
  compose.yml
  .env.example
```

A game without multiplayer drops `game-server/` and runs the engine in the browser.

**Keep the rules in the engine.** Both the server and the browser can then use them, and tests can play whole matches
without a browser. Pass in randomness and time instead of reading them inside the engine, so tests are repeatable.

## 5. Multiplayer rules

- **The server decides what happens.** Clients send inputs, never results such as scores or positions.
- **Check every message.** Ignore anything malformed, out of range or sent at the wrong time.
- **Hide lag.** Smooth movement between server updates, and show the player's own actions immediately.
- **Handle dropped connections.** Hold a player's seat for a short time and let them rejoin after a refresh.
- **Limit rooms.** Set a maximum number of players, and close empty rooms.
- **Expect restarts.** Matches live in memory, so a deploy ends them. Tell players when this happens.

### Sharing code between games

Lobbies, room codes, name entry and reconnecting are likely to repeat. For the second game, copy what you need from
Super Pong. Once two or more games show what is really the same, move that into a shared package.

## 6. Launch checklist

**In the game's repo**

- [ ] Section 1 is filled in
- [ ] Engine tests and type checks pass
- [ ] Images build for both processor types
- [ ] The game runs behind the local gateway at `http://<slug>.localhost`, including WebSockets
- [ ] The status endpoint counts humans correctly
- [ ] Refreshing mid-match puts the player back in the match
- [ ] Stopping the game server shows a clear message in the browser
- [ ] A load test with bots gives a rough limit for simultaneous matches

**In the `quantumarcade` repo**

- [ ] Add the game's route file in `gateway/games/`
- [ ] Add the 16:9 thumbnail and an entry in `src/lib/games.ts`, set to `hidden`

**Going live**

- [ ] The game works at its public address from outside our network
- [ ] Hold a playtest and record the lag
- [ ] If the game stores data, daily backups go somewhere other than the game host
- [ ] Change the entry to `live`
