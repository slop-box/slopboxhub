# Putting a game on Slop Box

This guide takes you from an idea (or an existing game) to your game running at `https://<id>.<domain>`. Follow the sections in order.

Slop Box is a set of party games on the server owner's home server. Each game is its own repo in the [`slop-box`](https://github.com/slop-box) org, owned by its maker, who pushes to it freely with no review. This repo, the hub, decides what runs on the server, so changes here go through a pull request the server owner (`hyrumrichardson`) approves.

## For AI assistants helping a developer

If a developer pointed you here, walk them through it in order:

- **Check before you act.** Each section starts with a check (a `gh` command or a question). Run it and skip what's done.
- **Ask before anything outward-facing:** creating, transferring or renaming a repo, pushing, changing package visibility, opening a pull request. Say what will happen and wait for a yes.
- **Clone this repo early** (Section 1). It gives you [GAME_CONTRACT.md](https://github.com/slop-box/slopboxhub/blob/main/GAME_CONTRACT.md), [games.json](https://github.com/slop-box/slopboxhub/blob/main/games.json), the compose file, the Caddyfile and the checker `scripts/check-config.js`. The contract is the source of truth; read it before changing game code.
- **Never commit secrets:** passwords, tokens, or the server's domain. Games build URLs from `location.origin`, so the domain stays out of every repo.
- **Only touch your own game's entries** in `games.json`, `docker-compose.yml` and `proxy/Caddyfile`. Also allowed when needed: its line in the compose file's top-level `volumes:` (if it saves data), `.env.example` (if it needs settings), and a new tag in `hub/public/tags.js` plus the [Tags](#tags) table. Nothing else. The hub's `main` is protected, so it goes through a pull request.
- **Know when you need the server owner.** Some steps only they can do ([When you need the server owner](#when-you-need-the-server-owner)). Tell the developer exactly what to ask for.

## What you need

| Need | Check |
|---|---|
| A GitHub account in the `slop-box` org | `gh api user/memberships/orgs/slop-box --jq .state` prints `active` |
| The GitHub CLI, signed in | `gh auth status` |
| Push access to the hub (for a branch pull request) | `gh api repos/slop-box/slopboxhub --jq .permissions.push` prints `true`. If `false`, use a fork (Section 5). |
| Git and Node 18+ | `git --version`, `node --version` |
| Docker (optional) | For testing the image and running hub checks locally. GitHub runs them otherwise. |

**Not in the org yet?**
- `pending`: you're invited. Accept at https://github.com/orgs/slop-box/invitation.
- `404`: ask the server owner for an invite, with your GitHub username.

You must be an org member to create a repo there and open a pull request on the hub.

## How Slop Box runs your game

- **Each game gets its own subdomain**, `https://<id>.<domain>`, and owns every path on it, so root paths like `/style.css` and `/ws` are fine.
- **Players reach it through a proxy.** The phone is on `https://`; your container sees plain HTTP. Build URLs from `location.origin`, and use `wss://` for WebSockets on HTTPS.
- **Games are closed until the host opens them.** The hub's party gate handles this, so your game needs no code for it. A "Games are closed" page is expected, not a bug. Only `/healthz` skips the gate, so you can always check your game is up and which version.
- **The server pulls your image** from `ghcr.io/slop-box/<id>` without logging in, so the image must be **public**. The repo can be private.
- **Updates are automatic.** The server checks for new images every couple of minutes, but waits while games are open.

## 1. Choose an id and clone the hub

The **id** is your game's name everywhere: address (`<id>.<domain>`), image (`ghcr.io/slop-box/<id>`), server service and data volume (`<id>-data`).

**Make the id your game's name, lowercase, no spaces:** `spacelawyers` for Space Lawyers, like `troughstars` and `outlawpoker`.

**Name the repo after the id, lowercase:** `slop-box/spacelawyers`, so repo, image and address match. (QuickPic predates this.)

- Lowercase letters and digits only. No hyphens (`aviations-anonymous` predates this).
- `hub`, `www`, `caddy` and `cloudflared` are taken.
- Not already in `games.json`.

```bash
gh repo clone slop-box/slopboxhub
node -e "console.log(require('./slopboxhub/games.json').map(g => g.id).join(', '))"   # ids already used
```

## 2. Get the game into the org

**A** for a new game, **B** for one you already have.

### A. Start from the template

[`slop-box/game-template`](https://github.com/slop-box/game-template) is a small working game (a buzzer: phones buzz in, the TV shows who was first). It follows every rule and includes the Dockerfile, publish workflow and a test.

```bash
gh repo create slop-box/<id> --template slop-box/game-template --public --clone
cd <id>
npm run set-id -- <id>
```

- `set-id` replaces the placeholder `my-game` in the workflow, `package.json` and the README's Section 5 snippets. Commit the result.
- Then build your game. The template's README says which files hold the rules, phone screen and TV screen, and how to go phone-only.
- The rules in [B's table](#b-bring-a-game-you-already-have) still apply as you build, especially **Name length** and **Timed text boxes**.
- **Public or private:** either works. Public repos get unlimited Actions minutes; private ones share the org's 2,000 a month.

If `gh repo create` fails with a permission error, ask the server owner to allow repo creation (**Org settings → Member privileges → Repository creation**). Option B needs it too.

### B. Bring a game you already have

**Move the repo into the org.** Transferring keeps history, issues and stars:

```bash
gh api -X POST repos/<your-username>/<repo>/transfer -f new_owner=slop-box   # or: repo Settings → Danger zone → Transfer
gh repo rename <id> -R slop-box/<repo> --yes                                  # skip if already named <id>
git remote set-url origin https://github.com/slop-box/<id>.git
```

GitHub redirects old URLs, so existing clones and links keep working. Or create an empty repo in the org and push to it.

**Make it follow the contract.** Read [GAME_CONTRACT.md](https://github.com/slop-box/slopboxhub/blob/main/GAME_CONTRACT.md), then check these, the changes existing games most often need:

| Rule | What to check or change |
|---|---|
| Listens on `$PORT` | `const PORT = Number(process.env.PORT) \|\| 3000`. Any default; remember it for Section 5. |
| `GET /healthz` | `200` once ready. Also report the commit, e.g. `{"ok":true,"version":"<commit>"}` from `process.env.GIT_SHA`, so you can tell when an update is live (Section 6). |
| Works behind HTTPS | No hard-coded hosts, ports or `http://`. Build URLs from `location.origin`. WebSockets: `(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'`. |
| Join QR codes | `PUBLIC_URL` if set, otherwise `location.origin`. Never a LAN IP. |
| Pages | Players start at `/`. A TV page, if any, is `/tv`. |
| Rooms | Each game is a room with a 4-letter code; one server runs several. `GET /rooms` returns `{"rooms":["BKTZ"]}`. `/?room=<code>` opens that room's phone page, and `&player=<name>` joins it under that name; `/tv?new=1` (or `/?new=1` for phone-only) opens a new room. `POST /rooms/<code>/close` with `Authorization: Bearer <SLOPBOX_ROOMS_TOKEN>` closes a room so the host can end it from the admin page. |
| Player names | A phone keeps its name only for its current room. Save the room code and name together on join. On `/?room=<code>` or a reload, rejoin under the saved name only if the code matches the saved room. Otherwise show the join screen with the code filled in and an **empty**, focused name box. Never reuse a name from an earlier room: phones get passed around. When the room closes or the player leaves, forget both. The template's `public/phone.js` does this. |
| Name length | 12 characters at most. Set `maxlength="12"` on the name box, and cut to 12 on the server too: `Array.from(name.trim()).slice(0, 12).join('')`. Check that `WWWWWWWWWWWW` fits everywhere a name shows. |
| Timed text boxes | When the timer ends, submit what's typed, as if the player pressed Submit. Never lose typed words to the clock. The phone's timer can lag, so have the server wait about a second for late answers, or send drafts as players type. Your game decides what an empty answer means. |
| Leave room | Every screen in a room has a **Leave room** button back to the Slop Box page (the game's address minus its first label). On the TV it closes the room for everyone. |
| Saved data | Only in `/app/data`, read from `process.env.DATA_DIR` (default `/app/data`). If the game saves anything, the Dockerfile creates `/app/data` owned by the non-root user (as below), with no default files in it. |
| Secrets | From environment variables only, never in the image (images are public). |
| Admin or debug features | Off unless an environment variable turns them on. |
| Runs on its own | `npm start` works with no hub, Docker or server. |
| TV browsers | Keep TV page code plain. Older TV browsers (LG webOS 6 ≈ Chrome 79) lack newer JavaScript and CSS. |
| TV remote | Recommended: copy [`public/tv-remote.js`](https://github.com/slop-box/game-template/blob/main/public/tv-remote.js) from the template unchanged and load it before your TV script. OK goes full screen, Back asks "Press Back again to leave", and the TV stays awake. If your TV page has menus or zoomed views, close them on Back with `TvRemote.init({ onBack })` (see the file's header). |

**Add a Dockerfile.** It must run as non-root and include `sh` and **Node 18+**, even for a non-JavaScript game: the update lock runs `node` inside your container, and without it your game never updates. Any `node:` image works; on Alpine, `apk add --no-cache nodejs`.

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /app/data && chown node:node /app/data
ENV NODE_ENV=production PORT=3000 DATA_DIR=/app/data
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
EXPOSE 3000
LABEL com.centurylinklabs.watchtower.enable="true"
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
USER node
CMD ["node", "server.js"]
```

- Keep the `LABEL` in the final stage.
- The publish workflow passes the commit as `GIT_SHA`, which `/healthz` reports.
- `npm ci` needs a committed `package-lock.json`. With no dependencies, drop that line.
- A `.dockerignore` with `node_modules` and `.git` keeps builds fast.

**Add the publish workflow** as `.github/workflows/publish.yml`, with your id and test command (or `""`):

```yaml
name: Publish
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      deploy:
        description: Deploy to the server now
        type: boolean
        default: true
permissions:
  contents: read
  packages: write
jobs:
  publish:
    uses: slop-box/slopboxhub/.github/workflows/publish-game.yml@main
    with:
      id: <id>
      test-command: npm ci && npm test   # runs before every publish; a failure stops it. "" skips tests.
      deploy: ${{ inputs.deploy == true }}
    secrets: inherit
```

Optional inputs: `dockerfile:` if it isn't at the repo root, and `node-version:` for tests (default `22`).

## 3. Test it locally

1. `npm start`, then open `http://<your-computer's-ip>:<port>/` on your phone (same Wi-Fi), and `/tv` on another screen if the game uses a TV.
2. With Docker, test the image as the server runs it:
   ```bash
   docker build -t <id> .
   docker run --rm -p 3000:3000 <id>        # then open http://localhost:3000/
   curl -i http://localhost:3000/healthz    # 200
   curl -s http://localhost:3000/rooms      # {"rooms":[...]}
   docker run --rm <id> id -u               # not 0 (not root)
   docker run --rm <id> node --version      # v18 or newer
   ```

## 4. Publish the image

1. Push to `main`. The **Publish** workflow tests the game and publishes `ghcr.io/slop-box/<id>`. Watch with `gh run watch`.
2. **First publish only:** make the image public at https://github.com/orgs/slop-box/packages → your package → **Package settings → Change visibility → Public**. If you can't, ask the server owner. The server can't pull a private image.
3. Check: `gh api orgs/slop-box/packages/container/<id> --jq .visibility` prints `public`. If it fails, run `gh auth refresh -s read:packages` first.

## 5. Add your game to the hub

In your hub clone, branch from an up-to-date `main` and add your game in three places. Template games have these snippets filled in, in their README.

```bash
cd slopboxhub
git switch main && git pull     # avoids conflicts with games added since
git switch -c add-<id>
```

**`games.json`:** add an entry.
```json
{
  "id": "<id>",
  "name": "Space Lawyers",
  "players": "3–8",
  "tags": ["tv-required", "phone-each"],
  "blurb": "One sentence that makes people want to play.",
  "dev": "<your github username>",
  "repo": "https://github.com/slop-box/<id>"
}
```
- `players` is the card's first chip; write it lowercase (e.g. `"4+"`).
- `tags`: pick from [Tags](#tags).
- `dev`: your GitHub username. The card shows `by <dev>`.
- Every card gets **Join Room** and **Start New Room** ([Rooms](GAME_CONTRACT.md#rooms)). **Start New Room** opens `/tv?new=1`, or `/?new=1` for `no-tv`.

### Tags

Tags are chips on the card showing what a group needs: `4+ players` `tv req'd` `1 phone per player`. Each game has **exactly one TV tag**, **exactly one phone tag**, **at most one status tag**, and any extras.

| Tag | Shows as | Use it when |
|---|---|---|
| **TV: pick one** | | |
| `tv-required` | TV req'd | It can't be played without `/tv` on a shared screen. |
| `tv-optional` | TV optional | It has `/tv`, but phones alone work. **Start New Room** opens the TV page, so a phone must also be able to start a room from `/?new=1`. |
| `no-tv` | No TV | No `/tv` page. **Start New Room** opens `/?new=1`. |
| **Phones: pick one** | | |
| `phone-each` | 1 phone per player | Every player needs a phone. The usual one. |
| `phones-<n>` | n phones total | A fixed number of phones whatever the group size, e.g. `phones-1` for one scorekeeper. |
| `phones-<n>-<m>` | n–m phones total | A range, e.g. `phones-1-2`. |
| **Extras: any that apply** | | |
| `tablet` | Tablet req'd | Needs a tablet too, e.g. QuickPic's drawing station. |
| **Status: at most one** | | |
| `beta` | Beta | Playable but rough. Drop it once solid. |
| `incomplete` | Incomplete | Not ready to play. Hides the card behind **Show incomplete games** at the bottom of the page. |

- **Count phones only.** A TV game with one scorekeeper phone is `["tv-required", "phones-1"]`.
- **Count what it needs, not allows.** One scorekeeper phone is `phones-1`, even if spectators can join.
- **Need a new tag?** Add it to [hub/public/tags.js](hub/public/tags.js) and this table in the same pull request. The landing page reads labels from that file, and the Hub checks reject tags not in it.

| Game | Tags | Card shows |
|---|---|---|
| Debate Bros | `["tv-required", "phone-each"]` | tv req'd · 1 phone per player |
| Scoreboard | `["tv-optional", "phones-1"]` | tv optional · 1 phone total |
| QuickPic | `["tv-required", "phones-1-2", "tablet"]` | tv req'd · 1–2 phones total · tablet req'd |

**`docker-compose.yml`:** add a service next to the other games.
```yaml
  <id>:
    image: ghcr.io/slop-box/<id>:latest
    restart: unless-stopped
    networks: [slopbox]
    labels:
      net.unraid.docker.icon: https://${SLOPBOX_DOMAIN}/icon-512.png
      com.centurylinklabs.watchtower.enable: "true"
      com.centurylinklabs.watchtower.lifecycle.pre-update: >-
        node -e "fetch('http://hub:8080/update-allowed?id=<id>').then(r=>process.exit(r.ok?0:75),()=>process.exit(75))"
    mem_limit: 512m
    cpus: 1.0
```
- **No `ports:`.** The proxy reaches the game by name; a published port would bypass the party gate.
- The first label is the Slop Box icon in Unraid's Docker tab. Copy it as is.
- The last label is the **update lock**, which stops restarts while games are open. Copy it exactly, with your id.
- Raise `mem_limit` or `cpus` only if needed, and say why in the pull request.
- **Pass the rooms token** so the admin page's **Close** works. It's already in `.env`, so `.env.example` doesn't change:
  ```yaml
      environment:
        SLOPBOX_ROOMS_TOKEN: ${SLOPBOX_ROOMS_TOKEN:-}
  ```
- **If the game saves data**, give it a volume named `<id>-data`. Mount it in your service:
  ```yaml
      volumes:
        - <id>-data:/app/data
  ```
  and add a bare line to the top-level `volumes:` block, next to `hub-data`:
  ```yaml
  volumes:
    hub-data:
    <id>-data:
  ```
  - On first start, Docker copies your image's `/app/data` (owner included) into the volume, so your non-root user can save with no server setup.
  - That copy happens once; files a later image adds to `/app/data` never arrive. Keep defaults elsewhere and create them at startup if missing.
  - If a new version changes the data format, it must read and upgrade old files.
  - Data survives restarts and updates.
  - No bind mounts (host folders), and games can't see each other's volumes.
- **If the game needs settings or secrets**, name the variables after the id, uppercase with underscores, each with a `:-` default so the game starts without it:
  ```yaml
      environment:
        ADMIN_PASSWORD: ${SPACE_LAWYERS_ADMIN_PASSWORD:-}
  ```
  Add the name with an empty value to `.env.example`. Send the real value to the server owner privately, never in the pull request.

**`proxy/Caddyfile`:** add a block next to the other games, with your container's `PORT`:
```
http://<id>.{$SLOPBOX_DOMAIN} {
	import gate
	reverse_proxy <id>:3000
}
```
- `import gate` comes first. It keeps the game closed until the host opens Slop Box.
- Ports needn't be unique; each game has its own container.

**Check, push and open the pull request:**
```bash
node scripts/check-config.js    # needs Docker; without it, the pull request runs it
git add games.json docker-compose.yml proxy/Caddyfile .env.example
git commit -m "Add <name>"
git push -u origin add-<id>
gh pr create --fill
```

**No push access** (the [What you need](#what-you-need) check printed `false`)? Use a fork, after the commit:
```bash
gh repo fork --remote                      # your fork becomes "origin", the hub "upstream"
git push -u origin add-<id>
gh pr create --repo slop-box/slopboxhub --head <your-username>:add-<id> --fill
```

The **Hub checks** must pass before merging. They catch:
- an id that doesn't match across the three files
- `ports:` on a game
- a missing or wrong update-lock label
- missing resource limits
- a bind mount, or a volume other than `<id>-data` at `/app/data`
- a Caddy block without `import gate`
- a broken Caddyfile
- a missing or unknown tag, or two of a one-only tag

The server owner is asked to review automatically.

## 6. After the merge

The server applies the merge within about 5 minutes, or after games close if a party is on. If your game needs secrets, the server owner adds them; until then they're empty.

Test on `https://<id>.<domain>`. Ask the server owner for the domain; it isn't in any repo.
- **Is it up?** Works even while games are closed: `curl -s https://<id>.<domain>/healthz` prints your `/healthz` answer. Nothing means the merge isn't applied yet; retry in a few minutes.
- **"Games are closed"** means the gate is shut. Ask the server owner to open games while you test.
- With a TV, open `/tv` and scan its QR code. It should show `https://<id>.<domain>`.
- Names: the first scan asks for a name with an empty box. Reloading or rescanning rejoins. A new room's QR code asks again, with an empty box.
- Live updates arrive, and a phone reconnects after its screen locks.

Your game now shows on `https://<domain>`.

## Updating your game

- **Push to `main`.** The workflow tests and publishes, and the server picks it up within a few minutes, or after games close if a party is on.
- **To see when it's live**, wait for `/healthz` to report your commit (works while games are closed):
  ```bash
  want=$(git rev-parse HEAD)
  until curl -s https://<id>.<domain>/healthz | grep -q "$want"; do sleep 20; done; echo "live: $want"
  ```
  This needs `/healthz` to report the version (the template's does).
- **Need it sooner** (e.g. a bug mid-party)? Ask the server owner to update it by hand. That ends any round in progress.
- **Running the workflow from another branch** (**Actions → Publish → Run workflow**) publishes that branch as `:latest`, picked up like any update. The next push to `main` replaces it.
- **Deploy now** (in **Run workflow**) is off. It only publishes and prints a warning.
- **Rolling back:** push a fix or revert to `main`. In a hurry, ask the server owner to pin the last good build (`:sha-<commit>`).

## When the rules change

New rules reach your game as an issue in its repo, labeled `slopbox-notice`.
- Each says what to do and why. How your game does it is up to you.
- Done: close it with a note on what changed. Doesn't fit your game: comment why, then close it.
- The server owner tracks every game's issue from one hub issue.

**Sending a notice** (server owner): in the same pull request as the rule, add `notices/<date>-<topic>.md`: a `# Title` line, then what to do and why. After it merges:
```bash
node scripts/send-notice.js notices/<file>.md --dry-run   # lists what it would open
node scripts/send-notice.js notices/<file>.md
```
It opens an issue in each game's repo and the template, and a hub issue linking them. Rerun it when a game joins; repos that have the issue are skipped.

## Changing or removing your game on the server

How the game runs on the server needs a hub pull request:
- a new setting or secret
- saved data (a volume)
- a different port
- more memory
- renaming or removing the game

Code changes don't; push to your repo.

**Renaming:** change the id in your publish workflow first, publish, and make the new package public. Then open the hub pull request. The old game keeps running until it merges.

Saved data stays on the server:
- **Removing a game** keeps its volume. The server owner can delete it with `docker volume rm slopboxhub_<id>-data`.
- **Renaming a game** gives it a new, empty `<new-id>-data`. Ask the server owner to copy the old data if needed.
- **Changing your image's user** after the volume exists leaves it owned by the old user, so the game can't save (Docker copies the owner only on creation). Ask the server owner to fix the owner or delete the volume.

## When you need the server owner

| You need | Why only they can |
|---|---|
| An invite to `slop-box` | Org owners send invites. |
| Repo creation in the org, if off | It's an org setting. |
| Your package made public, if you can't | It may need org-owner rights. |
| Your hub pull request approved | Only they can merge to the hub. The server applies it after. |
| Restoring, copying or wiping saved data | The volume is only on the server. |
| Secrets or settings on the server | They live in the server's `.env`. |
| The domain, and games opened for a test | The domain is kept out of repos; only the host opens games. |
| An immediate update or rollback | Updates otherwise wait for the server's check or the party's end. |
| Your game's server logs | You don't have server access. |

## Changing the hub itself

Open a pull request. Every change needs the server owner's approval ([.github/CODEOWNERS](.github/CODEOWNERS)), because the hub decides what runs on the server and who can reach it.
