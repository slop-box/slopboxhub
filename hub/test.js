'use strict';
// End-to-end test of the hub. Run: node hub/test.js
//   Part 1, party gate: starts the hub with tiny timings (open ~2 s, grace 3 s) and plays Caddy's
//   part by calling /check the way forward_auth does.
//   Part 2, updates and rooms: starts a second hub next to a fake Watchtower, which runs the update
//   hook the way the real one does, then answers, and a fake Caddy that answers each game's /rooms.

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createGate } = require('./gate');
const { createUpdates } = require('./updates');

const PORT = 8798;
const PORT2 = 8799;
const WATCHTOWER_PORT = 8797;
const CADDY_PORT = 8796;
const GITHUB_PORT = 8795;
let BASE = `http://127.0.0.1:${PORT}`;
const DOMAIN = 'example.com';
const ORIGIN = `https://${DOMAIN}`;
const PASSWORD = 'test-password';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopbox-hub-test-'));
const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'slopbox-hub-test-'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// node:http rather than fetch: fetch overrides Sec-Fetch-Mode, which the gate relies on.
function request(method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + p, { method, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: {
          get: (n) => { const v = res.headers[n.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : (v == null ? null : v); },
          getSetCookie: () => res.headers['set-cookie'] || [],
        },
        text: async () => data,
        json: async () => JSON.parse(data),
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const get = (p, headers = {}) => request('GET', p, null, headers);
const post = (p, body = '', headers = {}) =>
  request('POST', p, body, Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, headers));
const cookieFrom = (res, name) => {
  const c = res.headers.getSetCookie().find((x) => x.startsWith(name + '='));
  return c ? c.split(';')[0] : null;
};
// What Caddy sends to /check for a request to quickpic.<domain><uri>
const check = (uri, { nav = true, cookie = '', method = 'GET' } = {}) => get('/check', Object.assign({
  'X-Forwarded-Method': method,
  'X-Forwarded-Host': `quickpic.${DOMAIN}`,
  'X-Forwarded-Uri': uri,
  'Sec-Fetch-Mode': nav ? 'navigate' : 'cors',
}, cookie ? { Cookie: cookie } : {}));

let passed = 0;
async function step(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

function startHub(port, env) {
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(port), SLOPBOX_DOMAIN: DOMAIN, SLOPBOX_GATE_SECRET: 'test-secret',
      ROOMS_PROXY: 'http://127.0.0.1:9', // nothing listens there, so room lookups fail fast
      GITHUB_API_URL: 'http://127.0.0.1:9', GIT_SHA: '', // never the real GitHub
    }, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const hub = { proc, log: '' };
  proc.stdout.on('data', (d) => { hub.log += d; });
  proc.stderr.on('data', (d) => { hub.log += d; });
  hub.exited = new Promise((r) => proc.on('exit', r));
  hubs.push(hub);
  return hub;
}
async function waitForHub() {
  for (let i = 0; i < 50; i++) { try { if ((await get('/healthz')).ok) return; } catch {} await sleep(100); }
  throw new Error(`hub at ${BASE} didn't start`);
}

const hubs = [];
let watchtower = null;
let caddy = null;
async function main() {
  try {
    await adminExpiryTest();
    await sawVersionTest();
    await gateTests();
    await updateTests();
    console.log(`PASS (${passed} checks)`);
  } catch (e) {
    console.error(`FAIL after ${passed} checks:`, e.message);
    for (const h of hubs) console.error('--- hub log ---\n' + h.log);
    process.exitCode = 1;
  } finally {
    for (const h of hubs) h.proc.kill();
    if (watchtower) watchtower.close();
    if (caddy) caddy.close();
    if (github) github.close();
    for (const d of [dataDir, dataDir2]) fs.rmSync(d, { recursive: true, force: true });
  }
}

// The admin login runs out an hour after the password was typed, using a fake clock.
async function adminExpiryTest() {
  let t = 1e12;
  const gate = createGate({ password: PASSWORD, secret: 's', dataDir, openMs: 1, graceMs: 1, now: () => t });
  await step('admin login lasts 1 hour, then needs the password again', async () => {
    const session = gate.newAdminSession();
    assert.ok(gate.adminValid(session));
    t += 59 * 60e3;
    assert.ok(gate.adminValid(session));
    t += 2 * 60e3;
    assert.ok(!gate.adminValid(session));
  });
}

// Updates the hook never sees, noticed from the commit each game reports. Uses a fake clock.
async function sawVersionTest() {
  let t = 1e12;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopbox-hub-test-'));
  const make = () => createUpdates({ dataDir: dir, gatePhase: () => 'closed', now: () => t });
  try {
    await step('last update: a new game and updates by hand count, the same commit and hook updates don\'t count twice', async () => {
      let u = make();
      u.sawVersion('game', 'aaaaaaa');
      assert.deepEqual(u.info('game').last, { at: t, kind: 'first seen' });
      const added = t;
      t += 3600e3;
      u = make(); // a hub restart
      u.sawVersion('game', 'aaaaaaa');
      u.sawVersion('game', 'a'.repeat(40)); // the same commit in full
      assert.equal(u.info('game').last.at, added);
      u.sawVersion('game', 'b'.repeat(40));
      assert.deepEqual(u.info('game').last, { at: t, kind: 'by hand' });
      t += 3600e3;
      u.allowed('game');
      const hook = t;
      t += 60e3;
      u.sawVersion('game', 'c'.repeat(40));
      assert.deepEqual(u.info('game').last, { at: hook, kind: 'scheduled' });
      // A game updated before the hub tracked commits keeps its date.
      u.allowed('old');
      t += 3600e3;
      u.sawVersion('old', 'd'.repeat(40));
      assert.equal(u.info('old').last.kind, 'scheduled');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function gateTests() {
  startHub(PORT, {
    SLOPBOX_ADMIN_PASSWORD: PASSWORD, DATA_DIR: dataDir,
    GATE_OPEN_HOURS: String(2 / 3600), GATE_GRACE_MINUTES: String(3 / 60),
    GIT_SHA: '0123456789abcdef0123456789abcdef01234567',
  });
  {
    await waitForHub();

    await step('landing page, games.json and status load', async () => {
      assert.equal((await get('/')).status, 200);
      // The TV's version of the landing page (it adds Start New Room) is the same page.
      assert.equal(await (await get('/tv')).text(), await (await get('/')).text());
      assert.ok(Array.isArray(await (await get('/games.json')).json()));
      assert.equal((await (await get('/status')).json()).phase, 'closed');
    });

    await step('every page shows the short commit SHA the hub was built from', async () => {
      for (const p of ['/', '/admin', '/closed']) {
        const html = await (await get(p)).text();
        assert.ok(html.includes('>Version 0123456</p>'), `${p} has no version tag`);
        assert.ok(!html.includes('<!-- version -->'), `${p} still has the placeholder`);
      }
    });

    await step('icons and the web app manifest load, with the right types', async () => {
      const types = { '/icon.svg': 'image/svg+xml', '/favicon.ico': 'image/x-icon', '/apple-touch-icon.png': 'image/png', '/manifest.webmanifest': 'application/manifest+json' };
      for (const [p, type] of Object.entries(types)) {
        const r = await get(p);
        assert.equal(r.status, 200, p);
        assert.equal(r.headers.get('content-type'), type, p);
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'manifest.webmanifest'), 'utf8'));
      for (const icon of manifest.icons) assert.equal((await get(icon.src)).status, 200, icon.src);
    });

    await step('closed: a page load goes to the closed page, with the way back', async () => {
      const r = await check('/tv');
      assert.equal(r.status, 302);
      assert.equal(r.headers.get('location'), `${ORIGIN}/closed?next=${encodeURIComponent(`https://quickpic.${DOMAIN}/tv`)}`);
      assert.equal((await get('/closed?next=' + encodeURIComponent(`https://quickpic.${DOMAIN}/tv`))).status, 200);
    });

    await step('closed: background requests are refused', async () => {
      assert.equal((await check('/events', { nav: false })).status, 403);
    });

    await step('wrong password is rejected', async () => {
      const r = await post('/admin/login', 'password=nope');
      assert.equal(r.headers.get('location'), '/admin?e=wrong');
      assert.equal((await (await get('/status')).json()).phase, 'closed');
      await sleep(100);
      assert.match(fs.readFileSync(path.join(dataDir, 'login-failures.log'), 'utf8'), /^\d{4}-\d\d-\d\dT\S+\t\S+\t.+\n$/);
    });

    await step('a POST from another site is refused', async () => {
      assert.equal((await post('/admin/login', `password=${PASSWORD}`, { Origin: 'https://evil.test' })).status, 403);
    });

    let admin;
    await step('right password logs in and opens the games', async () => {
      const r = await post('/admin/login', `password=${PASSWORD}`, { Origin: ORIGIN });
      assert.equal(r.headers.get('location'), '/admin');
      admin = cookieFrom(r, 'slopbox_admin');
      assert.ok(admin);
      assert.equal((await (await get('/status')).json()).phase, 'open');
      assert.match(await (await get('/admin', { Cookie: admin })).text(), /Games are open/);
    });

    let pass;
    await step('open: a page load without a pass goes to /pass, which sets one and sends it back', async () => {
      const r = await check('/tv');
      assert.equal(r.status, 302);
      const to = new URL(r.headers.get('location'));
      assert.equal(to.origin + to.pathname, `${ORIGIN}/pass`);
      const p = await get(to.pathname + to.search);
      assert.equal(p.headers.get('location'), `https://quickpic.${DOMAIN}/tv`);
      pass = cookieFrom(p, 'slopbox_pass');
      assert.ok(pass);
      const raw = p.headers.getSetCookie().find((c) => c.startsWith('slopbox_pass='));
      assert.match(raw, new RegExp(`Domain=${DOMAIN.replace('.', '\\.')}`));
      assert.match(raw, /Secure/);
    });

    await step('open: a scanned join QR code keeps its room code through /pass', async () => {
      const to = new URL((await check('/?room=BKTZ')).headers.get('location'));
      const p = await get(to.pathname + to.search);
      assert.equal(p.headers.get('location'), `https://quickpic.${DOMAIN}/?room=BKTZ`);
    });

    await step('open: requests with a pass go through', async () => {
      assert.equal((await check('/tv', { cookie: pass })).status, 204);
      assert.equal((await check('/action', { nav: false, method: 'POST', cookie: pass })).status, 204);
    });

    await step('open: background requests without a pass go through', async () => {
      assert.equal((await check('/events', { nav: false })).status, 204);
    });

    await step('/pass refuses to send people to another site', async () => {
      const r = await get('/pass?next=' + encodeURIComponent('https://evil.test/'));
      assert.equal(r.headers.get('location'), `${ORIGIN}/`);
    });

    await step('a forged pass is refused', async () => {
      const forged = pass.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
      assert.equal((await check('/tv', { cookie: forged })).status, 302);
    });

    await step('after the window: grace lets passes through and turns new devices away', async () => {
      await sleep(2500);
      assert.equal((await (await get('/status')).json()).phase, 'grace');
      assert.equal((await check('/tv', { cookie: pass })).status, 204);
      const r = await check('/tv');
      assert.equal(r.status, 302);
      assert.match(r.headers.get('location'), /\/closed\?next=/);
      assert.equal((await check('/events', { nav: false })).status, 403);
    });

    await step('extend during grace reopens, and existing passes keep working', async () => {
      await post('/admin/extend', '', { Cookie: admin, Origin: ORIGIN });
      assert.equal((await (await get('/status')).json()).phase, 'open');
      assert.equal((await check('/tv', { cookie: pass })).status, 204);
    });

    await step('admin actions need the admin login', async () => {
      const r = await post('/admin/close', '', { Origin: ORIGIN });
      assert.equal(r.headers.get('location'), '/admin');
      assert.equal((await (await get('/status')).json()).phase, 'open');
    });

    await step('close now shuts everyone out, passes included', async () => {
      await post('/admin/close', '', { Cookie: admin, Origin: ORIGIN });
      assert.equal((await (await get('/status')).json()).phase, 'closed');
      assert.equal((await check('/tv', { cookie: pass })).status, 302);
      assert.equal((await check('/events', { nav: false, cookie: pass })).status, 403);
    });

    await step('reopening starts a new window, so old passes stay invalid', async () => {
      await post('/admin/open', '', { Cookie: admin, Origin: ORIGIN });
      assert.equal((await (await get('/status')).json()).phase, 'open');
      assert.equal((await check('/tv', { cookie: pass })).status, 302); // sent to /pass for a new one
    });

    await step('gate state is saved to disk', async () => {
      const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'gate.json'), 'utf8'));
      assert.ok(saved.windowId && saved.openUntil > 0);
    });

    await step('more than 5 login tries a minute are slowed down', async () => {
      let last;
      for (let i = 0; i < 6; i++) last = await post('/admin/login', 'password=nope', { 'CF-Connecting-IP': '203.0.113.9' });
      assert.equal(last.headers.get('location'), '/admin?e=slow');
    });

    await step('odd input is handled', async () => {
      assert.equal((await get('/%E0%A4%A')).status, 400);
      assert.equal((await get('/..%2f..%2fgames.json')).status, 404);
      assert.equal((await check('/tv', { cookie: 'slopbox_pass=%E0%A4%A' })).status, 302); // malformed cookie: no crash, no pass
      assert.equal((await get('/healthz')).status, 200);
      assert.equal((await post('/admin/nope', '', { Cookie: admin })).status, 404);
    });
  }
}

// ---------- part 2: update lock and manual deploys ----------

const DEPLOY_TOKEN = 'deploy-token';
const WATCHTOWER_TOKEN = 'watchtower-token';
const ROOMS_TOKEN = 'rooms-token';
let currentHub = null;

// Fake Watchtower. For /v1/update?image=ghcr.io/slop-box/<id> it acts out one case per game id:
//   quickpic  a new image: runs the hook, then answers
//   current   no new image: answers without running the hook
//   broken    Watchtower itself fails
//   slow      takes longer than the hub waits before answering "running"
//   hub       the hub updating itself: runs the hook, then the hub's container is replaced
// Several images in one call (comma-separated, as Force deploy sends them) run one after another.
const watchtowerCalls = []; // the game ids of each call
function startWatchtower() {
  const hook = async (id) => (await get(`/update-allowed?id=${id}`)).status;
  watchtower = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://watchtower');
    if (req.headers.authorization !== `Bearer ${WATCHTOWER_TOKEN}`) { res.writeHead(401); return res.end('Invalid token'); }
    const ids = (u.searchParams.get('image') || '').split(',').map((i) => i.replace('ghcr.io/slop-box/', ''));
    watchtowerCalls.push(ids);
    if (ids.includes('broken')) { res.writeHead(500); return res.end('boom'); }
    if (ids.includes('slow')) await sleep(1500);
    if (ids.length > 1) await sleep(300); // long enough for the test to see the run in progress
    for (const id of ids) if (id !== 'current') await hook(id);
    if (ids.includes('hub')) { currentHub.proc.kill('SIGKILL'); return; } // never answers, like a replaced container
    res.writeHead(200);
    res.end();
  });
  return new Promise((r) => watchtower.listen(WATCHTOWER_PORT, '127.0.0.1', r));
}

