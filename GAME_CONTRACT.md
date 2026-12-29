# Game contract

Every Slop Box game follows these rules, so the hub can run, route, gate and update any game the same way without knowing how it works inside.

## Identity

1. **One id.** Lowercase letters and digits, no hyphens, e.g. `quickpic`. `hub`, `www`, `caddy` and `cloudflared` are taken. The id is used everywhere:

   | Where | Value |
   |---|---|
   | Address | `https://<id>.<domain>` |
   | Image | `ghcr.io/slop-box/<id>` |
   | Service in the hub's `docker-compose.yml` | `<id>` |
   | Saved data on the server | Docker volume `<id>-data` at `/app/data` |
   | `games.json` entry | `"id": "<id>"` |

## Container

2. **One container**, built from the repo's `Dockerfile` and published by the shared workflow to `ghcr.io/slop-box/<id>`.
3. **Listens on `$PORT`**, any default. Caddy reaches the game by name on the `slopbox` network, so no host port is published.
4. **Runs as a non-root user** and saves only to `/app/data`. A game that saves data also needs:
   - **`/app/data` created and owned by that user** in the Dockerfile, e.g. `RUN mkdir -p /app/data && chown node:node /app/data` before `USER node`. The server's volume starts as a copy of that folder, owner included; otherwise it belongs to root and the game can't save.
   - **No default files in `/app/data`.** Docker copies it into the volume only once, when it's created, so later files never appear. Keep defaults elsewhere and create them in `/app/data` at startup if missing.
5. **Has `sh` and Node 18+.** The update lock runs `node -e "fetch(...)"` inside the container. Every `node:` image has both.
6. **Has the Watchtower label** in the final stage:
   ```dockerfile
   LABEL com.centurylinklabs.watchtower.enable="true"
   ```
7. **`GET /healthz` returns `200`** once ready, and the Dockerfile's `HEALTHCHECK` uses it.
   - It should report its commit, e.g. `{"ok":true,"version":"<commit>"}`, which the admin page shows with the commit message. The publish workflow passes it as the `GIT_SHA` build argument (`ARG GIT_SHA` then `ENV GIT_SHA=$GIT_SHA`).
   - `/healthz` is the one path the party gate lets through while games are closed, so it must reveal nothing else.
8. **Secrets come from environment variables**, never files in the image. Images are public.

## Pages

