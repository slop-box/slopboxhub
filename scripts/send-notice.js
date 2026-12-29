#!/usr/bin/env node
// Sends a rule change to every game: one issue in each game's repo (and the template), plus a hub
// issue linking them so the server owner can see who's done. Safe to rerun: repos that already have
// the issue are skipped, and the hub issue's list is refreshed. Needs the GitHub CLI (gh), signed in.
//
//   node scripts/send-notice.js notices/<file>.md [--dry-run] [--only quickpic,troughstars]
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HUB = 'slop-box/slopboxhub';
const TEMPLATE = 'slop-box/game-template';
const LABEL = 'slopbox-notice';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? (args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const file = args.find((a, i) => !a.startsWith('--') && (onlyAt < 0 || i !== onlyAt + 1));
if (!file) {
  console.error('Usage: node scripts/send-notice.js notices/<file>.md [--dry-run] [--only id,id]');
  process.exit(2);
}

const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const m = /^# (.+)\n+([\s\S]+)$/.exec(text);
if (!m) {
  console.error(`${file}: must start with a "# Title" line, then the notice`);
  process.exit(2);
}
const title = m[1].trim();
const rel = path.relative(ROOT, path.resolve(file)).split(path.sep).join('/');
const source = `https://github.com/${HUB}/blob/main/${rel}`;
const body = `${m[2].trim()}

---
**What to do:** make the change your way, then close this issue with a note on what you did. If it doesn't fit your game, comment why and close it. Questions go here as comments.

Using an AI assistant? Point it at this issue and [GAME_CONTRACT](https://github.com/${HUB}/blob/main/GAME_CONTRACT.md).

Sent from [${rel}](${source}).`;

function gh(argv, input) {
  return execFileSync('gh', argv, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

// The issue with exactly this title in a repo, open or closed, or null.
function findIssue(repo, issueTitle) {
  const out = gh(['issue', 'list', '-R', repo, '--state', 'all', '--label', LABEL, '--limit', '100',
    '--search', `"${issueTitle}" in:title`, '--json', 'number,title,state,url']);
  return JSON.parse(out).find((i) => i.title === issueTitle) || null;
}

function ensureLabel(repo) {
  gh(['label', 'create', LABEL, '-R', repo, '--color', '605be5', '--description', 'A Slop Box rule change', '--force']);
}

// "https://github.com/slop-box/QuickPic" -> "slop-box/QuickPic"
const games = JSON.parse(fs.readFileSync(path.join(ROOT, 'games.json'), 'utf8'));
const targets = games
  .filter((g) => !only || only.includes(g.id))
  .map((g) => ({ id: g.id, repo: (/github\.com\/([^/]+\/[^/#?]+)/.exec(g.repo || '') || [])[1] }));
if (!only || only.includes('game-template')) targets.push({ id: 'game-template', repo: TEMPLATE });

const results = [];
for (const t of targets) {
  if (!t.repo) { console.log(`- ${t.id}: no "repo" in games.json, skipped`); continue; }
  try {
    let issue = findIssue(t.repo, title);
    if (issue) {
      console.log(`- ${t.id}: has ${issue.url} (${issue.state.toLowerCase()})`);
    } else if (dryRun) {
      console.log(`- ${t.id}: would open an issue in ${t.repo}`);
    } else {
      ensureLabel(t.repo);
      const url = gh(['issue', 'create', '-R', t.repo, '--title', title, '--label', LABEL, '--body-file', '-'], body);
      issue = { url };
      console.log(`- ${t.id}: opened ${url}`);
    }
    if (issue) results.push({ id: t.id, ref: `${t.repo}#${issue.url.split('/').pop()}` });
  } catch (e) {
    console.log(`- ${t.id}: failed in ${t.repo}: ${(e.stderr || e.message).trim().split('\n')[0]}`);
  }
}

// The hub issue lists every game's issue. GitHub shows each one's title and open or closed state.
const hubTitle = `Notice: ${title}`;
const hubBody = `Sent [${rel}](${source}) to each game. Each dev closes their issue when done.

${results.map((r) => `- ${r.id}: ${r.ref}`).join('\n')}`;
if (only) {
  console.log('\n--only: hub issue left alone. Rerun without --only to refresh its list.');
} else if (dryRun) {
  console.log(`\nWould open or update "${hubTitle}" in ${HUB}.`);
} else {
  const hubIssue = findIssue(HUB, hubTitle);
  if (hubIssue) {
    gh(['issue', 'edit', String(hubIssue.number), '-R', HUB, '--body-file', '-'], hubBody);
    console.log(`\nUpdated ${hubIssue.url}`);
  } else {
    ensureLabel(HUB);
    console.log(`\nOpened ${gh(['issue', 'create', '-R', HUB, '--title', hubTitle, '--label', LABEL, '--body-file', '-'], hubBody)}`);
  }
}
