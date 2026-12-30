# Slop Box

Party games made by friends, played on phones. Some games also use a TV: it opens the game's `/tv` page, and players join by scanning its QR code.

Slop Box runs on an Unraid server behind a Cloudflare Tunnel. The hub is at `https://<domain>`, each game at `https://<id>.<domain>`.

| Game | Address | Repo |
|---|---|---|
| QuickPic | `quickpic.<domain>` | [slop-box/QuickPic](https://github.com/slop-box/QuickPic) |

## For game makers

- [CONTRIBUTING.md](CONTRIBUTING.md): get access, add a game, deploy it
- [GAME_CONTRACT.md](GAME_CONTRACT.md): the rules a game follows

## What's in this repo

| Path | What it does |
|---|---|
| [games.json](games.json) | The games on the landing page. Most recently updated first, Scoreboard always last (`ALWAYS_LAST` in [hub/server.js](hub/server.js)). |
| [docker-compose.yml](docker-compose.yml) | Every container on the server: Caddy and each game |
| [proxy/Caddyfile](proxy/Caddyfile) | Routes `<id>.<domain>` to each game |
| [hub/](hub/) | Landing page, room counts, party gate and update lock (`ghcr.io/slop-box/hub`). Run: `node hub/server.js`, then open `http://localhost:8080`. Test: `node hub/test.js`. |
| [scripts/check-config.js](scripts/check-config.js) | Checks that `games.json`, the compose file and the Caddyfile agree and follow the contract. Runs on every pull request ([check.yml](.github/workflows/check.yml)). Run locally with `node scripts/check-config.js` (needs Docker). |
| [.env.example](.env.example) | Settings and secrets for the server's `.env` |
| [PLAN.md](PLAN.md) | The build-out plan |

## How it runs

```
phone / TV ──HTTPS──▶ Cloudflare Tunnel ──▶ Caddy ──▶ <id> container
                                              └──────▶ hub (landing page)
```

- **Cloudflare Tunnel** sends `<domain>` and `*.<domain>` to Caddy. Cloudflare handles HTTPS; no router ports are open.
- **Caddy** routes each subdomain to the game with that id. Games publish no ports.
- **Watchtower** (the server's existing one) pulls new game images on its schedule, but not while games are open ([Updates](#updates)).

## Opening the games for a party

Games are closed until the host opens them. Go to `https://<domain>/admin` (or click the Slop Box title) and log in with `SLOPBOX_ADMIN_PASSWORD`. That opens every game for 4 hours. The admin page has **Extend 1 hour** and **Close now**.

- **Guests** never log in. Scanning a QR code just works while games are open.
- **After the 4 hours**, devices that joined keep working for another hour so rounds can finish. New devices see a "closed" page, which lets them in once the host reopens.
- **Close now** shuts everyone out at once, grace hour included.
- **`/healthz` skips the gate** on every game, so devs can check a game is up (and its commit) while games are closed. It answers nothing else.

## Rooms

Every game runs in rooms with 4-letter codes (Rooms in [GAME_CONTRACT.md](GAME_CONTRACT.md)). The landing page has a phone version (`<domain>/`) and a TV version (`<domain>/tv`).

The phone version starts with a **join form**: a room code and a name (up to 10 characters). `/find-room?room=<code>` finds the game with that room, and the player goes to its `/?room=<code>&player=<name>`.

Each game card has:

- **Start New Room**: opens the game's TV page (`/tv?new=1`), or phone page (`/?new=1`) for a phone-only game. Shown only on `/tv`, except for `no-tv` games.
- **Join Room**:
  - **No rooms open:** grayed out.
  - **One room:** goes straight in, through the hub's `/join?game=<id>`.
  - **Several rooms:** becomes a box for the room code.
  - **No answer** (games closed, game down, or no `/rooms` yet): grayed out. Players can still scan the TV's QR code.

The card shows how many rooms are open, updated every 10 seconds.

The admin page's **Open rooms** panel lists every room code, each linked to its phone page. **Close** next to a code ends that room: the hub sends the game `POST /rooms/<code>/close` with `SLOPBOX_ROOMS_TOKEN` (set it in `.env`; without it the buttons are hidden). A game without that endpoint reports that it didn't close the room.

How it works: at most every few seconds, the hub asks each game's `GET /rooms` through Caddy, with its own gate pass. Games answer while open and during the grace hour. The landing page's `/rooms` gets counts only, never codes. `/find-room` always asks afresh, and allows 60 tries a minute per address.

To try it locally without Caddy, point the hub at a running game: `ROOMS_PROXY=http://localhost:3000 node hub/server.js`. It asks that one game on behalf of every game in `games.json`.

## Updates

Pushing to a game's `main` publishes its image, and Watchtower picks it up on its schedule. The **update lock** stops that while games are open and for the hour after, so nothing restarts mid-party. Watchtower catches up later.

Each container in the compose file has a pre-update hook label that asks the hub `/update-allowed?id=<id>`. The hook exits `75` ("skip this time") unless the hub says yes, or if the hub doesn't answer.

The admin page's **Updates** panel shows each game's running version (short commit hash linked to GitHub, commit date and message), its last update (new games and updates by hand included), and scheduled updates skipped while games were open.

The hub reads the commit from each game's `/healthz` (which skips the gate) every minute. For the panel, it gets the message and date from the GitHub API using the game's `repo` in `games.json`, once per commit. With no GitHub token, only public repos get a message and date; private ones show the hash alone. A game that reports no commit shows "Didn't report its version".

**Setting up the lock** (once): add `WATCHTOWER_LIFECYCLE_HOOKS=true` to Watchtower's settings. Its schedule is unchanged, and containers without a hook label update as before.

### Manual deploys (off)

The hub can let a dev restart their own game at once with **Actions → Publish → Run workflow → Deploy now**, even mid-party. It's built but off: with no tokens in `.env`, the hub refuses deploys, and **Deploy now** just publishes the image and prints a warning.

Once on:
- The workflow calls `https://<domain>/deploy` with `SLOPBOX_DEPLOY_TOKEN`.
- The hub asks Watchtower to update only that image and waits. The run fails if the deploy does.
- The admin page shows each game's latest deploy. Its **Block manual deploys** switch makes every **Deploy now** fail until you allow them again.
- The hub closes the game's open rooms first (like **Close**), so players land on the Slop Box page instead of a dropped connection.

To turn it on:

1. Generate `SLOPBOX_DEPLOY_TOKEN` and `WATCHTOWER_API_TOKEN` (`openssl rand -hex 32` each) and put them in `.env`.
2. Add two **org** Actions secrets in GitHub: `SLOPBOX_DEPLOY_TOKEN` (same value) and `SLOPBOX_DEPLOY_URL` (`https://<domain>/deploy`). On the free plan, a private game repo may need them as repo secrets.
3. Add to Watchtower's settings, next to `WATCHTOWER_LIFECYCLE_HOOKS`:

   | Variable | Value | Why |
   |---|---|---|
   | `WATCHTOWER_HTTP_API_UPDATE` | `true` | Lets the hub trigger deploys. |
   | `WATCHTOWER_HTTP_API_TOKEN` | the `WATCHTOWER_API_TOKEN` value | Only the hub can call Watchtower. |
   | `WATCHTOWER_HTTP_API_PERIODIC_POLLS` | `true` | **Required.** Without it, the HTTP API stops the normal schedule. |

4. Connect Watchtower to the stack's network: `docker network connect slopbox watchtower`. Don't publish its port 8080. Unraid drops this network when it re-creates the container (template edit or Watchtower update), so run it again then. If the container has another name, set `WATCHTOWER_URL=http://<name>:8080` in `.env`.
5. **Compose Up**, so the hub gets the new settings.
6. Update the "not turned on" notes in [CONTRIBUTING.md](CONTRIBUTING.md), [GAME_CONTRACT.md](GAME_CONTRACT.md) and the game template's README.

### Force deploy

The admin page's **Force deploy** updates every game in `games.json` that has a new image, now, even mid-party. Up-to-date games aren't touched, so their rooms keep going.

- The hub asks Watchtower for one run covering every game's image. Watchtower only runs a game's hook (and restarts it) if a newer image is waiting.
- When the hook asks, the hub closes that game's rooms, then allows the update.
- The **Updates** panel shows each result: updated (and rooms closed), nothing to update, or failed. Refresh while it runs.
- It skips the hub (which would restart the page mid-run) and ignores **Block manual deploys**.

It needs steps 1 (`WATCHTOWER_API_TOKEN` only), 3, 4 and 5 above. Without `WATCHTOWER_API_TOKEN` the button is hidden.

### Rollback and repairs

**Updating while games are open:** use [Force deploy](#force-deploy). Or, since the lock only stops Watchtower, the server owner can update by hand. Restarting a game ends its rounds, so check nobody's playing.

- **One game:** on the server, from the hub folder:
  ```bash
  cd /mnt/user/appdata/slopbox/hub
  docker compose pull quickpic && docker compose up -d quickpic
  ```
- **Everything waiting:** press **Close now**. The lock opens with no grace hour, and Watchtower's next run updates every game. Then reopen. This kicks out every player, so it's a last resort.

**Rolling back a game:** in the server's `docker-compose.yml`, pin the game's image to a known-good build, e.g. `ghcr.io/slop-box/quickpic:sha-<full commit>`, then **Compose Up**. Watchtower leaves a pinned build alone. Once fixed, `git checkout docker-compose.yml` and **Compose Up**.

**If the hub is broken**, the lock and manual deploys don't work. Update it from Compose Manager: **Compose Pull**, then **Compose Up**. Watchtower may also replace it: the hub's hook, unlike a game's, allows the update when the hub doesn't answer.

## Game data

A game that saves data gets a Docker named volume, `<id>-data`, at `/app/data`. On the server it's `slopboxhub_<id>-data`. The hub's state (gate, update history) is in `slopboxhub_hub-data`.
- **No setup.** Docker copies the image's `/app/data` (owner included) into a new volume, so the non-root game can write. **Hub checks** keep games to their own volume, with no bind mounts.
- **Exception:** Ooze Smarter saves nothing. It reads its questions from `/mnt/user/appdata/slopbox/oozesmarter`, mounted read-only ([setup](https://github.com/slop-box/oozesmarter#questions)).
- **Survives** restarts, Watchtower updates, and **Compose Down**/**Compose Up**.
- **Erased by** `docker compose down -v`, or deleting Unraid's Docker image or directory.
- **Not backed up.** Volumes live in Docker's storage, so appdata backups miss them.

Run these on the server from `/mnt/user/appdata/slopbox/hub`, replacing `<id>`:

| Task | Command |
|---|---|
| List the volumes | `docker volume ls \| grep slopboxhub_` |
| Back up | `docker run --rm -v slopboxhub_<id>-data:/d -v /mnt/user/appdata/slopbox/backups:/b alpine tar czf /b/<id>.tgz -C /d .` |
| Restore (game stopped) | `docker compose stop <id> && docker run --rm -v slopboxhub_<id>-data:/d -v /mnt/user/appdata/slopbox/backups:/b alpine tar xzf /b/<id>.tgz -C /d && docker compose start <id>` |
| Wipe | `docker compose rm -sf <id> && docker volume rm slopboxhub_<id>-data && docker compose up -d <id>` |
| Fix the owner after a game changes its user | `docker run --rm -v slopboxhub_<id>-data:/d alpine chown -R <uid>:<gid> /d` |

- **Wiping** removes the container first, since Docker won't delete a volume any container uses, even a stopped one. Starting the game creates a fresh volume.
- **The owner** needs fixing because Docker copies it only when creating a volume. The `node` user in `node:` images is `1000:1000`.
- **Removing a game** leaves its volume. Delete it with `docker volume rm slopboxhub_<id>-data` once you're sure.

## Running it on the server

1. Clone this repo onto the server, e.g. `/mnt/user/appdata/slopbox/hub`.
2. Copy `.env.example` to `.env` and fill it in.
   - Optional: `aliases.json` next to `.env`, e.g. `{"octocat": "Mona Lisa"}`. A logged-in admin sees these names on the cards in place of GitHub usernames, and so does any device set to **Always show names** on the admin page. Edits apply on the next page load.
   - Create the failed-login log before the first **Compose Up**: `touch login-failures.log && chown 1000:1000 login-failures.log`. Each wrong admin password adds a line: time, IP, browser. If it's missing, Docker makes a folder there instead and nothing is logged.
3. In **Compose Manager**, **Add New Stack** named `slopboxhub`, with **External folder** (or **Stack Directory**) set to the clone. The compose file uses repo-relative paths (`./proxy/Caddyfile`), so a copied compose file won't work. **Edit Stack → Compose File** should then show the hub's file. If your version has neither option, from the terminal:
   ```bash
   P=/boot/config/plugins/compose.manager/projects/slopboxhub
   printf '%s' /mnt/user/appdata/slopbox/hub > "$P/indirect"
   rm "$P/docker-compose.yml"
   ```
   Then **Compose Up**. Don't edit the compose file in Compose Manager's editor, since that edits the repo. Use a pull request.
4. In Cloudflare Zero Trust, Slop Box's tunnel routes `<domain>` and `*.<domain>` to `http://caddy:80`. Its connector runs in this stack as `cloudflared`, using `CLOUDFLARE_TUNNEL_TOKEN`.
5. Turn on automatic sync (below).

### Automatic sync

Watchtower only swaps new images under existing containers, reusing their old settings. It never reads the compose file or pulls the repo, so it can't:
- start a new game
- apply changed settings, labels, volumes or limits
- remove a game
- load a new Caddyfile or `games.json`

[scripts/server-sync.sh](scripts/server-sync.sh) does that. Every few minutes it pulls this repo and applies what changed:

| Changed | It does |
|---|---|
| `games.json` | Nothing; the hub reads it on the next page load. |
| `docker-compose.yml` | `docker compose up -d --remove-orphans`: starts new games, re-creates changed ones, removes deleted ones. Running containers keep their images (Watchtower's job), so Caddy and cloudflared update only by hand. |
| `proxy/` | Reloads Caddy. |
| `hub/` | Nothing; the workflow publishes a new hub image for Watchtower. |

It changes nothing while games are open or in their grace period, and applies the change after. Merging a pull request puts it on the server, so review compose changes with that in mind.

**Setting it up:**
1. Install the **User Scripts** plugin (Apps tab).
2. With games closed, run it once by hand and read the output:
   ```bash
   bash /mnt/user/appdata/slopbox/hub/scripts/server-sync.sh
   ```
   The first run applies everything (Compose Up, Caddy reload). Compose should only re-create containers whose settings changed. If it re-creates everything, the script isn't using the same files as Compose Manager. It adds Compose Manager's override file from `/boot/config/plugins/compose.manager/projects/slopboxhub/` if present; if yours is elsewhere, set `COMPOSE_OVERRIDE` in the script's command.
3. **Settings → User Scripts → Add New Script**, named `slopbox-sync`, with:
   ```bash
   #!/bin/bash
   bash /mnt/user/appdata/slopbox/hub/scripts/server-sync.sh
   ```
4. Schedule: **Custom**, `*/5 * * * *`, then **Apply**.
5. **Phone notifications (optional),** through Unraid's [ntfy](https://ntfy.sh) agent:
   - Make a free ntfy.sh account and an access token (**Account → Access tokens**); Unraid requires one.
   - Pick a hard-to-guess topic. Anyone who knows it can read and post, so keep it out of this repo.
   - In **Settings → Notification Settings**, enable **ntfy** with server `https://ntfy.sh`, the token and topic. Tick **Agents** for notices, warnings and alerts (updates are notices), then **Test**.
   - Install the ntfy app and subscribe to the topic. Others can ask the server owner for it.

**Living with it:**
- **Output** is under **Show Log** in User Scripts. Applying a change sends an Unraid notification listing the merged commits; quiet runs send nothing. A failure notifies once per new error and retries every run.
- **Local edits pause it.** While the clone has its own changes (e.g. a rollback pin), it does nothing and logs why. `git checkout docker-compose.yml` resumes it.
- **To apply mid-party anyway:** `SYNC_FORCE=1 bash /mnt/user/appdata/slopbox/hub/scripts/server-sync.sh`.
- **A game you stopped by hand** restarts the next time the compose file changes.

**Without the script:** `git pull` in the hub folder, **Compose Up** if the compose file changed, and `docker exec slopboxhub-caddy-1 caddy reload --config /etc/caddy/Caddyfile` if the Caddyfile changed.