// Fake Caddy for room lookups. Like the real gate, it refuses requests without a slopbox_pass
// cookie, then answers as the game named in the Host header:
//   quickpic  one room       current  two rooms, plus junk the hub must drop
//   broken    a server error slow     doesn't have /rooms yet
const ROOMS = { quickpic: ['ABCD'], current: ['BCDF', 'ghjk', 'NOPE5', 42] };
// /healthz skips the gate, like the real Caddy. Each game reports its commit differently:
//   quickpic  a full hash GitHub knows    current  DebateBros-style sha-<short hash>, GitHub knows it
//   slow      a hash GitHub doesn't know  broken   "dev" (no commit)    scoreboard  no answer
const QUICKPIC_SHA = '1234567890abcdef1234567890abcdef12345678';
const HEALTH = { quickpic: QUICKPIC_SHA, current: 'sha-c0ffee1', slow: 'deadbeef'.repeat(5), broken: 'dev' };
function startCaddy() {
  caddy = http.createServer((req, res) => {
    const id = String(req.headers.host).split('.')[0];
    if (req.url === '/healthz') {
      if (!HEALTH[id]) { res.writeHead(502); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, version: HEALTH[id] }));
    }
    if (!/slopbox_pass=/.test(req.headers.cookie || '')) { res.writeHead(403); return res.end(); }
    // POST /rooms/<code>/close: quickpic and current can close rooms; the others can't yet.
    const close = req.method === 'POST' && /^\/rooms\/([A-Z]{4})\/close$/.exec(req.url);
    if (close && (id === 'quickpic' || id === 'current')) {
      const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.headers.authorization !== `Bearer ${ROOMS_TOKEN}`) return reply(403, { ok: false, error: 'Not allowed' });
      const i = ROOMS[id].indexOf(close[1]);
      if (i < 0) return reply(404, { ok: false, error: 'No room with that code' });
      ROOMS[id].splice(i, 1);
      return reply(200, { ok: true });
    }
    if (req.url !== '/rooms') { res.writeHead(404); return res.end('Not found'); }
    if (id === 'broken') { res.writeHead(500); return res.end('boom'); }
    if (!ROOMS[id]) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ rooms: ROOMS[id] }));
  });
  return new Promise((r) => caddy.listen(CADDY_PORT, '127.0.0.1', r));
}

