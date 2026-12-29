'use strict';
// Slop Box hub: the landing page at <domain>, the party gate (PLAN.md Step 8), and the update lock
// and manual deploys (Step 11). Plain Node, no dependencies.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createGate } = require('./gate');
const { createUpdates } = require('./updates');
const { createRooms, CODE_RE } = require('./rooms');
const { createVersions } = require('./versions');

const PORT = Number(process.env.PORT) || 8080;
const DOMAIN = (process.env.SLOPBOX_DOMAIN || '').trim().toLowerCase();
// Where browsers reach the hub. Cloudflare serves HTTPS, but the hub only ever sees HTTP from Caddy.
const ORIGIN = process.env.HUB_ORIGIN || (DOMAIN ? `https://${DOMAIN}` : `http://localhost:${PORT}`);
const SECURE = ORIGIN.startsWith('https:');
const PUBLIC_DIR = path.join(__dirname, 'public');
// In the image games.json sits next to server.js; in the repo it's one folder up. On the server, compose
// points GAMES_FILE at the cloned repo, so a `git pull` updates the list without rebuilding the image.
const GAMES_FILE = process.env.GAMES_FILE ||
  (fs.existsSync(path.join(__dirname, 'games.json')) ? path.join(__dirname, 'games.json') : path.join(__dirname, '..', 'games.json'));
// GitHub username -> real name, for the cards' "by <dev>". Stays on the server, never in the repo:
// compose points ALIASES_FILE at aliases.json next to .env. Only a logged-in admin sees the names.
const ALIASES_FILE = process.env.ALIASES_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'aliases.json');
// One line per wrong admin password. Compose mounts it next to .env.
const LOGIN_LOG_FILE = process.env.LOGIN_LOG_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'login-failures.log');

const HOUR = 3600e3;
const gate = createGate({
  password: process.env.SLOPBOX_ADMIN_PASSWORD || '',
  secret: process.env.SLOPBOX_GATE_SECRET || '',
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  openMs: (Number(process.env.GATE_OPEN_HOURS) || 4) * HOUR,
  graceMs: (Number(process.env.GATE_GRACE_MINUTES) || 60) * 60e3,
});
const OPEN_MS = (Number(process.env.GATE_OPEN_HOURS) || 4) * HOUR;

// Updates. Devs' workflows call /deploy with SLOPBOX_DEPLOY_TOKEN; only the hub knows Watchtower's token.
const DEPLOY_TOKEN = process.env.SLOPBOX_DEPLOY_TOKEN || '';
const WATCHTOWER_TOKEN = process.env.WATCHTOWER_API_TOKEN || '';
const WATCHTOWER_URL = (process.env.WATCHTOWER_URL || 'http://watchtower:8080').replace(/\/+$/, '');
// Cloudflare gives up on a request after 100 s, so /deploy answers "running" after this and the
// workflow checks back.
const DEPLOY_WAIT_MS = (Number(process.env.DEPLOY_WAIT_SECONDS) || 60) * 1000;
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const updates = createUpdates({
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  gatePhase: () => gate.phase(),
  watchtowerUrl: WATCHTOWER_URL,
  watchtowerToken: WATCHTOWER_TOKEN,
});
// Rooms. The hub asks each game for its open rooms through Caddy (so the party gate applies), with
// Host: <id>.<domain>. Locally there's no Caddy: set ROOMS_PROXY to a game's address to try it out.
const ROOMS_PROXY = (process.env.ROOMS_PROXY || (DOMAIN ? 'http://caddy:80' : '')).replace(/\/+$/, '');
const ROOMS_TOKEN = process.env.SLOPBOX_ROOMS_TOKEN || '';
// The commit this image was built from. The publish workflow passes GIT_SHA as a build arg; running
// from a checkout shows "dev". Printed at the bottom of every page so you can tell an update landed.
const GIT_SHA = (process.env.GIT_SHA || '').trim();
const VERSION = GIT_SHA.slice(0, 7) || 'dev';
const rooms = createRooms({
  proxy: ROOMS_PROXY,
  hostFor: (id) => `${id}.${DOMAIN || 'localhost'}`,
  // The hub's own pass, so it can see rooms in the grace period too. Closed games still refuse it.
  cookie: () => (gate.phase() === 'closed' ? '' : `slopbox_pass=${encodeURIComponent(gate.newPass())}`),
  // Shared with every game, so the host can close a room from the admin page (GAME_CONTRACT.md, Rooms).
  token: ROOMS_TOKEN,
});
// Which commit each game runs, for the admin page: the game's /healthz through Caddy (no gate pass
// needed), then the commit's message and date from GitHub. No token, so private repos get no message;
// GitHub allows 60 lookups an hour, and each commit is only looked up once.
const HUB_REPO = process.env.HUB_REPO || 'https://github.com/slop-box/slopboxhub';
const versions = createVersions({
  proxy: ROOMS_PROXY,
  hostFor: (id) => `${id}.${DOMAIN || 'localhost'}`,
  githubApi: (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
});
// Each game lives at <scheme>://<id>.<hub host>.
const gameOrigin = (id) => ORIGIN.replace('://', `://${id}.`);

if (!DEPLOY_TOKEN || !WATCHTOWER_TOKEN) {
  console.warn('SLOPBOX_DEPLOY_TOKEN or WATCHTOWER_API_TOKEN is not set: manual deploys are off. The update lock still works.');
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---------- helpers ----------

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, Object.assign({
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  }, extra));
  res.end(body);
}
const redirect = (res, to, extra = {}) => send(res, 302, 'text/plain', '', Object.assign({ Location: to, 'Cache-Control': 'no-store' }, extra));

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a malformed cookie */ }
  }
  return out;
}

