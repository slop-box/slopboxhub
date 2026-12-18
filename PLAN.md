# Slop Box: Plan

Slop Box is a hub for party games built by friends, served from one domain on the Unraid server. Each game is its own container on its own subdomain; a small hub repo ties them together.

## Where things stand

QuickPic and DebateBros are already built alike:

| | QuickPic | DebateBros |
|---|---|---|
| Server | Plain Node `http` | Plain Node `http` + `ws` |
| Pages | `/` phones, `/tv` TV, `/draw` tablet | `/` phones, `/tv` TV |
| Realtime | Server-sent events (`/events`) + `POST /action` | WebSocket at `/ws` |
| Port | 3000 | 3001 |
| Deploy | Push to `main` → GitHub Actions → GHCR → Watchtower | Same, plus bot tests first (private image) |

Both use root paths (`/style.css`, `/ws`, `/action`, `/qr`, `/assets/...`), so each game gets a **subdomain** (`quickpic.<domain>`), not a sub-path. No game needs code changes.

## Target setup

```
                         <domain>             → hub: landing page, party gate, deploy hook
 phones / TV ──HTTPS──▶  quickpic.<domain>    → quickpic container
 (browser)    Cloudflare debatebros.<domain>  → debatebros container
              Tunnel     <game>.<domain>      → ...
                                │
                         Caddy on Unraid (routes by hostname, checks the party gate)
                                │
                         Your existing Watchtower: pulls ghcr.io/slop-box/<game>:latest
                         on its normal schedule (skipped while games are open),
                         or right away when a dev triggers a deploy
```

- **GitHub org `slop-box`**: one repo per game, owned by its maker, plus the hub repo `slop-box/slopboxhub`.
- **Hub repo**: compose file, Caddy config, landing page and gate, `games.json`, the game contract, the shared CI workflow.
- **Game contract**: the rules a game follows to plug in.
- **One name per game.** The **id** (lowercase letters and digits, no hyphens) is also its subdomain, image, compose service and data volume (`<id>-data`). No mapping table.

---

## Step 0: Make the open decisions

- [x] **Exposure.** The existing **Cloudflare Tunnel**. No router ports; Cloudflare handles TLS.
- [x] **Routing.** One wildcard `*.<domain>` → **Caddy** (plain HTTP) → games. Routes live in the hub repo, so adding a game is a pull request. The party gate (Step 8) needs this: tunnel hostnames pointing straight at a container would bypass it.
- [x] **Hostnames.** `<id>.<domain>`, one level deep. Cloudflare's free certificate covers `*.<domain>` but not `*.games.<domain>`.
- [x] **Public or gated.** Guests never log in. One admin login opens every game for 4 hours, plus a 1-hour grace period for devices already playing (Step 8).
- [x] **Image visibility.** Public, so Unraid and Watchtower pull without login. Repos can be private.
- [x] **Org name.** `slop-box`.
- [x] **Running the stack.** The **Compose Manager** plugin, with the hub's `docker-compose.yml` as the source of truth.
- [x] **Updates.** The existing Watchtower and schedule. It skips Slop Box games while open (window plus grace hour) and catches up later. Manual deploys are built but **off** (decided 2026-11-20), so no deploy tokens are needed; the server owner updates games from the server instead (Step 11).
- [x] **Hub merge rights.** The hub repo is **public**. Friends have Write access and open pull requests; only you approve merges to `main` (branch protection + `CODEOWNERS`). Each friend pushes to their own game repo with no approval.

## Step 1: Create the GitHub org and move the existing games

> **Status (2026-11-19):** Transferring QuickPic. **QuickPic only for now:** don't touch the DebateBros repo, and keep it out of `games.json`, the compose file and the Caddyfile. Until it moves, it publishes to `ghcr.io/hyrumrichardson/debatebros` and its Unraid container stays as is.