// Fake GitHub API: GET /repos/<owner>/<repo>/commits/<sha> for the commits it knows. Counts calls,
// so the test can check that each commit is only looked up once.
const HUB_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const COMMITS = {
  [`slop-box/QuickPic@${QUICKPIC_SHA}`]: { message: 'Bigger <brushes>\n\nLonger body that the admin page skips.', date: '2026-12-01T10:00:00Z' },
  'slop-box/current@c0ffee1': { sha: 'c0ffee1' + '0'.repeat(33), message: 'Fix the lobby', date: '2026-11-30T09:00:00Z' },
  [`slop-box/slopboxhub@${HUB_SHA}`]: { message: 'Hub: show versions', date: '2026-12-08T12:00:00Z' },
};
let github;
const githubCalls = [];
function startGithub() {
  github = http.createServer((req, res) => {
    const m = /^\/repos\/([\w.-]+\/[\w.-]+)\/commits\/([0-9a-f]+)$/.exec(req.url);
    githubCalls.push(req.url);
    const c = m && COMMITS[`${m[1]}@${m[2]}`];
    if (!c) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"message":"Not Found"}'); }
    const sha = c.sha || m[2];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sha, html_url: `https://github.com/${m[1]}/commit/${sha}`, commit: { message: c.message, committer: { date: c.date } } }));
  });
  return new Promise((r) => github.listen(GITHUB_PORT, '127.0.0.1', r));
}

