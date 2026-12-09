# Game contract

Every Slop Box game follows these rules. They let the hub run, route, gate and update any game the same way, without knowing anything about how the game works inside. QuickPic and DebateBros already follow most of them.

## Identity

1. **One id.** Lowercase letters, digits and hyphens, e.g. `quickpic`. `hub`, `www`, `caddy` and `cloudflared` are taken. The id is used everywhere:

   | Where | Value |
   |---|---|
   | Address | `https://<id>.<domain>` |
   | Image | `ghcr.io/slop-box/<id>` |
   | Service name in the hub's `docker-compose.yml` | `<id>` |
   | Saved data on the server | Docker volume `<id>-data`, mounted at `/app/data` |
   | Entry in `games.json` | `"id": "<id>"` |

## Container

2. **One container**, built from a `Dockerfile` in the game's repo and published by the shared workflow to `ghcr.io/slop-box/<id>`.
3. **Listens on `$PORT`.** Pick any default. Caddy reaches the game by name on the `slopbox` Docker network, so no host port is ever published.
4. **Runs as a non-root user.** Anything saved goes in `/app/data`, and nowhere else. A game that saves data also needs these two things:
   - **The Dockerfile creates `/app/data` owned by that user**, e.g. `RUN mkdir -p /app/data && chown node:node /app/data` before `USER node`. On the server, the game's data volume starts as a copy of that folder, owner included. Without it, the volume belongs to root, and the game can't save.
   - **No default files ship in `/app/data`.** Docker copies the folder into the volume only once, when the volume is created, so files a later image adds there never appear. Keep defaults elsewhere in the image, and create them in `/app/data` at startup if they're missing.
5. **Has `sh` and Node 18 or newer in the image.** The update lock runs `node -e "fetch(...)"` inside the container. Every `node:` base image has both.
6. **Has the Watchtower label** in the final Dockerfile stage:
   ```dockerfile
   LABEL com.centurylinklabs.watchtower.enable="true"
   ```
7. **`GET /healthz` returns `200`** once the game is ready, and the Dockerfile's `HEALTHCHECK` uses it.
   - It should also report the commit it was built from, e.g. `{"ok":true,"version":"<commit>"}`. The host's admin page shows it, with the commit's message from GitHub. The publish workflow passes the commit in as the `GIT_SHA` build argument (`ARG GIT_SHA` then `ENV GIT_SHA=$GIT_SHA` in the Dockerfile).
   - `/healthz` is the one path the party gate lets through while games are closed, so it must not reveal anything else.
8. **Secrets come from environment variables**, never from files in the image. Images are public.

## Pages

9. **Players start at `/`.** A TV is optional. If the game uses one, its page is at `/tv`. Its `games.json` tags say whether the TV is required, optional or not used (Tags in [CONTRIBUTING.md](CONTRIBUTING.md#tags)). Extra device pages are fine (QuickPic has `/draw` for its tablet).
10. **Works behind HTTPS and a proxy.** The browser is on `https://`, but the container only sees plain HTTP from Caddy.
    - Build every URL from `location.origin`. Never hard-code a host, port or `http://`.
    - Open WebSockets with `(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'`.
    - Join QR codes use `PUBLIC_URL` if it's set, otherwise `location.origin`.
11. **Root paths are fine** (`/style.css`, `/ws`). Each game has its own subdomain, so it owns every path.
12. **Admin and debug features stay behind an environment variable** (like QuickPic's `ADMIN_PASSWORD`), because the game is reachable from the internet while games are open.

## Rooms

Each game card on the Slop Box page has a **Join Room** button and shows how many rooms the game has open. The TV's version of the page (`<domain>/tv`) adds **Start New Room**. A `no-tv` game shows **Start New Room** on the phone page too, since a phone is the only place it can start a room. The host's admin page lists every open room code. These rules make that work. The [game template](https://github.com/slop-box/game-template) already follows them.

13. **Every game runs in rooms.** A room is one separate game with a 4-letter code (`A`–`Z`), and one server runs several rooms at once. The device that starts the game creates the room: the TV, or a phone in a phone-only game. A room closes when that device leaves it with **Leave room**, or a while after it goes away.
14. **`GET /rooms` lists the open rooms**, as `{"rooms":["BKTZ","QWRP"]}`, with `Cache-Control: no-store`.
    - It answers through the party gate like any other request, so it only answers while games are open. The hub asks it through Caddy with its own gate pass, every few seconds at most.
    - The Slop Box page only ever shows how many rooms are open. Only the host's admin page shows the codes.
    - **`POST /rooms/<code>/close` closes that room for everyone**, like **Leave room** on the device that created it. The host uses it from the admin page. It needs `Authorization: Bearer <SLOPBOX_ROOMS_TOKEN>`: the compose file gives the game that variable, and the hub sends the same value. Answer `200` when the room closes, `404` with `{"ok":false}` when there's no room with that code (codes ignore case), and `403` for a missing or wrong token, or when the variable isn't set.
15. **The game's addresses take these parameters:**

    | Address | What it does | Used by |
    |---|---|---|
    | `/?room=<code>` | The phone page for that room, with no code to type. A phone that was already in that room (a reload, or scanning the same code again) rejoins straight away under its name. For any other room it asks only for a name, with an empty name box (never a name saved from an earlier room) and a way to pick a different room. Codes ignore case. | **Join Room**, and the TV's join QR code |
    | `/tv?new=1` | The TV page opens a new room straight away, skipping any title screen. | **Start New Room** (TV games) |
    | `/?new=1` | The phone page starts a new room (phone-only games, and TV-optional games played without a TV). | **Start New Room** (`no-tv` games) |

    The TV's join QR code links to `/?room=<code>`, so scanning it puts the phone in that room. The party gate keeps the code when it sends a new phone through `/pass`.

    Drop `new=1` from the address once the room is open (`history.replaceState`), so a reload goes back to that room instead of opening another one.
16. **Every screen in a room has a Leave room button.** It leaves the room and goes back to the Slop Box page. On the device that created the room, it closes the room for everyone in it. Phones and other screens only leave.
    - The Slop Box page is the game's own address minus its first label: `https://<id>.<domain>` goes to `https://<domain>/`. Work it out from `location`, never hard-code it.
    - Running on its own (`localhost`, or an IP address on the home network) there's no Slop Box page, so go to the game's own start page instead.
    - Closing a room should need a secret that only the creating device has (the template's `host`), so a player can't close someone else's room.

A game that doesn't answer `/rooms` yet still works, but its **Join Room** stays grayed out, because the hub can't tell whether any rooms are open. Players join by scanning the TV's QR code instead.

## Development

17. **Runs on its own with `npm start`.** Nobody should need the hub, Docker or the server to work on a game.
18. **Pushing to `main` publishes the image.** The server picks it up on Watchtower's next scheduled run, unless games are open. (**Deploy now**, for testing on the server right away, isn't turned on yet.)
