'use strict';
// Open rooms per game, for the landing page's "Join Room" / "Start New Room" buttons.
//
// Each game answers GET /rooms with {"rooms":["ABCD", ...]} (GAME_CONTRACT.md, Rooms). The hub asks
// through Caddy, with the game's Host header and a gate pass of its own, so the request passes the
// party gate like a player's would: games answer while open and in the grace period, not when closed.
// The landing page only ever gets counts. Codes stay on the server, and /join uses them to send a
// player straight into a game's only room.

const http = require('http');

const CODE_RE = /^[A-Z]{4}$/;

function createRooms({ proxy, hostFor, cookie = () => '', ttlMs = 5000, timeoutMs = 2000, now = Date.now }) {
  const cache = new Map(); // id -> { at, codes (array, or null when the game didn't answer) }
  const pending = new Map(); // id -> promise, so a burst of page loads asks each game once

  function ask(id) {
    return new Promise((resolve) => {
      if (!proxy) return resolve(null);
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const req = http.get(`${proxy}/rooms`, {
        headers: Object.assign({ Host: hostFor(id), Accept: 'application/json' }, cookie() ? { Cookie: cookie() } : {}),
        timeout: timeoutMs,
      }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return finish(null); }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; if (body.length > 20000) { req.destroy(); finish(null); } });
        res.on('end', () => {
          try {
            const list = JSON.parse(body).rooms;
            if (!Array.isArray(list)) return finish(null);
            finish([...new Set(list.map((c) => String(c).toUpperCase()).filter((c) => CODE_RE.test(c)))]);
          } catch { finish(null); }
        });
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
    });
  }

  // The open room codes of one game, or null if it didn't answer (closed, down, or no /rooms yet).
  function codes(id) {
    const hit = cache.get(id);
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.codes);
    if (pending.has(id)) return pending.get(id);
    const p = ask(id).then((c) => {
      cache.set(id, { at: now(), codes: c });
      pending.delete(id);
      return c;
    });
    pending.set(id, p);
    return p;
  }

  // { <id>: <number of open rooms> | null } for every game id given.
  async function counts(ids) {
    const lists = await Promise.all(ids.map(codes));
    const out = {};
    ids.forEach((id, i) => { out[id] = lists[i] ? lists[i].length : null; });
    return out;
  }

  return { codes, counts };
}

module.exports = { createRooms, CODE_RE };