const HUB2_ENV = {
  GITHUB_API_URL: `http://127.0.0.1:${GITHUB_PORT}`, GIT_SHA: HUB_SHA,
  SLOPBOX_ADMIN_PASSWORD: PASSWORD, DATA_DIR: dataDir2,
  SLOPBOX_DEPLOY_TOKEN: DEPLOY_TOKEN, WATCHTOWER_API_TOKEN: WATCHTOWER_TOKEN,
  WATCHTOWER_URL: `http://127.0.0.1:${WATCHTOWER_PORT}`, DEPLOY_WAIT_SECONDS: '1', VERSION_CHECK_SECONDS: '0.2',
  ROOMS_PROXY: `http://127.0.0.1:${CADDY_PORT}`, SLOPBOX_ROOMS_TOKEN: ROOMS_TOKEN,
  ALIASES_FILE: path.join(dataDir2, 'aliases.json'),
};

// Each call comes from its own IP, so the rate limit only trips where a test means it to.
let ipCount = 0;
const deploy = (id, { method = 'POST', token = DEPLOY_TOKEN, ip = `198.51.100.${++ipCount}` } = {}) =>
  request(method, `/deploy?id=${id}`, null, Object.assign({ 'CF-Connecting-IP': ip }, token ? { Authorization: `Bearer ${token}` } : {}));
