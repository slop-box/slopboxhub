'use strict';
// Update lock and manual deploys (PLAN.md Step 11), including the host's Force deploy.
//
// Watchtower runs each Slop Box container's pre-update hook just before updating it. The hook asks
// /update-allowed, and exits 75 ("skip for now") unless the answer is yes. The answer is yes when
// games are closed, or when a manual deploy for that game is running. Every answer is recorded, so
// the admin page can show each game's last update and the scheduled updates skipped during a party.

const fs = require('fs');
const path = require('path');

const DEPLOY_TIMEOUT_MS = 10 * 60e3;
// A new version seen this soon after the hook let an update through is that update.
const HOOK_GRACE_MS = 10 * 60e3;

function createUpdates({ dataDir, gatePhase, watchtowerUrl, watchtowerToken, now = Date.now }) {
  // games[id] = {
  //   last:    { at, kind }  the last update: 'scheduled' or 'manual' when the hook let it through,
  //            'by hand' or 'first seen' when only sawVersion() noticed it
  //   version: the commit the game last reported
  //   skipped: { count, first, last }                scheduled updates skipped since then
  //   deploy:  { state, started, finished, message, hookAt, forced?, roomsClosed? }  the latest manual deploy
  //            (forced: the host's Force deploy; roomsClosed: rooms the hub closed just before the restart)
  // }
  const file = path.join(dataDir, 'updates.json');
  const state = { blockDeploys: false, games: {} };
  try {
    Object.assign(state, JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Couldn't read ${file}: ${e.message}`);
  }
  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(state));
    } catch (e) {
      console.error(`Couldn't save ${file}: ${e.message}`);
    }
  }
  const entry = (id) => state.games[id] || (state.games[id] = {});

  // A deploy still "running" at startup was cut off by a hub restart. When the hub deploys itself,
  // that's expected: Watchtower ran the hook (hookAt), then replaced this container.
  let recovered = false;
  for (const g of Object.values(state.games)) {
    const d = g.deploy;
    if (!d || d.state !== 'running') continue;
    recovered = true;
    d.finished = now();
    if (d.hookAt) Object.assign(d, { state: 'updated', message: 'Updated. Watchtower restarted it.' });
    else Object.assign(d, { state: 'failed', message: 'The hub restarted before Watchtower started the update. Try again.' });
  }
  if (recovered) save();

  // The hook's question. Returns { ok, reason }.
  function allowed(id) {
    const g = entry(id);
    const t = now();
    let reason;
    if (g.deploy && g.deploy.state === 'running') {
      g.deploy.hookAt = t;
      g.last = { at: t, kind: 'manual' };
      reason = 'manual deploy';
    } else if (gatePhase() === 'closed') {
      g.last = { at: t, kind: 'scheduled' };
      reason = 'games are closed';
    } else {
      const s = g.skipped || { count: 0, first: t };
      g.skipped = { count: s.count + 1, first: s.first, last: t };
      save();
      return { ok: false, reason: `games are ${gatePhase() === 'open' ? 'open' : 'still in their grace period'}` };
    }
    delete g.skipped;
    save();
    return { ok: true, reason };
  }

  // The commit a game is running. Catches what the hook can't: a new game's first start, and updates
  // by hand (docker compose pull).
  function sawVersion(id, sha, at = now()) {
    const g = entry(id);
    const old = g.version;
    if (old === sha) return;
    g.version = sha;
    // A short hash and the full one can be the same commit.
    const changed = old ? !(old.startsWith(sha) || sha.startsWith(old)) : !g.last;
    if (changed && !(g.last && at - g.last.at < HOOK_GRACE_MS)) {
      g.last = { at, kind: old ? 'by hand' : 'first seen' };
      delete g.skipped;
    }
    save();
  }

  // Ask Watchtower to update these images now, in one run: targets is [{ id, image }]. Resolves with
  // each game's finished deploy record, in the same order. A game whose deploy is already running
  // joins that one. Watchtower only runs a game's hook (and restarts it) when a newer image is waiting.
  const running = new Map();
  function deployMany(targets, { forced = false } = {}) {
    const fresh = targets.filter((t) => !running.has(t.id));
    if (fresh.length) {
      const records = fresh.map(({ id }) => {
        const d = { state: 'running', started: now(), finished: null, message: 'Waiting for Watchtower.', hookAt: null };
        if (forced) d.forced = true;
        entry(id).deploy = d;
        return d;
      });
      save();
      const done = (async () => {
        try {
          // Watchtower answers once the run is done. The image filter (comma-separated) keeps it to these games.
          const images = fresh.map((t) => encodeURIComponent(t.image)).join(',');
          const r = await fetch(`${watchtowerUrl}/v1/update?image=${images}`, {
            headers: { Authorization: `Bearer ${watchtowerToken}` },
            signal: AbortSignal.timeout(DEPLOY_TIMEOUT_MS),
          });
          const body = (await r.text()).trim().slice(0, 300);
          if (!r.ok) throw new Error(`Watchtower answered ${r.status}${body ? `: ${body}` : ''}`);
          for (const d of records) {
            if (d.hookAt) Object.assign(d, { state: 'updated', message: 'Updated. Watchtower pulled the new image and restarted it.' });
            else Object.assign(d, {
              state: 'current',
              message: 'Nothing to update: the server already had this image. ' +
                '(If it should have, check Watchtower has WATCHTOWER_LIFECYCLE_HOOKS=true.)',
            });
          }
        } catch (e) {
          const why = e.name === 'TimeoutError' ? `Watchtower didn’t finish within ${DEPLOY_TIMEOUT_MS / 60e3} minutes.`
            : e.message.startsWith('Watchtower answered') ? e.message
            : `Couldn’t reach Watchtower at ${watchtowerUrl}: ${(e.cause && e.cause.code) || e.message}`;
          for (const d of records) Object.assign(d, { state: 'failed', message: why });
        }
        for (const d of records) d.finished = now();
        for (const { id } of fresh) running.delete(id);
        save();
      })();
      fresh.forEach(({ id }, i) => running.set(id, done.then(() => records[i])));
    }
    return Promise.all(targets.map((t) => running.get(t.id)));
  }
  const deploy = (id, image) => deployMany([{ id, image }]).then(([d]) => d);

  // The hub closed `count` of this game's rooms just before Watchtower restarted it.
  function roomsClosed(id, count) {
    const d = state.games[id] && state.games[id].deploy;
    if (!d || d.state !== 'running' || !count) return;
    d.roomsClosed = (d.roomsClosed || 0) + count;
    save();
  }

  return {
    allowed,
    sawVersion,
    deploy,
    deployMany,
    roomsClosed,
    isRunning: (id) => running.has(id),
    deployStatus: (id) => (state.games[id] && state.games[id].deploy) || null,
    get blocked() { return !!state.blockDeploys; },
    setBlocked(on) { state.blockDeploys = !!on; save(); },
    info: (id) => state.games[id] || {},
  };
}

module.exports = { createUpdates };