function cookie(name, value, { maxAge, domain } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`;
  if (SECURE) c += '; Secure';
  if (domain) c += `; Domain=${domain}`;
  if (maxAge != null) c += `; Max-Age=${Math.floor(maxAge / 1000)}`;
  return c;
}

const clientIp = (req) => req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?';

// At most `max` calls per `ms` per key.
function limiter(max, ms) {
  const hits = new Map();
  return (key) => {
    const t = Date.now();
    const recent = (hits.get(key) || []).filter((x) => t - x < ms);
    recent.push(t);
    hits.set(key, recent);
    if (hits.size > 1000) for (const [k, v] of hits) if (t - v[v.length - 1] > ms) hits.delete(k);
    return recent.length <= max;
  };
}

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const tokenOk = (given, expected) => !!expected && crypto.timingSafeEqual(digest(given), digest(expected));

function readForm(req, cb) {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 10000) req.destroy();
  });
  req.on('end', () => cb(new URLSearchParams(body)));
}

// Only send people on to Slop Box addresses, never to another site.
function safeNext(next) {
  if (!next) return null;
  if (!DOMAIN) return next.startsWith('/') && !next.startsWith('//') ? next : null;
  try {
    const u = new URL(next);
    const ok = (u.protocol === 'https:' || u.protocol === 'http:') &&
      (u.hostname === DOMAIN || u.hostname.endsWith('.' + DOMAIN));
    return ok ? u.href : null;
  } catch { return null; }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const versionTag = () => `<p class="version"${GIT_SHA ? ` title="${esc(GIT_SHA)}"` : ''}>Version ${esc(VERSION)}</p>`;

function page(title, body, scripts = []) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#181b21">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main class="narrow">
  <header><a class="logo-link" href="/"><h1><img class="logo-mark" src="/icon.svg" alt="" width="64" height="64">Slop<span>Box</span></h1></a></header>
${body}
  <footer>${versionTag()}</footer>
</main>
${scripts.map((s) => `<script src="${s}"></script>`).join('\n')}
</body>
</html>`;
}

// ---------- games.json ----------