const hookStatus = async (id) => (await get(`/update-allowed?id=${id}`)).status;

async function updateTests() {
  BASE = `http://127.0.0.1:${PORT2}`;
  const gamesFile = path.join(dataDir2, 'games.json');
  fs.writeFileSync(gamesFile, JSON.stringify(['scoreboard', 'quickpic', 'current', 'broken', 'slow']
    .map((id) => ({ id, name: id, tags: ['no-tv', 'phone-each'], blurb: 'test', dev: id === 'quickpic' ? 'PicMaker' : 'someone',
      repo: `https://github.com/slop-box/${id === 'quickpic' ? 'QuickPic' : id}` }))));
  HUB2_ENV.GAMES_FILE = gamesFile;
  await startWatchtower();
  await startCaddy();
  await startGithub();
  currentHub = startHub(PORT2, HUB2_ENV);
  await waitForHub();

  await step("rooms: games closed, so the hub can't see any rooms", async () => {
    assert.deepEqual(await (await get('/rooms')).json(), { scoreboard: null, quickpic: null, current: null, broken: null, slow: null });
    const r = await get('/join?game=quickpic');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), `https://quickpic.${DOMAIN}/`);
  });

  await step('find room: says when games are closed', async () => {
    const r = await get('/find-room?room=ABCD');
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: 'Games are closed.' });
  });

  await step('update lock: games closed, so a scheduled update goes through', async () => {
    assert.equal(await hookStatus('quickpic'), 200);
  });

  await step('update lock: not reachable through Caddy', async () => {
    assert.equal((await get('/update-allowed?id=quickpic', { 'X-Forwarded-For': '203.0.113.5' })).status, 404);
    assert.equal((await get('/update-allowed?id=Not_An_Id')).status, 400);
  });

  let admin;
  await step('update lock: games open, so scheduled updates are skipped and counted', async () => {
    const r = await post('/admin/login', `password=${PASSWORD}`, { Origin: ORIGIN });
    admin = cookieFrom(r, 'slopbox_admin');
    assert.equal(await hookStatus('quickpic'), 423);
    assert.equal(await hookStatus('quickpic'), 423);
    const page = await (await get('/admin', { Cookie: admin })).text();
    assert.match(page, /Skipped 2 times while games were open/);
    assert.match(page, /Last update: <time data-when="\d+"><\/time>, scheduled/);
  });

  await step('rooms: games open, so the landing page gets counts (never codes)', async () => {
    await sleep(5100); // past the hub's 5 s cache of the closed answers
    const r = await get('/rooms');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { scoreboard: null, quickpic: 1, current: 2, broken: null, slow: null });
  });

  await step("rooms: Join Room goes into the only room, or to the game's join screen", async () => {
    const loc = async (q) => (await get(`/join?${q}`)).headers.get('location');
    assert.equal(await loc('game=quickpic'), `https://quickpic.${DOMAIN}/?room=ABCD`);
    assert.equal(await loc('game=current'), `https://current.${DOMAIN}/`);
    assert.equal(await loc('game=slow'), `https://slow.${DOMAIN}/`);
    assert.equal(await loc('game=current&room=ghjk'), `https://current.${DOMAIN}/?room=GHJK`);
    assert.equal(await loc('game=current&room=%3Cx%3E'), `https://current.${DOMAIN}/`);
    assert.equal(await loc('game=not-a-game'), '/');
    assert.equal(await loc('game=..%2Fevil.com'), '/');
  });

  await step('find room: a typed code finds its game, including a room that opened a moment ago', async () => {
    const find = async (code, ip = '203.0.113.20') => {
      const r = await get(`/find-room?room=${code}`, { 'CF-Connecting-IP': ip });
      return [r.status, await r.json()];
    };
    assert.deepEqual(await find('ABCD'), [200, { game: 'quickpic' }]);
    assert.deepEqual(await find('ghjk'), [200, { game: 'current' }]);
    assert.deepEqual(await find('ZZZZ'), [404, { error: 'No open room ZZZZ.' }]);
    assert.equal((await find('%3Cx%3E'))[0], 400);
    ROOMS.quickpic.push('BCDF', 'MNPQ');
    assert.deepEqual(await find('MNPQ'), [200, { game: 'quickpic' }]);
    assert.equal((await find('BCDF'))[0], 409); // current has it too
    ROOMS.quickpic.splice(1);
    assert.equal((await find('MNPQ'))[0], 404);
    let last;
    for (let i = 0; i < 61; i++) last = await find('ZZZZ', '203.0.113.21');
    assert.equal(last[0], 429);
  });

  await step('rooms: the admin page lists every open room code', async () => {
    const page = await (await get('/admin', { Cookie: admin })).text();
    assert.match(page, /Open rooms/);
    assert.match(page, /3 rooms are open/);
    assert.ok(page.includes('href="https://quickpic.example.com/?room=ABCD">ABCD<'));
    assert.match(page, />BCDF<\/a>.*<a [^>]*>GHJK</);
    assert.ok(page.includes('<strong>broken</strong><span class="muted">Didn’t answer'));
    assert.doesNotMatch(page, /NOPE5/);
    assert.match(page, /name="code" value="ABCD"><button class="link-button close-room"/);
  });

  await step("versions: the Updates panel shows each game's commit and its message", async () => {
    const page = await (await get('/admin', { Cookie: admin })).text();
    const row = (id) => (page.match(new RegExp(`<li><strong>${id}</strong>.*?</li>`, 'g')) || []).pop() || '';
    assert.ok(row('quickpic').includes(`<span>Version <a class="text-link sha" href="https://github.com/slop-box/QuickPic/commit/${QUICKPIC_SHA}" title="${QUICKPIC_SHA}">1234567</a>, committed <time data-when="${Date.parse('2026-12-01T10:00:00Z')}"></time></span>`), row('quickpic'));
    assert.ok(row('quickpic').includes('<q class="commit-message">Bigger &lt;brushes&gt;</q>'), 'first line only, escaped');
    assert.match(row('current'), /Version <a [^>]*>c0ffee1<\/a>.*Fix the lobby/, 'sha-<hash> works');
    assert.ok(row('slow').includes(`href="https://github.com/slop-box/slow/commit/${'deadbeef'.repeat(5)}"`), 'GitHub didn\'t know it: still a link');
    assert.doesNotMatch(row('slow'), /commit-message/, 'no message line');
    assert.match(row('broken'), /Didn’t report its version/);
    assert.match(row('scoreboard'), /Didn’t report its version/);
    assert.match(page, /<strong>Hub \(this page\)<\/strong><span>Version <a [^>]*>abcdef0<\/a>.*Hub: show versions/);
    const calls = githubCalls.length;
    await get('/admin', { Cookie: admin });
    assert.equal(githubCalls.length, calls, 'each commit is looked up once, and an unknown one not again right away');
  });

  await step('dev: cards show the GitHub username, and only an admin sees the alias', async () => {
    fs.writeFileSync(path.join(dataDir2, 'aliases.json'), JSON.stringify({ picmaker: 'Pat Painter' }));
    const devs = async (headers) => Object.fromEntries((await (await get('/games.json', headers)).json()).map((g) => [g.id, g.dev]));
    assert.equal((await devs()).quickpic, 'PicMaker');
    const asAdmin = await devs({ Cookie: admin });
    assert.equal(asAdmin.quickpic, 'Pat Painter', 'aliases ignore case');
    assert.equal(asAdmin.current, 'someone', 'no alias: the username');
    assert.equal((await devs({ Cookie: 'slopbox_admin=forged' })).quickpic, 'PicMaker');
    assert.equal((await get('/games.json')).headers.get('cache-control'), 'private, no-cache');
  });

  await step('dev: the admin can make one device always show names', async () => {
    const devs = async (headers) => Object.fromEntries((await (await get('/games.json', headers)).json()).map((g) => [g.id, g.dev]));
    assert.equal((await post('/admin/names-on', '', { Origin: ORIGIN })).headers.get('location'), '/admin', 'needs the admin login');
    const on = await post('/admin/names-on', '', { Cookie: admin, Origin: ORIGIN });
    assert.equal(on.headers.get('location'), '/admin#names');
    const device = cookieFrom(on, 'slopbox_names');
    assert.match(on.headers.get('set-cookie'), /Max-Age=34560000/, '400 days');
    const r = await get('/games.json', { Cookie: device });
    assert.equal((await r.json()).find((g) => g.id === 'quickpic').dev, 'Pat Painter', 'no admin login needed');
    assert.match(r.headers.get('set-cookie') || '', /slopbox_names=.*Max-Age=34560000/, 'renewed on each visit');
    assert.equal((await devs({ Cookie: 'slopbox_names=forged' })).quickpic, 'PicMaker');
    assert.match(await (await get('/admin', { Cookie: `${admin}; ${device}` })).text(), /This device always shows devs’ names/);
    const off = await post('/admin/names-off', '', { Cookie: `${admin}; ${device}`, Origin: ORIGIN });
    assert.match(off.headers.get('set-cookie'), /slopbox_names=; .*Max-Age=0/);
  });

  await step('rooms: the host can close a room from the admin page', async () => {
    const close = (game, code, headers = { Cookie: admin, Origin: ORIGIN }) =>
      post('/admin/close-room', `game=${game}&code=${code}`, headers);
    let r = await close('quickpic', 'ABCD', { Origin: ORIGIN });
    assert.equal(r.headers.get('location'), '/admin', 'needs the admin login');
    assert.equal((await close('quickpic', 'ABCD', { Cookie: admin, Origin: 'https://evil.test' })).status, 403);
    assert.equal((await close('../evil', 'ABCD')).headers.get('location'), '/admin', 'unknown game');
    assert.equal((await close('quickpic', 'AB%3Cx')).headers.get('location'), '/admin', 'bad code');
    r = await close('quickpic', 'abcd');
    assert.equal(r.headers.get('location'), '/admin?closed=closed&game=quickpic&code=ABCD');
    let page = await (await get(r.headers.get('location'), { Cookie: admin })).text();
    assert.match(page, /Closed ABCD in quickpic/);
    assert.match(page, /<strong>quickpic<\/strong><span class="muted">No rooms open/, 'the closed room is gone right away');
    r = await close('quickpic', 'ABCD');
    assert.equal(r.headers.get('location'), '/admin?closed=gone&game=quickpic&code=ABCD');
    r = await close('broken', 'ABCD');
    assert.equal(r.headers.get('location'), '/admin?closed=failed&game=broken&code=ABCD');
    page = await (await get(r.headers.get('location'), { Cookie: admin })).text();
    assert.match(page, /broken didn’t close ABCD/);
    assert.deepEqual(await (await get('/rooms')).json(), { scoreboard: null, quickpic: 0, current: 2, broken: null, slow: null });
  });

  await step('deploy: refuses a missing or wrong token, and unknown games', async () => {
    let r = await deploy('quickpic', { token: '' });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).state, 'refused');
    assert.equal((await deploy('quickpic', { token: 'nope' })).status, 401);
    assert.equal((await deploy('not-a-game')).status, 404);
    assert.equal((await deploy('../etc')).status, 404);
    assert.equal((await deploy('quickpic', { method: 'GET' })).status, 404); // no deploy has run yet
    r = await deploy('quickpic', { method: 'PUT' });
    assert.equal(r.status, 405);
  });

  await step('deploy: goes through while games are open, then the lock is back', async () => {
    const r = await deploy('quickpic');
    const body = await r.json();
    assert.equal(r.status, 200, body.message);
    assert.equal(body.state, 'updated');
    assert.ok(body.started && body.finished);
    assert.equal(await hookStatus('quickpic'), 423);
    const page = await (await get('/admin', { Cookie: admin })).text();
    assert.match(page, /Last update: <time data-when="\d+"><\/time>, manual/);
  });

  await step('deploy: no new image is reported as nothing to update', async () => {
    const r = await deploy('current');
    assert.equal(r.status, 200);
    assert.equal((await r.json()).state, 'current');
  });

  await step('deploy: a Watchtower failure fails the deploy', async () => {
    const r = await deploy('broken');
    const body = await r.json();
    assert.equal(r.status, 502);
    assert.equal(body.state, 'failed');
    assert.match(body.message, /Watchtower answered 500: boom/);
    assert.match(await (await get('/admin', { Cookie: admin })).text(), /Manual deploy .*: failed/);
  });

  await step('deploy: a slow one answers "running", and the workflow can check back', async () => {
    const r = await deploy('slow');
    assert.equal(r.status, 202);
    assert.equal((await r.json()).state, 'running');
    assert.equal(await hookStatus('slow'), 200); // a scheduled run during the deploy may update it too
    let s;
    for (let i = 0; i < 30; i++) {
      s = await deploy('slow', { method: 'GET' });
      if (s.status !== 202) break;
      await sleep(100);
    }
    assert.equal(s.status, 200);
    assert.equal((await s.json()).state, 'updated');
  });

  await step('deploy: the host can block manual deploys for a party', async () => {
    await post('/admin/block-deploys', '', { Cookie: admin, Origin: ORIGIN });
    assert.match(await (await get('/admin', { Cookie: admin })).text(), /Manual deploys are blocked/);
    const r = await deploy('quickpic');
    assert.equal(r.status, 423);
    assert.equal((await r.json()).state, 'refused');
    await post('/admin/allow-deploys', '', { Cookie: admin, Origin: ORIGIN });
    assert.equal((await deploy('current')).status, 200);
  });

  await step('deploy: more than 10 calls a minute from one address are slowed down', async () => {
    let last;
    for (let i = 0; i < 11; i++) last = await deploy('quickpic', { token: 'nope', ip: '203.0.113.7' });
    assert.equal(last.status, 429);
  });

  await step('deploy: the hub can deploy itself, and reports it after restarting', async () => {
    await deploy('hub').catch(() => {}); // the connection drops when the hub is replaced
    await currentHub.exited;
    currentHub = startHub(PORT2, HUB2_ENV);
    await waitForHub();
    const r = await deploy('hub', { method: 'GET' });
    const body = await r.json();
    assert.equal(r.status, 200, body.message);
    assert.equal(body.state, 'updated');
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir2, 'updates.json'), 'utf8'));
    assert.equal(saved.games.hub.last.kind, 'manual');
  });

  await step('landing page order: most recently updated first, then the rest in file order, Scoreboard last', async () => {
    // Scoreboard gets the newest update of all, and still goes last.
    assert.equal((await deploy('scoreboard')).status, 200);
    const ids = (await (await get('/games.json')).json()).map((g) => g.id);
    // slow and quickpic went live through the update lock (slow later); current and broken never did.
    assert.deepEqual(ids, ['slow', 'quickpic', 'current', 'broken', 'scoreboard']);
  });

  await step('landing page order: a new game goes first without the update hook', async () => {
    HEALTH.broken = 'feedface'.repeat(5); // it had never reported a commit
    let ids;
    for (let i = 0; i < 30; i++) {
      ids = (await (await get('/games.json')).json()).map((g) => g.id);
      if (ids[0] === 'broken') break;
      await sleep(100);
    }
    assert.deepEqual(ids, ['broken', 'slow', 'quickpic', 'current', 'scoreboard']);
  });

  await step('force deploy: updates only games with a new image, closing their rooms first', async () => {
    // Two games: quickpic has a new image and a room open; current is up to date and keeps its rooms.
    fs.writeFileSync(gamesFile, JSON.stringify(['quickpic', 'current']
      .map((id) => ({ id, name: id, tags: ['no-tv', 'phone-each'], blurb: 'test' }))));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(gamesFile, later, later); // a new mtime, so the hub re-reads it
    ROOMS.quickpic.push('WXYZ');
    const r = await post('/admin/login', `password=${PASSWORD}`, { Origin: ORIGIN });
    const host = cookieFrom(r, 'slopbox_admin');
    await post('/admin/block-deploys', '', { Cookie: host, Origin: ORIGIN }); // only blocks devs' deploys
    assert.equal((await post('/admin/force-deploy', '', { Origin: ORIGIN })).headers.get('location'), '/admin', 'needs the admin login');
    assert.equal((await post('/admin/force-deploy', '', { Cookie: host, Origin: 'https://evil.test' })).status, 403);
    const calls = watchtowerCalls.length;
    const go = await post('/admin/force-deploy', '', { Cookie: host, Origin: ORIGIN });
    assert.equal(go.headers.get('location'), '/admin#updates', 'answers straight away');
    let page = await (await get('/admin', { Cookie: host })).text();
    assert.match(page, /Force deploy is running/);
    assert.doesNotMatch(page, /action="\/admin\/force-deploy"/, 'no second run while one is going');
    for (let i = 0; i < 30 && /Force deploy is running/.test(page); i++) {
      await sleep(100);
      page = await (await get('/admin', { Cookie: host })).text();
    }
    assert.deepEqual(watchtowerCalls.slice(calls), [['quickpic', 'current']], 'one Watchtower run, every game, not the hub');
    assert.deepEqual(ROOMS.quickpic, [], "quickpic's room closed before it restarted");
    assert.ok(ROOMS.current.includes('BCDF'), "current wasn't restarted, so its rooms stay open");
    assert.match(page, /<strong>quickpic<\/strong>.*Forced deploy <time data-when="\d+"><\/time>: updated, closed 1 room first/);
    assert.match(page, /<strong>current<\/strong>.*Forced deploy <time data-when="\d+"><\/time>: nothing to update</);
    assert.match(page, /action="\/admin\/force-deploy"/, 'the button is back');
    assert.match(hubs[hubs.length - 1].log, /Closed 1 quickpic room before its update/);
    await post('/admin/allow-deploys', '', { Cookie: host, Origin: ORIGIN });
  });
}

main();
