# Quantum Arcade: parent application spec

Status: draft, 2026-12-23

## 1. Summary

Quantum Arcade (`quantumarcade.win`) is the home for browser games built by our team. The parent application has two
parts:

1. **Home page:** a static site at `quantumarcade.win` that lists every game and links to it.
2. **Gateway:** the shared server setup that sends each game's subdomain to that game's containers.

Games are separate projects. Each has its own repo, containers and server code, and runs at
`<slug>.quantumarcade.win`. The parent never imports game code. The two sides meet only at the contract in section 5.

The first game will be Super Pong (SvelteKit frontend plus a Colyseus WebSocket server). It gets connected after the
parent works with a placeholder game.

## 2. Scope

**In v1**

- Home page with a card for each game, including live player counts
- A game list kept in the repo
- Gateway that routes HTTP and WebSocket traffic by subdomain
- A tiny placeholder game that proves the contract works
- The same gateway setup running locally and in production

**Not in v1**

- Accounts, profiles, friends, leaderboards or chat
- An admin UI, CMS or parent database
- Games from outside the team
- Payments or ads
- Running a game across several servers

## 3. Architecture

```
                         Cloudflare (DNS, HTTPS)
                    ┌─────────────┴──────────────┐
          quantumarcade.win            <slug>.quantumarcade.win
                    │                            │ Cloudflare Tunnel
            Cloudflare Pages          ┌──────────┴───────────┐
            (static home page)        │ Host: Docker         │
                                      │  cloudflared → Caddy │
                                      │     ├─ game A        │
                                      │     └─ game B        │
                                      └──────────────────────┘
```

| Decision | Choice | Why |
|---|---|---|
| Home page | SvelteKit + TypeScript, `adapter-static` | The team already uses Svelte, and the page needs no server |
| Home page hosting | Cloudflare Pages | Free, and stays up when the game host is down |
| Game addresses | One subdomain per game | Games keep their own root paths and browser storage |
| Routing | Caddy in Docker | Short config, and it proxies WebSockets without extra setup |
| Public access | Cloudflare Tunnel | No open router ports, and works the same from a PC or a cloud VM |
| Game host | Team PC for playtests, then an Oracle Always Free VM, then a paid VPS | Free to start; the setup moves without a redesign |

The tunnel adds a network hop. Measure lag during the first playtest. If it is a problem on the cloud VM, expose Caddy
directly on ports 80/443 and let it manage certificates. Games do not need to change.

## 4. Home page

### 4.1 Content

- Header with the Quantum Arcade name
- Grid of game cards: `live` games first, then `coming-soon`, newest first within each group
- Footer with a short credit line

Each card shows the thumbnail, title, one-line description, player range, supported controls and current status. The
whole card links to the game in the same tab. `coming-soon` cards are not links.

### 4.2 Game list

Games live in `src/lib/games.ts`. Adding a game to the home page means adding one entry and one thumbnail.

```ts
export interface Game {
	slug: string; // also the subdomain: lowercase letters, digits, hyphens
	title: string;
	description: string; // one line, up to 80 characters
	thumbnail: string; // file in static/games/, 16:9
	players: { min: number; max: number };
	controls: ('keyboard' | 'mouse' | 'touch' | 'gamepad')[];
	state: 'live' | 'coming-soon' | 'hidden';
	addedAt: string; // YYYY-MM-DD
}
```

The game URL is built from the slug and a base domain setting, so local builds can link to local games. These slugs are
reserved: `www`, `api`, `auth`, `admin`, `status`.

### 4.3 Live status

The browser asks each `live` game for its status (section 5.2) on page load, then every 30 seconds while the tab is
visible.

| Result | Card shows |
|---|---|
| Valid response, 1 or more players | "12 playing" |
| Valid response, 0 players | "Online" |
| Error, invalid response, or no answer in 3 seconds | "Offline" |

Cards render immediately without waiting for status. An "Offline" card still links to the game, because the status
check can fail when the game itself is fine.

### 4.4 Quality bar

- Works from 360 px wide phones up to desktop
- Fully usable by keyboard, with visible focus and alt text on thumbnails
- Game links work with JavaScript turned off
- Page title, description and social preview image are set

## 5. Game contract

Contract version: 1

Every game must meet these rules. They are the only requirements the parent places on a game. This is the master copy.
Each game's repo carries its own copy in its game spec, so when a rule changes here, raise the version and update those.

### 5.1 Packaging and routing

- Ships as one or more Docker images with its own Compose file.
- Builds for both `linux/amd64` and `linux/arm64`. Oracle's free VM is ARM.
- Joins the external Docker network `arcade`. Containers that receive public traffic have names starting with the slug,
  such as `superpong-web`.
- Publishes no ports to the host in production. Traffic arrives through Caddy.
- Serves everything, including WebSockets, from its own subdomain. By convention, WebSockets use `/ws`.
- Takes public URLs and secrets from environment variables.
- Sets a memory limit and `restart: unless-stopped`, so one game cannot take down the rest.

