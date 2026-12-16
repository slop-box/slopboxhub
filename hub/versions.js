'use strict';
// Which commit each game is running, for the admin page's Updates panel and the landing page's order.
//
// Every game answers GET /healthz with {"ok":true,"version":"<commit>"} (GAME_CONTRACT.md, rule 7).
// The hub asks through Caddy with the game's Host header. Caddy lets /healthz past the party gate,
// so this works while games are closed too. The commit's message and date come from GitHub's API,
// using the game's repo from games.json, without a token, so only public repos get one. A commit never
// changes, so each one is looked up once.

const http = require('http');

const SHA_RE = /^[0-9a-f]{7,40}$/;

function createVersions({
  proxy, hostFor, githubApi = 'https://api.github.com',
  ttlMs = 60e3, failTtlMs = 10 * 60e3, timeoutMs = 3000, now = Date.now,
}) {
  const running = new Map(); // id -> { at, value, promise of the commit hash (or null) }
  const commits = new Map(); // "<owner>/<repo>@<sha>" -> { at, value, promise of { sha, message, date, url } or null }

  // The commit a game reports, as a lowercase hash, or null (no answer, or not a commit, e.g. "dev").
  // DebateBros-style "sha-1234567" is fine too.
  function askHealth(id) {
    return new Promise((resolve) => {
      if (!proxy) return resolve(null);
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const req = http.get(`${proxy}/healthz`, {
        headers: { Host: hostFor(id), Accept: 'application/json' },
        timeout: timeoutMs,
      }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return finish(null); }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; if (body.length > 5000) { req.destroy(); finish(null); } });
        res.on('end', () => {
          try {
            const v = String(JSON.parse(body).version || '').trim().toLowerCase().replace(/^sha-/, '');
            finish(SHA_RE.test(v) ? v : null);
          } catch { finish(null); }
        });
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
    });
  }

  // "https://github.com/slop-box/QuickPic" -> "slop-box/QuickPic", or null.
  function repoPath(repo) {
    const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(repo || '').trim());
    return m ? `${m[1]}/${m[2]}` : null;
  }

  // { sha, message (first line), date, url } for one commit, or null if GitHub didn't say
  // (private repo, unknown commit, rate limit, no network).
  async function askGithub(repo, sha) {
    try {
      const r = await fetch(`${githubApi}/repos/${repo}/commits/${sha}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'slopbox-hub' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!r.ok) return null;
      const c = await r.json();
      const message = String((c.commit && c.commit.message) || '').split('\n')[0].trim();
      const date = Date.parse((c.commit && ((c.commit.committer && c.commit.committer.date) || (c.commit.author && c.commit.author.date))) || '');
      return { sha: String(c.sha || sha), message, date: Number.isFinite(date) ? date : null, url: c.html_url || null };
    } catch {
      return null;
    }
  }

  // Caches a promise per key. Answers stay for ttl, failures (null) for failTtl.
  function cached(map, key, ttl, failTtl, make) {
    const hit = map.get(key);
    const t = now();
    if (hit && t - hit.at < (hit.value === null ? failTtl : ttl)) return hit.promise;
    const entry = { at: t, value: undefined, promise: null };
    entry.promise = make().then((v) => { entry.value = v; return v; });
    map.set(key, entry);
    return entry.promise;
  }

  function commit(repo, sha) {
    const path = repoPath(repo);
    if (!path || !SHA_RE.test(sha)) return Promise.resolve(null);
    return cached(commits, `${path}@${sha}`, Infinity, failTtlMs, () => askGithub(path, sha));
  }

  // What one game is running: { sha, message, date, url } (message, date and url may be null when
  // GitHub didn't say), or null when the game didn't report a commit.
  // sha skips asking the game, for the hub itself, which knows its own commit.
  async function info(id, repo, sha) {
    const head = sha ? String(sha).trim().toLowerCase()
      : await cached(running, id, ttlMs, ttlMs, () => askHealth(id));
    if (!head || !SHA_RE.test(head)) return null;
    const c = await commit(repo, head);
    if (c) return c;
    // GitHub didn't say. A full hash still makes a working link to the commit.
    const path = repoPath(repo);
    return { sha: head, message: null, date: null, url: path && head.length === 40 ? `https://github.com/${path}/commit/${head}` : null };
  }

  return { info, repoPath, askHealth };
}

module.exports = { createVersions };