9. **Players start at `/`.** A TV is optional; if used, its page is `/tv`. The `games.json` tags say whether the TV is required, optional or unused ([Tags](CONTRIBUTING.md#tags)). Extra device pages are fine (QuickPic's `/draw` for its tablet).
10. **Works behind HTTPS and a proxy.** The browser is on `https://`; the container sees plain HTTP from Caddy.
    - Build every URL from `location.origin`. Never hard-code a host, port or `http://`.
    - Open WebSockets with `(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'`.
    - Join QR codes use `PUBLIC_URL` if set, otherwise `location.origin`.
11. **Root paths are fine** (`/style.css`, `/ws`). Each game owns its subdomain.
12. **Admin and debug features stay behind an environment variable** (like QuickPic's `ADMIN_PASSWORD`), because the game is on the internet while games are open.

## Rooms

Each game card on the Slop Box page has **Join Room** and a count of open rooms. The TV version (`<domain>/tv`) adds **Start New Room**, as does the phone version for `no-tv` games. The admin page lists every room code. These rules make that work; the [game template](https://github.com/slop-box/game-template) already follows them.

13. **Every game runs in rooms.** A room is one game with a 4-letter code (`A`–`Z`); one server runs several. The device that starts it creates the room: the TV, or a phone in a phone-only game. A room closes when that device taps **Leave room**, or a while after it goes away.
14. **`GET /rooms` lists open rooms** as `{"rooms":["BKTZ","QWRP"]}`, with `Cache-Control: no-store`.
    - It's behind the party gate like any request, so it answers only while games are open. The hub asks through Caddy with its own pass, at most every few seconds.
    - The Slop Box page shows only counts. Only the admin page shows codes.
    - **`POST /rooms/<code>/close` closes that room for everyone**, like **Leave room** on the creating device. The host uses it from the admin page. It requires `Authorization: Bearer <SLOPBOX_ROOMS_TOKEN>` (the compose file gives the game that variable; the hub sends the same value). Answer `200` when closed, `404` with `{"ok":false}` for no such room (codes ignore case), and `403` for a missing or wrong token, or when the variable isn't set.
15. **Addresses take these parameters:**

    | Address | What it does | Used by |
    |---|---|---|
    | `/?room=<code>` | The phone page for that room, no code to type. A phone already in that room (reload, or rescan) rejoins at once under its name. For any other room it asks for a name, with an empty box (never a name from an earlier room) and a way to pick another room. Codes ignore case. | **Join Room**, the TV's join QR code |
    | `/?room=<code>&player=<name>` | Joins that room at once under that name (URL-encoded, 1–12 characters). If joining fails, shows the `/?room=<code>` page with the name filled in and the reason. A phone already in that room rejoins under its old name. Drop `player` from the address after reading it. | The Slop Box page's join form |
    | `/tv?new=1` | The TV page opens a new room at once, skipping any title screen. | **Start New Room** (TV games) |
    | `/?new=1` | The phone page starts a new room (phone-only games, and TV-optional games without a TV). | **Start New Room** (`no-tv` games) |

    The party gate keeps `room` and `player` when it sends a new phone through `/pass`.

    Drop `new=1` once the room is open (`history.replaceState`), so a reload returns to that room instead of opening another.
16. **Every screen in a room has a Leave room button** that goes back to the Slop Box page. On the creating device it closes the room for everyone; other screens just leave.
    - The Slop Box page is the game's address minus its first label: `https://<id>.<domain>` → `https://<domain>/`. Derive it from `location`; never hard-code it.
    - Running alone (`localhost` or a LAN IP) there's no Slop Box page, so go to the game's own start page.
    - Closing a room should need a secret only the creating device has (the template's `host`), so players can't close others' rooms.

A game without `/rooms` still works, but its **Join Room** stays grayed out because the hub can't tell if rooms are open. Players scan the TV's QR code instead.

## Development

17. **Runs alone with `npm start`.** No hub, Docker or server needed to work on a game.
18. **Pushing to `main` publishes the image.** The server picks it up at Watchtower's next run, unless games are open. (**Deploy now**, for an immediate server update, isn't turned on yet.)

## Players

19. **A phone keeps its name only for its current room.** Phones get passed around.
    - Save the room code and name together on join. Rejoin under the saved name only if the code matches (rule 15).
    - Forget both when the room closes or the player leaves.
    - The template's `public/phone.js` does this.
20. **Names are 12 characters at most.**
    - Set `maxlength="12"` on the name box, and cut to 12 on the server too: `Array.from(name.trim()).slice(0, 12).join('')`.
    - Check that `WWWWWWWWWWWW` fits everywhere a name shows.
21. **When a timer ends on a text box, submit what's typed,** as if the player pressed Submit.
    - The phone's timer can lag. Have the server wait about a second for late answers, or send drafts as players type.
    - Your game decides what an empty answer means.

## TV

22. **Keep TV page code plain.** Older TV browsers (LG webOS 6 ≈ Chrome 79) lack newer JavaScript and CSS.
23. **Recommended: support the TV remote.** Copy [`public/tv-remote.js`](https://github.com/slop-box/game-template/blob/main/public/tv-remote.js) from the template unchanged and load it before your TV script.
    - OK goes full screen, Back asks "Press Back again to leave", and the TV stays awake.
    - If your TV page has menus or zoomed views, close them on Back with `TvRemote.init({ onBack })` (see the file's header).