1. [ ] Create a free GitHub org named `slop-box`.
2. [ ] Transfer `hyrumrichardson/QuickPic` and `hyrumrichardson/DebateBros` into it. GitHub redirects old URLs, but update remotes anyway: `git remote set-url origin https://github.com/slop-box/<Repo>.git`.
3. [ ] Change the image name from `ghcr.io/hyrumrichardson/<game>` to `ghcr.io/slop-box/<game>`:
   - QuickPic: `.github/workflows/docker.yml`, `docker-compose.yml`, `README.md`, `DEPLOY.md`
   - DebateBros: `.github/workflows/publish.yml`, `unraid/my-debate-bros.xml`, `unraid/*.md`, `README.md`, `CLAUDE.md`
4. [ ] In **Org settings → Packages**, let members publish and allow public packages. After each game's first publish, set its package to **Public**. DebateBros's image is private today.
5. [ ] Push to `main` in each repo and check the images appear under the org's Packages. Delete the old personal-account images once Unraid pulls from the org.

**Done when:** both images publish under `ghcr.io/slop-box/`.

## Step 2: Create the hub repo

Turn this folder into the **public** repo `slop-box/slopboxhub`. No secrets ever: they live in the server's `.env` and org secrets. Public gives free-org branch protection and lets every game call its shared workflow.

```
SlopBox/
├── PLAN.md
├── README.md                # what Slop Box is, how to play, how to add a game
├── GAME_CONTRACT.md         # rules a game must follow (Step 3)
├── CONTRIBUTING.md          # how friends get access, make a game, get it listed, and deploy it
├── .github/CODEOWNERS       # "* @hyrumrichardson": every change needs your review
├── .gitignore               # includes .env
├── games.json               # the list of games, read by the landing page
├── docker-compose.yml       # Caddy + hub + every game (your existing Watchtower updates them)
├── proxy/Caddyfile          # one route per game, plus the gate
├── hub/                     # landing page + party gate (small Node server, no build step)
└── .github/workflows/
    └── publish-game.yml     # reusable workflow every game calls (Step 4)
```

Example `games.json` entry (the `id` is the subdomain):

```json
{
  "id": "quickpic",
  "name": "QuickPic",
  "players": "4–12",
  "tags": ["tv-required", "phones-1-2", "tablet"],
  "blurb": "Draw blind. Your team shouts guesses at the TV.",
  "repo": "https://github.com/slop-box/QuickPic"
}
```

**Done when:** the repo exists with these files, even as stubs.

> **Status (2026-11-19):** Written and staged locally: README, contract, contributing guide, `games.json`, compose file, Caddyfile, `.env.example`, `CODEOWNERS`, placeholder landing page. The compose file and Caddyfile pass `docker compose config` and `caddy validate`. `publish-game.yml` comes in Step 4. Next: create the GitHub repo, commit and push.

## Step 3: Write the game contract

`GAME_CONTRACT.md` sets the rules. Each is already true of QuickPic, DebateBros or both:

1. **One id.** Lowercase letters and digits, no hyphens. It's the subdomain, image, compose service and data volume.
2. **One container**, built from a Dockerfile in the game's repo.
3. **Listens on `$PORT`.** Any default; Caddy reaches containers by name on a shared network, not host ports.
4. **Routes:** players start at `/`. A TV is optional; games that use one put it at `/tv` and tag themselves `tv-required` or `tv-optional`. Other device pages are allowed (QuickPic's `/draw`).
5. **`GET /healthz`** returns `200` when ready. The Dockerfile `HEALTHCHECK` uses it.
6. **Works behind HTTPS and a proxy:**
   - Build URLs from `location.origin`, never a hard-coded host or port.
   - Use `wss://` on `https:` (`location.protocol === 'https:' ? 'wss://' : 'ws://'`).
   - Join QR codes use `PUBLIC_URL` if set, otherwise `location.origin`.
7. **Runs as non-root.** Saved data goes only in `/app/data`.
8. **Watchtower label in the final stage:** `LABEL com.centurylinklabs.watchtower.enable="true"`. The image also needs `sh` and Node 18+, because the update-lock hook (Step 11) runs `node -e "fetch(...)"` inside it.
9. **Runs standalone with `npm start`**, no hub needed.
10. **Admin and debug features stay behind an env var** (like QuickPic's `ADMIN_PASSWORD`); the game is on the public internet.
11. **Original content only:** no names, characters, art, music or layouts copied from existing games.

## Step 4: Write the shared CI workflow

The QuickPic and DebateBros workflows are nearly identical. Move the shared part into `slop-box/slopboxhub/.github/workflows/publish-game.yml` as a reusable workflow (`on: workflow_call`):

- **Inputs:** `id` (e.g. `quickpic`); `test-command` (optional, e.g. `npm test`); `deploy` (boolean, default `false`).
- **Steps:**
  1. Checkout, then run the test command if given.
  2. Build with buildx and push `:latest` and `:sha-<commit>`, using the GHA cache.
  3. If `deploy`, call the deploy hook (Step 11) for this game only.
- **Build arg:** `GIT_SHA`, so games can show their version.

Each game's workflow shrinks to:

```yaml
name: Publish
on:
  push: { branches: [main] }          # publishes; the server picks it up on Watchtower's next run
  workflow_dispatch:                  # "Run workflow" button in the Actions tab
    inputs:
      deploy: { type: boolean, default: true, description: Deploy to the server now }
permissions: { contents: read, packages: write }
jobs:
  publish:
    uses: slop-box/slopboxhub/.github/workflows/publish-game.yml@main
    with:
      id: debatebros
      test-command: npm ci && npm test && node test/bots.js 6 && node test/bots.js 2
      deploy: ${{ inputs.deploy == true }}
    secrets: inherit
```

- [x] Write `publish-game.yml`. It also publishes `:sha-<full commit>` (used by rollbacks) and validates the id.
- [x] Switch QuickPic to it (`publish.yml`, renamed from `docker.yml`).
- [ ] Switch DebateBros when it moves, with `test-command: npm ci && npm test && node test/bots.js 6 && node test/bots.js 2`.

> **Status (2026-11-19):** Both workflows pass actionlint. **Push the hub first:** QuickPic's workflow calls `slopboxhub/...@main` and fails until it exists. Until deploy secrets exist (Step 11), **Deploy now** only warns; the image still publishes.

**Done when:** a push to either game publishes through the shared workflow.

## Step 5: Set up the domain, DNS and proxy on Unraid

1. [ ] Slop Box has **its own Cloudflare Tunnel**, whose connector runs in the hub stack as `cloudflared` (`CLOUDFLARE_TUNNEL_TOKEN` in `.env`), on the `slopbox` network with Caddy and the games. Caddy also publishes `SLOPBOX_HTTP_PORT` (default 8480) for home-network testing only.
2. [ ] Add tunnel hostnames `<domain>` and `*.<domain>`, both → `http://caddy:80`. Check the `*` CNAME exists. Other services' specific DNS records still beat the wildcard.
3. [ ] Caddy: one route per game, plus the hub at the bare domain, plain HTTP:
   ```
   {
     auto_https off
   }
   http://<domain>             { reverse_proxy hub:8080 }
   http://quickpic.<domain>    { reverse_proxy quickpic:3000 }
   http://debatebros.<domain>  { reverse_proxy debatebros:3001 }
   ```
   WebSockets and SSE pass through with no extra settings. Step 8 adds the gate.
4. [ ] Check each game's links and QR codes are `https://` (the browser is on HTTPS though containers see HTTP). Both games use `location.origin`, so this should work. Set `PUBLIC_URL` for any game whose server builds absolute URLs.
5. [ ] Turn off Cloudflare's **Rocket Loader** and HTML minification, which rewrite game scripts. Check QuickPic's SSE reaches the TV without delay.
6. [ ] Clone the hub onto the server (e.g. `/mnt/user/appdata/slopbox/hub`) and add it as a **Compose Manager** stack. Secrets (`SLOPBOX_ADMIN_PASSWORD`, `SLOPBOX_GATE_SECRET`, `SLOPBOX_DEPLOY_TOKEN`, `WATCHTOWER_API_TOKEN`) go in an uncommitted `.env` beside it.

**Done when:** `https://<domain>` loads on mobile data, not just home Wi-Fi.

> **Status (2026-11-19):** Done for QuickPic. Slop Box's tunnel connector runs in the `slopboxhub` stack.

## Step 6: Bring QuickPic and DebateBros onto the hub

For each game:

1. [ ] Add `/healthz` and point the `HEALTHCHECK` at it (DebateBros uses `/config.json`).
2. [ ] Add `LABEL com.centurylinklabs.watchtower.enable="true"` to the Dockerfile. QuickPic sets it only in compose, DebateBros only in its Unraid template.
3. [ ] Add the game to the hub's `docker-compose.yml`:
   - service name = id, on the `slopbox` network
   - no host `ports:`
   - the Watchtower enable and update-lock labels (Step 11)
   - if it saves data, a named volume `<id>-data` at `/app/data` (also under top-level `volumes:`)
4. [ ] Add it to `games.json` and the Caddyfile.
5. [ ] Remove the old standalone container on port 3000/3001.
6. [ ] **Test a real game over HTTPS** (TV on `https://<id>.<domain>/tv`, phones by QR):
   - The QR code shows the `https://` subdomain, not a LAN IP.
   - Realtime works (WebSocket for DebateBros, SSE for QuickPic).
   - Phones reconnect after locking.

**Done when:** a full game of each runs on the TV through the public URLs.

> **Status (2026-11-19), QuickPic:** Items 1–2 done; 3–4 were already in the hub. No data volume needed. Left: remove the old container, play a full game on the public URL.

## Step 7: Build the landing page

- [ ] A page at `<domain>` that reads `games.json` and shows a card per game (name, players, TV need, blurb), linking to `https://<id>.<domain>`.
- [ ] Readable on phones and on a TV browser with a remote (arrows plus OK).
- [ ] TV games get a "TV" link straight to `/tv`, so the TV only needs one bookmark. Others get "Play".
- [ ] Served from a small Node container (`hub`), built by the shared workflow, which also runs the gate (Step 8).
- [ ] Always reachable; shows whether games are open and time left.

**Done when:** the TV can open `<domain>`, pick a game and land on its TV page.

> **Status (2026-11-19):** Built and tested locally.
> - **`hub/`:** plain Node server on 8080 with `/healthz`, the page, styles and remote navigation.
> - **`games.json`:** read from the clone (`GAMES_FILE`), so `git pull` updates it without a new image.
> - **Publishing:** the hub's `publish.yml` builds `ghcr.io/slop-box/hub` via the shared workflow (new `dockerfile` input).
> - **Caddy:** mounts `proxy/`, so a pulled Caddyfile can be reloaded.
> - **Not yet:** open/closed status, which waits for Step 8.

## Step 8: Add the party gate

Games are closed until an admin opens them. One login opens every game for everyone for 4 hours. Guests never see a login. Caddy does the check, so games need no code.

**Gate routes (in the `hub` container):**

| Route | Job |
|---|---|
| `<domain>/admin` | Password form (`SLOPBOX_ADMIN_PASSWORD`). Logging in sets `openUntil = now + 4h`. Then **Extend 1 hour** or **Close now**. `openUntil` is saved in `/app/data`, so restarts don't close games. |
| `/check` | Caddy calls it for every game request. `200` lets it through; otherwise a redirect to `/closed`. |
| `<domain>/pass` | Gives the device a pass cookie and sends it on (see grace period below). |
| `<domain>/closed` | "Slop Box is closed. Ask the host to open it." Links to `/admin`. |

**Caddy:** every game route imports one snippet:

```
(gate) {
  forward_auth hub:8080 {
    uri /check
  }
}

http://quickpic.<domain> {
  import gate
  reverse_proxy quickpic:3000
}
```

On a non-2xx from `/check`, Caddy returns that response (the redirect) and never reaches the game.

**Grace period, so rounds aren't cut off:**

- While open, `/check` sends devices without a pass to `<domain>/pass?next=<url>`, which sets a signed `slopbox_pass` cookie on `Domain=<domain>` (all subdomains) and redirects back. On a QR scan the guest won't notice.
- After the window, new devices get the closed page. Devices with a pass from that window keep working **1 more hour**.
- The cookie only names the window; the server checks it against the current `openUntil`, so **Extend** covers existing devices and **Close now** shuts everyone out at once.

**Update lock:** while open, grace hour included, Watchtower skips Slop Box games (Step 11).

**Security:**

- [ ] At most 5 login attempts per minute per IP (real IP from `CF-Connecting-IP`).
- [ ] Sign cookies with `SLOPBOX_GATE_SECRET`. The admin session cookie is separate from the pass cookie.
- [ ] Games publish no host ports, so the only way in is tunnel → Caddy. A game with `ports:` would be reachable on the home network without the gate.

**Done when:**

- [ ] On mobile data with games closed, every game subdomain shows the closed page.
- [ ] After login, scanning a QR code joins with no extra prompts, and WebSocket (DebateBros) and SSE (QuickPic) work through the gate.
- [ ] After the window, an earlier phone keeps playing and a new phone gets the closed page.
- [ ] **Close now** blocks both.

> **Status (2026-11-19):** Built in `hub/gate.js` and `hub/server.js`; `node hub/test.js` passes, and the hub's Publish runs it before every build.
> - **Background requests** (live updates, actions, WebSockets) without a pass get through while open, so games don't break mid-round; `403` when closed.
> - **Page loads** without a pass go to `/pass` (open) or `/closed` (closed).
> - **The closed page** polls every 10 seconds and lets the guest in once games open.
> - **Gate state** lives in a named volume (`hub-data`), since an appdata folder would be root-owned.
> - **The landing page** shows open (with time left), closing, or closed.
> - **Caddy:** QuickPic's route has `import gate`.
> - **Left:** the on-device checks above.

## Step 9: Make a game template repo

Create `slop-box/game-template`, marked as a **template repository**, containing:

- [ ] A minimal Node server that follows the contract: `$PORT`, `/`, an optional `/tv` (easy to delete), `/healthz`, WebSocket, room code, QR join and reconnect
- [ ] A Dockerfile with the non-root user, `/app/data`, Watchtower label and healthcheck
- [ ] The short workflow calling `publish-game.yml`, with **Deploy now**
- [ ] The id as one placeholder (`GAME_ID`) in the workflow, `package.json` and README, which sets the image name and address
- [ ] Ready-to-paste hub snippets filled in from the id: `games.json` entry, compose service (network, Watchtower and update-lock labels, data mount), Caddy route (`import gate`)
- [ ] A README checklist: choose the id, `npm start`, open `/` (and `/tv`), push, open the hub pull request

Wait for a third game before pulling shared code (QR, rooms, reconnect) into a package. Copying from the template is fine until then.

**Done when:** a friend can click "Use this template", set the id, push and get a published image.

> **Status (2026-11-19):** Built at `c:\git-repos\game-template` and staged.
> - **Demo game:** a buzzer. Phones join and buzz; the TV shows the QR code, players and winner. No dependencies; SSE plus `POST /action`, like QuickPic. One game per server, no room codes.
> - **Players** keep a secret key on their phone; others see only a short derived id, so nobody can buzz as someone else.
> - **`npm run set-id -- <id>`** replaces `my-game` everywhere and rejects invalid or taken ids.
> - **`npm test`** plays a short game against a real server; the workflow runs it.
> - **The template's workflow** skips publishing in `slop-box/game-template` itself.
> - **QR codes** use QuickPic's `qr.js`.
> - **Left:** create and push the repo, tick **Template repository**.

## Step 10: Onboard friends

- [ ] Invite friends to the org and turn on **Org settings → Member privileges → Repository creation**. Each friend is admin of their game repo and pushes without approval.
- [ ] Give friends **Write** on the hub repo, so they can push branches and open pull requests.
- [ ] Protect the hub's `main` with a repo ruleset (**Settings → Rules → Rulesets**; org rulesets need a paid plan). Require a pull request, 1 approval and code-owner review; block force pushes. Add yourself to the bypass list, since GitHub won't let you approve your own pull request and you're the only code owner.
- [ ] Each game repo sets its own rules.
- [ ] Once **Hub checks** has run, add it under **Require status checks to pass**. It's `.github/workflows/check.yml`: `scripts/check-config.js`, `caddy validate`, the hub tests and a public image for every game, on every pull request.
- [ ] Write `CONTRIBUTING.md` with the flow:
  1. Create a repo from `game-template` and set the id.
  2. Build and test with `npm start`.
  3. Push to `main` to publish.
  4. Open a hub pull request with the template's snippets.
  5. Once merged, the server owner runs `git pull` on the server and **Compose Up**.
  6. After that, the game updates on Watchtower's schedule (skipped while open), or at once with **Deploy now** (Step 11).

## Step 11: Set up updates

Slop Box uses **your existing Watchtower** on its **current schedule**; no second Watchtower. The hub adds:

- **Update lock:** while games are open (window plus grace hour), Watchtower skips Slop Box containers.
- **Manual deploy:** any dev can update their game at once, even mid-party. **Off** (decided 2026-11-20) until the two tokens are set. Meanwhile the server owner runs `docker compose pull <id> && docker compose up -d <id>` in the hub folder.

**How the lock works:**

Watchtower can run a command in a container just before updating it (a *pre-update lifecycle hook*). Exit code `75` skips that container until the next scheduled check. Each Slop Box service gets this hook as a compose label; nothing goes in the game's code or image:

```yaml
  quickpic:
    image: ghcr.io/slop-box/quickpic:latest
    labels:
      com.centurylinklabs.watchtower.enable: "true"
      com.centurylinklabs.watchtower.lifecycle.pre-update: >-
        node -e "fetch('http://hub:8080/update-allowed?id=quickpic').then(r=>process.exit(r.ok?0:75),()=>process.exit(75))"
```

The hub has the same hook, except it allows the update if the hub doesn't answer: a hub that doesn't answer is broken, so a new image can only help.

`/update-allowed?id=<id>` answers:

- `200` when games are closed and the grace hour is over → update.
- `200` when a manual deploy for that id is in progress → update, even while open.
- `423` otherwise → the hook exits `75`; Watchtower retries next run.

If the hub is unreachable, a game's hook also exits `75`, so a broken hub never lets an update through mid-party.

Every answer is recorded, so the admin page shows each game's last update (scheduled or manual) and skipped updates.

**Changes to your Watchtower** (schedule unchanged):

- [ ] `WATCHTOWER_LIFECYCLE_HOOKS=true`. Turns on the lock; only containers with a lifecycle label are affected.

Only when turning manual deploys on:

- [ ] `WATCHTOWER_HTTP_API_UPDATE=true` and `WATCHTOWER_HTTP_API_TOKEN=<WATCHTOWER_API_TOKEN>`, so the hub can trigger deploys.
- [ ] `WATCHTOWER_HTTP_API_PERIODIC_POLLS=true`. **Required:** without it, the HTTP API stops the normal schedule.
- [ ] `docker network connect slopbox watchtower`, so the hub reaches `watchtower:8080`. Don't publish 8080.
  - Unraid drops this network when it re-creates the container (template edit or Watchtower update); rerun the command then. A lost connection shows on the admin page as "Couldn't reach Watchtower".
  - If the container isn't named `watchtower`, set `WATCHTOWER_URL=http://<its name>:8080` in `.env`.

**Manual deploy, for testing (off for now):**

1. A dev runs **Actions → Publish → Run workflow** with **Deploy now** ticked. The workflow builds, tests and publishes.
2. The workflow calls the hub:
   ```
   curl -X POST -H "Authorization: Bearer $SLOPBOX_DEPLOY_TOKEN" "https://<domain>/deploy?id=<id>"
   ```
3. The hub checks the token and that `<id>` is in `games.json`, then marks a deploy in progress.
4. The hub calls `http://watchtower:8080/v1/update?image=ghcr.io/slop-box/<id>` with `WATCHTOWER_API_TOKEN`. The `image` filter limits it to this game; without it, every managed container would update.
5. The game's hook sees the deploy and allows it; Watchtower restarts only that game. The hub clears the mark and reports to the workflow, so a failed deploy fails the run:
   - **updated:** the hook ran, so Watchtower pulled and restarted.
   - **nothing to update:** Watchtower answered without running the hook, so the server already had that image.
   - **failed:** Watchtower errored, was unreachable, or took over 10 minutes.
6. Cloudflare drops requests after 100 seconds, so the hub answers `running` after one minute. The workflow then polls `GET /deploy?id=<id>` every 10 seconds for up to 10 minutes, including while the hub is down (when it deploys itself).

Two tokens keep devs from calling Watchtower directly, and the deploy URL is secret too:

| Token | Lives in | Used for |
|---|---|---|
| `SLOPBOX_DEPLOY_TOKEN` | Org Actions secret, plus the server's `.env` | Devs' workflows → hub `/deploy` |
| `SLOPBOX_DEPLOY_URL` | Org Actions secret (`https://<domain>/deploy`) | Where the workflow sends deploys. Secret so the domain stays out of the public repo. |
| `WATCHTOWER_API_TOKEN` | The server's `.env`, plus Watchtower's settings | Hub → Watchtower |

- [x] Add `/deploy` and `/update-allowed` to the hub. `/deploy` is on the bare domain, outside the gate, limited to 10 calls per minute per IP (authorized status checks don't count).
- [x] `/update-allowed` is only reachable on the `slopbox` network; Caddy returns `404` from outside.
- [x] Admin page: each game's last update, scheduled or manual, and updates skipped while open.
- [x] `CONTRIBUTING.md`: running the workflow from a non-`main` branch publishes it as `:latest`, until the next push to `main` replaces it.
- [x] `CONTRIBUTING.md`: a manual deploy mid-party ends that game's rounds; check nobody's playing.
- [ ] If Cloudflare's bot protection challenges the workflow's `curl` (an HTML `403`), add a WAF rule skipping it for `/deploy`.

**Game night:**

- [x] Scheduled updates lock automatically while open. For a big party, the admin page's **Block manual deploys** switch makes `/deploy` return `423`.
- [x] **Rollback:** pin a game to a known-good `:sha-<commit>` in the compose file; unpin once fixed (README, "Updates").
- [x] **If the hub is broken**, manual deploys and the lock don't work. Update it from Compose Manager (pull, then up). Watchtower may also update it, since the hub's hook allows updates when the hub doesn't answer.
- [x] Resource limits (`mem_limit`, `cpus`) on each game, so one buggy game can't slow the server. **Hub checks** fail a game without them.

**Check against your Watchtower version** (`nickfedor/watchtower`):

- [ ] Exit code `75` from a pre-update hook skips the update without stopping the container.
- [ ] `/v1/update?image=...` updates only that image.
- [ ] `/v1/update?image=<a>,<b>` (as **Force deploy** sends it) updates only those images, in one run.
- [ ] `WATCHTOWER_HTTP_API_PERIODIC_POLLS=true` keeps the normal schedule.

**Done when:**

- [ ] A game pushed during the day updates at Watchtower's next run.
- [ ] With games open during a scheduled run, no Slop Box container restarts, other containers still update, and the skipped game updates after games close.
- Once manual deploys are on:
  - [ ] **Deploy now** restarts only that game within a couple of minutes, open or not.
  - [ ] A deploy call without the token is rejected.

> **Status (2026-11-20):** Hub side built. Manual deploys stay off, so the only server change is one Watchtower setting.
> - **`hub/updates.js`** decides hook calls, tracks manual deploys and keeps history in `/app/data/updates.json`. `hub/server.js` serves `/update-allowed` and `/deploy`; the admin page has an **Updates** panel with **Block manual deploys**.
> - **Compose:** QuickPic and the hub have the hook label. The hub gets `SLOPBOX_DEPLOY_TOKEN`, `WATCHTOWER_API_TOKEN` and `WATCHTOWER_URL`.
> - **Hub checks:** `scripts/check-config.js` fails a game whose hook label is missing or names the wrong id.
> - **Caddy:** `/update-allowed` returns `404` on the bare domain.
> - **`publish-game.yml`** waits for the deploy result and fails the run if it fails.
> - **Tested:** `node hub/test.js` covers updates against a fake Watchtower. The hook labels, run with `sh -c` in `node:22-alpine` against a real hub, exit `0` when closed and `75` when open; with the hub down, a game's hook exits `75` and the hub's `0`. The workflow's deploy script was run against each kind of result.
> - **Left:**
>   - After the hub's Publish run: `git pull`, **Compose Pull**, **Compose Up**. Pull first: hook labels on the old hub image get `404`s and exit `75`, so nothing updates, not even the hub.
>   - Add `WATCHTOWER_LIFECYCLE_HOOKS=true` to Watchtower.
>   - Check that exit code `75` skips without stopping the container, then the first two "Done when" items.
>   - **Later, for manual deploys:** follow "Manual deploys" in the README, then the remaining Watchtower checks and deploy items.

## Step 12: Apply hub merges automatically

Watchtower only swaps images under existing containers; it never reads the compose file or pulls the repo. So a merged hub pull request needs someone to pull, **Compose Up** and reload Caddy. [scripts/server-sync.sh](scripts/server-sync.sh) does that every 5 minutes via Unraid's **User Scripts**:

- Pulls the hub. Compose file changed → `docker compose up -d --remove-orphans`. `proxy/` changed → reload Caddy.
- Does nothing while games are open or in grace.
- Never pulls newer images for running containers (Watchtower's job), so Caddy and cloudflared update only by hand.
- Pauses while the clone has local edits, such as a rollback pin.
- On failure, retries every run and notifies once per new error.
- On a change, sends an Unraid notification listing the merged commits; quiet runs send nothing. Unraid's ntfy agent forwards both to phones.

- [x] Write the script. Shellcheck-clean; passes 15 scenarios against a real git remote and fake `docker` (each kind of change, games open or in grace, a failed Compose Up and retry, a local edit, a diverged clone, Compose Manager's override file, a pull that rewrites the script).
- [x] **Hub checks** run shellcheck on it.
- [ ] Run it once by hand with games closed. Check Compose doesn't re-create unchanged containers (README, "Automatic sync").
- [ ] Add it to User Scripts on `*/5 * * * *`.

**Done when:** a merged pull request adding a game goes live within about 5 minutes, with no one on the server.

## Later (not needed yet)

- **TV handoff:** the hub's TV page starts a game and passes the room on, so phones follow without rescanning.
- **Shared library:** a `@slop-box/party-kit` package for rooms, QR, reconnect and TV scaling, once three games share real code.
- **Shared player identity** across games (names, avatars).
- **Uptime page** on the hub showing each game's `/healthz`.
