'use strict';
// Open rooms per game, for the landing page's "Join Room" / "Start New Room" buttons.
//
// Each game answers GET /rooms with {"rooms":["ABCD", ...]} (GAME_CONTRACT.md, Rooms). The hub asks
// through Caddy, with the game's Host header and a gate pass of its own, so the request passes the
// party gate like a player's would: games answer while open and in the grace period, not when closed.
// The landing page only ever gets counts. Codes stay on the server: /join uses them to send a player
// straight into a game's only room, and /find-room to say which game has the code a player typed.

const http = require('http');

const CODE_RE = /^[A-Z]{4}$/;

function createRooms({ proxy, hostFor, cookie = () => '', token = '', ttlMs = 5000, timeoutMs = 2000, now = Date.now }) {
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
  // fresh skips the cache, for when a room opened in the last few seconds matters.
  function codes(id, { fresh = false } = {}) {
    const hit = cache.get(id);
    if (!fresh && hit && now() - hit.at < ttlMs) return Promise.resolve(hit.codes);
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

  // Asks a game to close one of its rooms (POST /rooms/<code>/close with the shared token), for the
  // host's Close button on the admin page. Resolves with 'closed', 'gone' (no such room), 'off'
  // (no token or proxy here) or 'failed' (refused, an error, or the game can't close rooms yet).
  function close(id, code) {
    return new Promise((resolve) => {
      if (!proxy || !token) return resolve('off');
      let done = false;
      const finish = (v) => { if (!done) { done = true; cache.delete(id); resolve(v); } };
      const req = http.request(`${proxy}/rooms/${code}/close`, {
        method: 'POST',
        headers: Object.assign({ Host: hostFor(id), Authorization: `Bearer ${token}`, 'Content-Length': 0 },
          cookie() ? { Cookie: cookie() } : {}),
        timeout: timeoutMs,
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { if (body.length < 2000) body += c; });
        res.on('end', () => {
          if (res.statusCode === 200) return finish('closed');
          // A 404 from a game that can close rooms says so in JSON; any other 404 means it can't.
          let ok = null;
          try { ok = JSON.parse(body).ok; } catch {}
          finish(res.statusCode === 404 && ok === false ? 'gone' : 'failed');
        });
      });
      req.on('timeout', () => { req.destroy(); finish('failed'); });
      req.on('error', () => finish('failed'));
      req.end();
    });
  }

  return { codes, counts, close };
}

module.exports = { createRooms, CODE_RE };