### 5.2 Status endpoint

`GET https://<slug>.quantumarcade.win/arcade/status`

```json
{ "players": 12 }
```

- `players` is the number of connected humans. Bots do not count.
- Responds without login and contains no personal data.
- Sends `Access-Control-Allow-Origin: *` so the home page can read it.
- Sends `Cache-Control: no-store`.

### 5.3 Player experience

- Has a visible link back to `https://quantumarcade.win`.
- Can be played as a guest.
- Shows a clear message when its server cannot be reached.

### 5.4 Data

- A game that needs a database gets its own database and its own login. It never reads another game's data.
- Databases are never reachable from the internet.
- No endpoint returns personal data, such as email addresses, to anyone but its owner.
- Games do not collect emails, phone numbers or real names. If shared accounts are added, they belong to the parent.

## 6. Gateway

Each game has one Caddy file. Super Pong's will look like this:

```
http://superpong.{$BASE_DOMAIN} {
	handle_path /ws/* {
		reverse_proxy superpong-game:2567
	}
	handle {
		reverse_proxy superpong-web:3000
	}
}
```

`handle_path` removes `/ws` before passing the request on. Caddy uses plain HTTP here because Cloudflare provides HTTPS.

- `BASE_DOMAIN` is `quantumarcade.win` in production and `localhost` in development. Browsers resolve
  `superpong.localhost` to the local machine.
- The tunnel sends `*.quantumarcade.win` to Caddy. Unknown subdomains get a 404 page that links home.
- `www.quantumarcade.win` redirects to `quantumarcade.win`.
- The tunnel token lives in an uncommitted `.env` file. `.env.example` lists every variable.

## 7. Repo layout

```
quantumarcade/
  src/
    lib/games.ts           game list
    lib/status.ts          status polling
    lib/GameCard.svelte
    routes/+page.svelte    home page
  static/games/            thumbnails
  gateway/
    compose.yml            Caddy
    compose.prod.yml       adds cloudflared
    Caddyfile              imports games/*.caddy
    games/                 one file per game
    .env.example
  example-game/            placeholder that follows the contract
  docs/adding-a-game.md    checklist
```

`example-game` is one page and a small Node server with a status endpoint and a WebSocket echo at `/ws`. It is the
reference for new games and stays `hidden` in production.

## 8. Deployment

- **Home page:** Cloudflare Pages builds and deploys on every push to the main branch. Pull requests get preview URLs.
- **Gateway:** on the host, pull the repo and run Compose. Automate this only once it becomes a chore.
- **Games:** each game deploys from its own repo. Deploying one must not restart the gateway or other games.
- **Checks on every pull request:** type-check, build, and a test that slugs are valid, unique and not reserved, and
  that every thumbnail exists.
- **Backups:** once any game stores data worth keeping, back it up daily to somewhere other than the game host. Oracle
  can reclaim free servers.

## 9. Milestones

### M1: Home page, running locally

- [ ] Home page meets section 4, with sample entries for all three states
- [ ] Status shows correctly for a game that is up, empty, down and slow
- [ ] Pull request checks pass

### M2: Gateway and example game, running locally

- [ ] One documented command starts the gateway, and another starts the example game
- [ ] `http://example-game.localhost` loads, and its WebSocket echo works through Caddy
- [ ] The home page shows its live player count
- [ ] Stopping the example game leaves the gateway running and shows "Offline"

### M3: Public

- [ ] `quantumarcade.win` uses Cloudflare DNS and serves the home page over HTTPS
- [ ] The example game works at its public subdomain from outside our network, including WebSockets
- [ ] The host has no publicly open ports for the gateway, games or databases

### M4: Super Pong

This work happens mostly in the Super Pong repo.

- [ ] Remove the public `/api/users` route that returns users' contact details
- [ ] Switch to `adapter-node` and add Docker images
- [ ] Confirm Colyseus works behind `/ws`
- [ ] Add the status endpoint and the link home
- [ ] Hold a playtest with people outside our network, and record the lag

## 10. Later: shared accounts

Build this when at least two games would use it. The expected design is login on the parent domain, with a secure,
HTTP-only cookie shared across `*.quantumarcade.win`. Games verify it and store only a user ID.

Every subdomain would receive that cookie, so only games we trust can live on this domain. This is why outside games are
out of scope.

## 11. Open questions

None of these block M1.

| Question | Default if nobody decides |
|---|---|
| What is the visual style? | Dark arcade look with neon accents; thumbnails carry the color |
| Where are most players? This sets the server region, and Oracle's home region is hard to change later | Decide before creating the Oracle account |
| Who owns the Cloudflare, Oracle and domain accounts? | One owner, with at least one other teammate given admin access |
| Do we want visitor analytics? | None in v1 |
