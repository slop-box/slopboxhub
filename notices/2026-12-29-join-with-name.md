# Join with the name from the Slop Box page

The Slop Box page now asks for a room code and name, then opens `/?room=<code>&player=<name>` in your game. Until your game reads `player`, players type their name twice.

- Join that room at once under that name. It's URL-encoded, 1–10 characters.
- If joining fails, show the usual `/?room=<code>` page with the name filled in and the reason.
- A phone already in that room rejoins under its old name.
- Remove `player` from the address after reading it (`history.replaceState`).

Rule: 15 in [GAME_CONTRACT](https://github.com/slop-box/slopboxhub/blob/main/GAME_CONTRACT.md#rooms).