// Re-read whenever it changes on disk. A broken edit keeps serving the last good copy.
let games = { mtimeMs: -1, list: [] };
function loadGames() {
  try {
    const { mtimeMs } = fs.statSync(GAMES_FILE);
    if (mtimeMs !== games.mtimeMs) {
      const list = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
      if (!Array.isArray(list)) throw new Error('games.json must be a JSON array');
      games = { mtimeMs, list: list.filter((g) => g && typeof g.id === 'string') };
    }
  } catch (e) {
    console.error(`Couldn't read ${GAMES_FILE}: ${e.message}. Serving the last good copy.`);
  }
  return games;
}
// Re-read whenever it changes on disk, like games.json. No file means no aliases. Keys ignore case.
let aliases = { mtimeMs: -1, map: new Map() };
function loadAliases() {
  let mtimeMs;
  try { ({ mtimeMs } = fs.statSync(ALIASES_FILE)); } catch { aliases = { mtimeMs: -1, map: new Map() }; return aliases.map; }
  if (mtimeMs === aliases.mtimeMs) return aliases.map;
  try {
    const obj = JSON.parse(fs.readFileSync(ALIASES_FILE, 'utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('must be a JSON object: {"<github username>": "<name>"}');
    const map = new Map();
    for (const [k, v] of Object.entries(obj)) if (typeof v === 'string' && v.trim()) map.set(k.toLowerCase(), v.trim());
    aliases = { mtimeMs, map };
  } catch (e) {
    console.error(`Couldn't read ${ALIASES_FILE}: ${e.message}. Serving the last good copy.`);
  }
  return aliases.map;
}

// The landing page's order: the game whose new version went live most recently comes first (its last
// update, as on the admin page). Games with no update recorded follow,
// in games.json order. ALWAYS_LAST games go at the very end, whatever their updates.
const ALWAYS_LAST = ['scoreboard'];
// Each game's dev is a GitHub username from games.json. A logged-in admin, or a device the admin
// picked (admin page, Dev names), sees the name from aliases.json instead.
function gamesBody(admin = false) {
  const lastUpdate = (g) => { const u = updates.info(g.id).last; return u ? u.at : 0; };
  const names = admin ? loadAliases() : new Map();
  const list = loadGames().list.slice().sort((a, b) =>
    (ALWAYS_LAST.includes(a.id) - ALWAYS_LAST.includes(b.id)) || (lastUpdate(b) - lastUpdate(a))) // sort keeps ties in file order
    .map((g) => (g.dev && names.has(g.dev.toLowerCase()) ? Object.assign({}, g, { dev: names.get(g.dev.toLowerCase()) }) : g));
  return JSON.stringify(list);
}
// Browsers cap cookies at 400 days, so a names device gets its cookie renewed on every visit.
const NAMES_MS = 400 * 24 * HOUR;
const namesCookie = (on) => cookie('slopbox_names', on ? gate.newNamesDevice() : '', { maxAge: on ? NAMES_MS : 0 });
function gamesRoute(req, res) {
  const c = cookies(req);
  const device = gate.namesValid(c.slopbox_names);
  // private: the answer depends on cookies, so no shared cache may keep it.
  send(res, 200, TYPES['.json'], gamesBody(device || gate.adminValid(c.slopbox_admin)),
    Object.assign({ 'Cache-Control': 'private, no-cache' }, device ? { 'Set-Cookie': namesCookie(true) } : {}));
}
// Admin page: whether this device shows devs' names on the cards even when nobody is logged in.
function namesPanel(btn, req) {
  const on = gate.namesValid(cookies(req).slopbox_names);
  return `  <section class="panel" id="names">
    <h2>Dev names</h2>
    <p>${on ? 'This device always shows devs’ names on the cards.' : 'Cards show devs’ names only while you’re logged in.'}</p>
    <div class="row">${on ? btn('names-off', 'Stop showing names here', 'secondary') : btn('names-on', 'Always show names on this device')}</div>
  </section>`;
}

// Notes the commit each game is running, so updates that skip the update lock's hook count too.
const VERSION_CHECK_MS = (Number(process.env.VERSION_CHECK_SECONDS) || 60) * 1000;
async function checkVersions() {
  const list = loadGames().list;
  const shas = await Promise.all(list.map((g) => versions.askHealth(g.id)));
  const at = Date.now(); // one time for the whole check, so ties keep games.json order
  list.forEach((g, i) => { if (shas[i]) updates.sawVersion(g.id, shas[i], at); });
}
// Everything /deploy may update: each game in games.json, plus the hub's own image.
const deployable = (id) => id === 'hub' || loadGames().list.some((g) => g.id === id);

// ---------- gate routes ----------

// Caddy's forward_auth calls this before every request to a game. 2xx lets the request through;
// anything else is sent back to the browser as is.
function check(req, res) {
  const c = cookies(req);
  const phase = gate.phase();
  if (gate.passValid(c.slopbox_pass)) return send(res, 204, 'text/plain', '');

  // Page loads get redirected. Background requests (live updates, actions, WebSockets) don't:
  // while games are open they pass, and when closed they get a plain 403.
  const method = req.headers['x-forwarded-method'] || 'GET';
  const mode = req.headers['sec-fetch-mode'];
  const isPageLoad = method === 'GET' && (mode ? mode === 'navigate' : /text\/html/.test(req.headers.accept || ''));
  const scheme = DOMAIN ? 'https' : 'http';
  const original = `${scheme}://${req.headers['x-forwarded-host'] || DOMAIN}${req.headers['x-forwarded-uri'] || '/'}`;

  if (phase === 'open') {
    if (!isPageLoad) return send(res, 204, 'text/plain', '');
    return redirect(res, `${ORIGIN}/pass?next=${encodeURIComponent(original)}`);
  }
  if (!isPageLoad) return send(res, 403, 'text/plain', 'Slop Box is closed');
  return redirect(res, `${ORIGIN}/closed?next=${encodeURIComponent(original)}`);
}

// Gives the device a pass for this opening (shared by every game subdomain), then sends it back.
function pass(req, res, url) {
  const next = safeNext(url.searchParams.get('next')) || `${ORIGIN}/`;
  if (gate.phase() !== 'open') return redirect(res, `/closed?next=${encodeURIComponent(next)}`);
  redirect(res, next, {
    'Set-Cookie': cookie('slopbox_pass', gate.newPass(), { maxAge: 2 * 24 * HOUR, domain: DOMAIN || undefined }),
  });
}

function closedPage(req, res, url) {
  const next = safeNext(url.searchParams.get('next')) || '';
  send(res, 200, TYPES['.html'], page('Slop Box is closed', `
  <section class="panel" data-next="${esc(next)}">
    <h2>Games are closed</h2>
    <p>This page lets you in once the host opens them.</p>
    <p class="muted">Hosting? <a class="text-link" href="/admin">Log in</a></p>
  </section>`, ['/status.js']));
}

function adminPage(req, res, url) {
  const c = cookies(req);
  const err = url.searchParams.get('e');
  if (!gate.adminValid(c.slopbox_admin)) {
    const message = !gate.hasPassword ? 'Admin login is turned off: SLOPBOX_ADMIN_PASSWORD isn’t set on the server.'
      : err === 'wrong' ? 'That password didn’t work.'
      : err === 'slow' ? 'Too many tries. Wait a minute and try again.' : '';
    return send(res, 200, TYPES['.html'], page('Slop Box host', `
  <section class="panel">
    <h2>Host login</h2>
    <p>Logging in opens every game for ${OPEN_MS / HOUR} hours.</p>
    ${message ? `<p class="error">${esc(message)}</p>` : ''}
    <form method="post" action="/admin/login" class="stack">
      <label for="pw">Password</label>
      <input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
      <button class="btn" type="submit">Log in and open games</button>
    </form>
  </section>`));
  }
  const s = gate.status();
  const ts = (n) => (n ? String(n) : '');
  const label = s.phase === 'open' ? 'Games are open' : s.phase === 'grace' ? 'Games are closing' : 'Games are closed';
  const detail = s.phase === 'open'
    ? `Open until <time data-ts="${ts(s.openUntil)}"></time> (<span data-left="${ts(s.openUntil)}"></span> left).`
    : s.phase === 'grace'
      ? `New players can’t join. Current players can finish until <time data-ts="${ts(s.graceUntil)}"></time>.`
      : 'Nobody can reach the games.';
  const btn = (action, text, cls = '') => `<form method="post" action="/admin/${action}"><button class="btn ${cls}" type="submit">${text}</button></form>`;
  const list = loadGames().list;
  const running = Promise.all([
    ...list.map((g) => versions.info(g.id, g.repo)),
    versions.info('hub', HUB_REPO, GIT_SHA),
  ]);
  Promise.all([Promise.all(list.map((g) => rooms.codes(g.id))), running]).then(([codes, vers]) => send(res, 200, TYPES['.html'], page('Slop Box host', `
  <section class="panel">
    <p class="status status-${s.phase}">${label}</p>
    <p>${detail}</p>
    <div class="row">
      ${s.phase === 'closed' ? btn('open', `Open for ${OPEN_MS / HOUR} hours`) : btn('extend', 'Extend 1 hour')}
      ${s.phase !== 'closed' ? btn('close', 'Close now', 'secondary') : ''}
    </div>
    <p class="muted">Close now also stops games already in progress.</p>
  </section>
${roomsPanel(s.phase, list, codes, url)}
${updatesPanel(btn, vers)}
${namesPanel(btn, req)}
  <div class="muted links"><a class="text-link" href="/">Back to the games</a> · <form class="inline" method="post" action="/admin/logout"><button class="link-button" type="submit">Log out</button></form></div>`, ['/status.js'])));
}

// Admin page: every open room in every game, with its code. Each code links to the game's join
// screen for that room, and has a Close button that ends it for everyone in it.
// Only the host sees codes; the landing page only gets counts.
const CLOSE_RESULT = {
  closed: (code, name) => `<p class="status status-open">Closed ${code} in ${name}</p>`,
  gone: (code, name) => `<p class="muted">${code} in ${name} was already closed.</p>`,
  failed: (code, name) => `<p class="error">${name} didn’t close ${code}. Either it can’t close rooms yet, or SLOPBOX_ROOMS_TOKEN doesn’t match.</p>`,
  off: () => '<p class="error">Closing rooms is off: SLOPBOX_ROOMS_TOKEN isn’t set on the hub.</p>',
};
function roomsPanel(phase, list, codes, url) {
  const total = codes.reduce((n, c) => n + (c ? c.length : 0), 0);
  const closeBtn = (id, code) => ROOMS_TOKEN
    ? `<form class="inline" method="post" action="/admin/close-room"><input type="hidden" name="game" value="${esc(id)}"><input type="hidden" name="code" value="${code}"><button class="link-button close-room" type="submit" aria-label="Close room ${code}">Close</button></form>`
    : '';
  const rows = list.map((g, i) => {
    const c = codes[i];
    const body = c === null
      ? '<span class="muted">Didn’t answer</span>'
      : c.length
        ? `<span class="codes">${c.map((code) => `<span class="room"><a class="code text-link" href="${esc(gameOrigin(g.id))}/?room=${code}">${code}</a>${closeBtn(g.id, code)}</span>`).join(' ')}</span>`
        : '<span class="muted">No rooms open</span>';
    return `<li><strong>${esc(g.name || g.id)}</strong>${body}</li>`;
  });
  const note = phase === 'closed'
    ? '<p class="muted">Games are closed, so the hub can’t ask them for rooms.</p>'
    : !ROOMS_PROXY ? '<p class="muted">Room lookups are off: ROOMS_PROXY isn’t set (see the hub’s README).</p>'
      : `<p>${total === 1 ? '1 room is' : `${total} rooms are`} open. Refresh to update.${ROOMS_TOKEN && total ? ' Close ends a room for everyone.' : ''}</p>`;
  // The result of a Close button, from the redirect back here: ?closed=<result>&game=<id>&code=<code>.
  const closed = url.searchParams.get('closed');
  const result = Object.prototype.hasOwnProperty.call(CLOSE_RESULT, closed) && CLOSE_RESULT[closed];
  const game = list.find((g) => g.id === url.searchParams.get('game'));
  const code = (url.searchParams.get('code') || '').toUpperCase();
  const flash = result && game && CODE_RE.test(code) ? result(code, esc(game.name || game.id)) : '';
  return `  <section class="panel">
    <h2>Open rooms</h2>
    ${flash}
    ${note}
    <ul class="updates rooms-list">${rows.join('')}</ul>
  </section>`;
}

// One game's running commit for the Updates panel: the short hash (linked to the commit on GitHub) with
// the commit date, then the first line of its message. Private repos have neither date nor message.
// v is from versions.info().
function versionLines(v) {
  if (!v) return ['<span class="muted">Didn’t report its version</span>'];
  const short = esc(v.sha.slice(0, 7));
  const hash = v.url ? `<a class="text-link sha" href="${esc(v.url)}" title="${esc(v.sha)}">${short}</a>` : `<code class="sha" title="${esc(v.sha)}">${short}</code>`;
  const date = v.date ? `, committed <time data-when="${v.date}"></time>` : '';
  return [`Version ${hash}${date}`, ...(v.message ? [`<q class="commit-message">${esc(v.message)}</q>`] : [])];
}

// Admin page: each game's running version, last update, skipped scheduled updates, its latest manual
// deploy, and the switch that blocks manual deploys during a party. vers lines up with the rows.
function updatesPanel(btn, vers = []) {
  const when = (ts) => `<time data-when="${ts}"></time>`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const DEPLOY_TEXT = { running: 'running now', updated: 'updated', current: 'nothing to update', failed: 'failed' };
  const rows = [...loadGames().list.map((g) => ({ id: g.id, name: g.name || g.id })), { id: 'hub', name: 'Hub (this page)' }]
    .map(({ id, name }, i) => {
      const u = updates.info(id);
      const lines = [];
      lines.push(...versionLines(vers[i]));
      lines.push(u.last ? `Last update: ${when(u.last.at)}, ${u.last.kind}` : 'No updates recorded yet');
      if (u.skipped) {
        lines.push(`<span class="warn">Skipped ${plural(u.skipped.count, 'time')} while games were open, last ${when(u.skipped.last)}.` +
          ' It updates after they close.</span>');
      }
      const d = u.deploy;
      if (d) {
        const closed = d.roomsClosed ? `, closed ${plural(d.roomsClosed, 'room')} first` : '';
        const text = `${d.forced ? 'Forced' : 'Manual'} deploy ${when(d.started)}: ${DEPLOY_TEXT[d.state] || d.state}${closed}`;
        lines.push(d.state === 'failed' ? `<span class="error">${text}. ${esc(d.message)}</span>` : text);
      }
      return `<li><strong>${esc(name)}</strong>${lines.map((l) => `<span>${l}</span>`).join('')}</li>`;
    });
  const off = !DEPLOY_TOKEN || !WATCHTOWER_TOKEN;
  // Force deploy only needs Watchtower's token: it's the host's button, not the devs' /deploy.
  const forcing = loadGames().list.some((g) => { const d = updates.info(g.id).deploy; return d && d.forced && d.state === 'running'; });
  const force = !WATCHTOWER_TOKEN ? ''
    : forcing ? '<p class="status status-grace">Force deploy is running</p><p>Refresh to see how it went.</p>'
    : '<p><strong>Force deploy</strong> updates every game with a new image now, even mid-party. Their rooms close first, sending players back to Slop Box. Up-to-date games and the hub are left alone.</p>';
  const buttons = [
    WATCHTOWER_TOKEN && !forcing ? btn('force-deploy', 'Force deploy') : '',
    off ? '' : updates.blocked ? btn('allow-deploys', 'Allow manual deploys') : btn('block-deploys', 'Block manual deploys', 'secondary'),
  ].join('');
  return `  <section class="panel" id="updates">
    <h2>Updates</h2>
    <p>Watchtower skips Slop Box games while they’re open or in their grace period, then catches up.</p>
    ${off ? `<p class="muted">${WATCHTOWER_TOKEN ? 'Devs’ <strong>Deploy now</strong> is off' : 'Manual deploys are off'}. To turn ${WATCHTOWER_TOKEN ? 'it' : 'them'} on, see “Manual deploys” in the hub’s README.</p>`
      : updates.blocked ? '<p class="status status-grace">Manual deploys are blocked</p><p>Devs’ <strong>Deploy now</strong> fails until you allow it again.</p>'
      : '<p>Devs can still restart their game with <strong>Deploy now</strong>, even mid-party.</p>'}
    ${force}
    <ul class="updates">${rows.join('')}</ul>
    ${buttons ? `<div class="row">${buttons}</div>` : ''}
  </section>`;
}

function logLoginFailure(ip, agent) {
  const clean = (v) => String(v || '?').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200);
  fs.appendFile(LOGIN_LOG_FILE, `${new Date().toISOString()}\t${clean(ip)}\t${clean(agent)}\n`, (err) => {
    if (err) console.warn(`Can't write ${LOGIN_LOG_FILE}: ${err.message}`);
  });
}

function adminAction(req, res, action) {
  // Forms only post from the hub itself. Browsers send Origin on POST; reject other sites.
  const origin = req.headers.origin;
  if (origin && origin !== ORIGIN) return send(res, 403, 'text/plain', 'Forbidden');
  readForm(req, (form) => {
    const ip = clientIp(req);
    if (action === 'login') {
      if (!gate.allowAttempt(ip)) return redirect(res, '/admin?e=slow');
      if (!gate.passwordOk(form.get('password') || '')) {
        console.log(`Admin login failed from ${ip}`);
        logLoginFailure(ip, req.headers['user-agent']);
        return redirect(res, '/admin?e=wrong');
      }
      gate.open(OPEN_MS);
      console.log(`Admin logged in from ${ip}; games open until ${new Date(gate.status().openUntil).toISOString()}`);
      return redirect(res, '/admin', { 'Set-Cookie': cookie('slopbox_admin', gate.newAdminSession(), { maxAge: gate.ADMIN_MS }) });
    }
    if (!gate.adminValid(cookies(req).slopbox_admin)) return redirect(res, '/admin');
    if (action === 'close-room') {
      const id = form.get('game') || '';
      const code = (form.get('code') || '').trim().toUpperCase();
      if (!ID_RE.test(id) || !loadGames().list.some((g) => g.id === id) || !CODE_RE.test(code)) return redirect(res, '/admin');
      return rooms.close(id, code).then((result) => {
        console.log(`Admin close-room ${id} ${code} from ${ip}: ${result}`);
        redirect(res, `/admin?closed=${result}&game=${encodeURIComponent(id)}&code=${code}`);
      });
    }
    if (action === 'force-deploy') {
      // Every game in one Watchtower run. Watchtower only restarts the ones with a new image, and the
      // update hook closes their rooms first. The hub isn't included: updating it would restart this
      // page mid-run. It ignores Block manual deploys, which is for devs' deploys.
      if (!WATCHTOWER_TOKEN) return redirect(res, '/admin');
      const list = loadGames().list;
      console.log(`Admin force-deploy from ${ip}: ${list.map((g) => g.id).join(', ')}`);
      updates.deployMany(list.map((g) => ({ id: g.id, image: `ghcr.io/slop-box/${g.id}` })), { forced: true })
        .then((ds) => console.log(`Force deploy finished: ${list.map((g, i) => `${g.id} ${ds[i].state}`).join(', ')}`));
      return redirect(res, '/admin#updates');
    }
    if (action === 'open') gate.open(OPEN_MS);
    else if (action === 'extend') gate.extend(HOUR);
    else if (action === 'close') gate.closeNow();
    else if (action === 'block-deploys') updates.setBlocked(true);
    else if (action === 'allow-deploys') updates.setBlocked(false);
    else if (action === 'names-on' || action === 'names-off') {
      console.log(`Admin ${action} from ${ip}`);
      return redirect(res, '/admin#names', { 'Set-Cookie': namesCookie(action === 'names-on') });
    }
    else if (action === 'logout') return redirect(res, '/admin', { 'Set-Cookie': cookie('slopbox_admin', '', { maxAge: 0 }) });
    else return send(res, 404, 'text/plain', 'Not found');
    console.log(`Admin ${action} from ${ip}; phase is now ${gate.phase()}${updates.blocked ? ', manual deploys blocked' : ''}`);
    redirect(res, '/admin');
  });
}

// ---------- update routes ----------

// Watchtower's pre-update hook calls this from inside the game's container, over the slopbox
// network: 200 lets the update through, 423 makes the hook exit 75, so Watchtower skips the game.
// Caddy answers 404 for this path itself, and anything that came through Caddy (which adds
// X-Forwarded-For) is refused here too, so nobody outside can fill the update log.
function updateAllowed(req, res, url) {
  if (req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip']) return send(res, 404, 'text/plain', 'Not found');
  const id = url.searchParams.get('id') || '';
  if (!ID_RE.test(id)) return send(res, 400, 'text/plain', 'Bad id');
  const r = updates.allowed(id);
  console.log(`Update hook for ${id}: ${r.ok ? 'allowed' : 'skipped'} (${r.reason})`);
  const answer = () => send(res, r.ok ? 200 : 423, 'text/plain', `${r.ok ? 'Update allowed' : 'Update skipped'}: ${r.reason}`, { 'Cache-Control': 'no-store' });
  // A manual deploy (a dev's or the host's Force deploy) can restart a game mid-party. Watchtower only
  // runs this hook when the game has a new image, right before stopping it, so close the game's rooms
  // now: players get sent back to the Slop Box page instead of a dropped connection.
  if (!r.ok || r.reason !== 'manual deploy' || !loadGames().list.some((g) => g.id === id)) return answer();
  closeAllRooms(id).then((n) => {
    if (n) console.log(`Closed ${n} ${id} room${n === 1 ? '' : 's'} before its update`);
    updates.roomsClosed(id, n);
    answer();
  });
}

// Closes every open room in one game. Resolves with how many closed.
async function closeAllRooms(id) {
  const codes = await rooms.codes(id, { fresh: true });
  if (!codes || !codes.length) return 0;
  const results = await Promise.all(codes.map((code) => rooms.close(id, code)));
  return results.filter((x) => x === 'closed').length;
}

// POST /deploy?id=<id> starts a manual deploy and waits up to DEPLOY_WAIT_MS for it.
// GET /deploy?id=<id> reports on the latest one, for the workflow to check back.
// Both answer JSON { id, state, message, started, finished }. state is running (202), updated or
// current (200), failed (502), or refused (4xx/503) when the call itself isn't allowed.
const deployLimit = limiter(10, 60e3);
const DEPLOY_CODES = { running: 202, updated: 200, current: 200, failed: 502 };
function deployRoute(req, res, url) {
  req.resume(); // no body is expected; drain it anyway
  const id = url.searchParams.get('id') || '';
  const reply = (status, state, message, extra = {}) =>
    send(res, status, TYPES['.json'], JSON.stringify(Object.assign({ id, state, message }, extra)), { 'Cache-Control': 'no-store' });
  const replyWith = (d) => reply(DEPLOY_CODES[d.state] || 500, d.state, d.message, { started: d.started, finished: d.finished });

  if (req.method !== 'POST' && req.method !== 'GET') return reply(405, 'refused', 'Use POST to deploy, or GET to check on a deploy.');
  const ip = clientIp(req);
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const authed = tokenOk(token, DEPLOY_TOKEN);
  // Count every deploy and every bad token. Status checks with the right token are free.
  if ((req.method === 'POST' || !authed) && !deployLimit(ip)) return reply(429, 'refused', 'Too many deploy calls. Wait a minute.');
  if (!DEPLOY_TOKEN) return reply(503, 'refused', 'Manual deploys are off: SLOPBOX_DEPLOY_TOKEN isn’t set on the server.');
  if (!authed) {
    console.log(`Deploy call with a bad token from ${ip}`);
    return reply(401, 'refused', 'Wrong or missing deploy token.');
  }
  if (!ID_RE.test(id) || !deployable(id)) return reply(404, 'refused', `“${id}” isn’t a game in games.json.`);

  if (req.method === 'GET') {
    const d = updates.deployStatus(id);
    return d ? replyWith(d) : reply(404, 'none', 'No manual deploy has run for this game yet.');
  }

  if (!updates.isRunning(id)) {
    if (!WATCHTOWER_TOKEN) return reply(503, 'refused', 'Manual deploys are off: WATCHTOWER_API_TOKEN isn’t set on the server.');
    if (updates.blocked) return reply(423, 'refused', 'The host has blocked manual deploys during a party. Try again later.');
    console.log(`Manual deploy of ${id} from ${ip}`);
  }
  const done = updates.deploy(id, `ghcr.io/slop-box/${id}`);
  done.then((d) => console.log(`Manual deploy of ${id}: ${d.state}. ${d.message}`));
  let timer;
  Promise.race([done, new Promise((r) => { timer = setTimeout(r, DEPLOY_WAIT_MS); })]).then(() => {
    clearTimeout(timer);
    replyWith(updates.deployStatus(id));
  });
}

// ---------- room routes ----------

// GET /rooms: how many rooms each game has open, e.g. {"quickpic":2,"debatebros":0,"scoreboard":null}.
// null means the game didn't say (games are closed, it's down, or it doesn't answer /rooms yet).
function roomCounts(req, res) {
  rooms.counts(loadGames().list.map((g) => g.id)).then((counts) =>
    send(res, 200, TYPES['.json'], JSON.stringify(counts), { 'Cache-Control': 'no-store' }));
}

// GET /join?game=<id>: "Join Room" when the game has exactly one room open sends the player
// straight into it. Otherwise (no rooms, several, or the game didn't answer) it goes to the game's
// own join screen. With &room=<code> it goes to that room, so a typed code works the same way.
function joinRoom(req, res, url) {
  const id = url.searchParams.get('game') || '';
  if (!ID_RE.test(id) || !loadGames().list.some((g) => g.id === id)) return redirect(res, '/');
  const typed = (url.searchParams.get('room') || '').trim().toUpperCase();
  if (CODE_RE.test(typed)) return redirect(res, `${gameOrigin(id)}/?room=${typed}`);
  rooms.codes(id).then((codes) =>
    redirect(res, codes && codes.length === 1 ? `${gameOrigin(id)}/?room=${codes[0]}` : `${gameOrigin(id)}/`));
}

// GET /find-room?room=<code>: which game has that room open, as {"game":"<id>"}, for the landing
// page's join form. Otherwise {"error":"<message for the player>"}. Limited per address, so codes
// can't be guessed in bulk; a whole party can share one address.
const findLimit = limiter(60, 60e3);
function findRoom(req, res, url) {
  const reply = (status, body) => send(res, status, TYPES['.json'], JSON.stringify(body), { 'Cache-Control': 'no-store' });
  const code = (url.searchParams.get('room') || '').trim().toUpperCase();
  if (!CODE_RE.test(code)) return reply(400, { error: 'Enter the 4-letter room code.' });
  if (!findLimit(clientIp(req))) return reply(429, { error: 'Too many tries. Wait a minute.' });
  if (gate.phase() === 'closed') return reply(503, { error: 'Games are closed.' });
  const ids = loadGames().list.map((g) => g.id);
  // Fresh, because players type a code seconds after its room opens.
  Promise.all(ids.map((id) => rooms.codes(id, { fresh: true }))).then((lists) => {
    const found = ids.filter((id, i) => lists[i] && lists[i].includes(code));
    if (!found.length) return reply(404, { error: `No open room ${code}.` });
    // Games pick codes on their own, so two can clash.
    if (found.length > 1) return reply(409, { error: 'Two games have that code. Use Join Room on your game.' });
    reply(200, { game: found[0] });
  });
}

// ---------- static files ----------

function serveStatic(res, pathname) {
  // /tv is the landing page for a TV: the same page, but its cards also offer Start New Room (app.js).
  const rel = pathname === '/' || pathname === '/tv' || pathname === '/tv/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'text/plain', 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, TYPES['.html'], page('Not found', '<section class="panel"><h2>Nothing here</h2><p><a class="text-link" href="/">Back to Slop Box</a></p></section>'));
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    // The landing page is static; its footer gets the version filled in here.
    if (rel === 'index.html') data = String(data).replace('<!-- version -->', versionTag());
    send(res, 200, type, data, { 'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300' });
  });
}

// ---------- server ----------

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://hub');
  const p = url.pathname;

  if (req.method === 'POST' && p.startsWith('/admin/')) return adminAction(req, res, p.slice('/admin/'.length));
  if (p === '/deploy') return deployRoute(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');

  if (p === '/healthz') return send(res, 200, 'text/plain', 'ok', { 'Cache-Control': 'no-store' });
  if (p === '/update-allowed') return updateAllowed(req, res, url);
  if (p === '/check') return check(req, res);
  if (p === '/pass') return pass(req, res, url);
  if (p === '/status') return send(res, 200, TYPES['.json'], JSON.stringify(gate.status()), { 'Cache-Control': 'no-store' });
  if (p === '/closed') return closedPage(req, res, url);
  if (p === '/admin') return adminPage(req, res, url);
  if (p === '/games.json') return gamesRoute(req, res);
  if (p === '/rooms') return roomCounts(req, res);
  if (p === '/join') return joinRoom(req, res, url);
  if (p === '/find-room') return findRoom(req, res, url);

  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return send(res, 400, 'text/plain', 'Bad request'); }
  serveStatic(res, decoded);
});

server.listen(PORT, () => {
  gamesBody();
  if (ROOMS_PROXY) {
    checkVersions();
    setInterval(checkVersions, VERSION_CHECK_MS);
  }
  console.log(`Slop Box hub on :${PORT} for ${ORIGIN} (games from ${GAMES_FILE}); games are ${gate.phase()}`);
  if (!ROOMS_PROXY) console.log('ROOMS_PROXY isn\'t set, so room counts are off and "Join Room" just opens each game.');
});

// Node as PID 1 ignores SIGTERM by default, which makes `docker stop` wait 10 s.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
