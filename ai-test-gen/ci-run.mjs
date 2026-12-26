#!/usr/bin/env node
/**
 * ai-test-gen — CI driver (Step 2). Runs inside GitHub Actions on a pull_request event.
 *
 * What it does:
 *   1. Finds every *.testmanifest.json in the repo whose manifest, or any file it lists, changed in this PR.
 *   2. Runs gen-test.mjs --ci for each one (at most AI_TEST_GEN_MAX_MANIFESTS, default 5, to cap cost).
 *      In CI, existing specs are never overwritten: only MISSING specs are generated.
 *   3. Commits ONLY the newly generated spec files and pushes them to the PR branch.
 *   4. Posts (or updates) one summary comment on the PR.
 *   5. Exits 1 if any generation failed (set AI_TEST_GEN_STRICT=0 to only warn).
 *
 * Environment (the workflow sets these):
 *   BASE_SHA, HEAD_REF, PR_NUMBER, GITHUB_REPOSITORY, GH_TOKEN, LLM_API_KEY, LLM_BASE_URL, LLM_MODEL
 * Optional:
 *   AI_TEST_GEN_MAX_MANIFESTS=5   AI_TEST_GEN_STRICT=1   AI_TEST_GEN_NO_PUSH=1   AI_TEST_GEN_NO_COMMENT=1
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();
const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const MARKER = '<!-- ai-test-gen -->';
const MAX = Number(env.AI_TEST_GEN_MAX_MANIFESTS || 5);
const STRICT = env.AI_TEST_GEN_STRICT !== '0';
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.angular', '.ai-test-gen', '.nx', 'out-tsc']);

const log = (...a) => console.log(...a);
const norm = (p) => p.split(path.sep).join('/').replace(/^\.\//, '');

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

function git(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}
function gitOut(args) {
  const r = git(args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
}

function findManifests(dir = ROOT, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const full = path.join(dir, e.name);
      if (SKIP_DIRS.has(e.name) || full === TOOL_DIR) continue; // never treat the kit's own folder as project code
      findManifests(full, out);
    } else if (e.name.endsWith('.testmanifest.json')) {
      out.push(norm(path.relative(ROOT, path.join(dir, e.name))));
    }
  }
  return out.sort();
}

function listFiles(manifestRel) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, manifestRel), 'utf8'));
    return Array.isArray(m.files) ? m.files.filter((f) => typeof f === 'string').map(norm) : [];
  } catch {
    return [];
  }
}

const LABEL = {
  generated: '✅ generated',
  'up-to-date': '✔ already up to date',
  'skipped-stale': '⚠️ skipped: spec is out of date (refresh locally with `--force`)',
  'skipped-handwritten': '⚠️ skipped: hand-written spec left untouched',
  'skipped-limit': '⏭ skipped: over the per-run limit',
  failed: '❌ failed',
};

function covText(c) {
  if (!c) return '';
  return `${c.met ? '✅' : '⚠️'} lines ${c.lines}% · branches ${c.branches}% · functions ${c.functions}%`;
}

function buildComment(results, commit) {
  const rows = results.map((r) => {
    const status = (LABEL[r.status] || r.status) + (r.status === 'failed' && r.error ? `: ${String(r.error).slice(0, 160)}` : '');
    return `| \`${r.name || r.manifest}\` | \`${r.spec || '?'}\` | ${status.replace(/\|/g, '\\|')} | ${covText(r.coverage)} |`;
  });
  const lines = [MARKER, '### 🤖 ai-test-gen', '', '| Component | Spec | Result | Coverage |', '|---|---|---|---|', ...rows, ''];
  if (commit.state === 'pushed') {
    lines.push(`New specs were committed to this branch (\`${commit.sha}\`). **Please review them before merging.** Passing tests do not prove the tests are good.`);
  } else if (commit.state === 'failed') {
    lines.push(`⚠️ Specs were generated but could not be pushed: ${commit.error}`);
  } else if (commit.state === 'not-pushed') {
    lines.push('Specs were generated but pushing is disabled for this run.');
  }
  return lines.join('\n');
}

function upsertComment(body) {
  const repo = env.GITHUB_REPOSITORY;
  const pr = env.PR_NUMBER;
  if (!repo || !pr || !env.GH_TOKEN) { log('(no PR context or GH_TOKEN, not posting a comment)'); return; }
  const gh = (args, input) => spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8', input, env });
  let existing = null;
  const list = gh(['api', `repos/${repo}/issues/${pr}/comments?per_page=100`]);
  if (list.status === 0) {
    try { existing = JSON.parse(list.stdout).find((c) => typeof c.body === 'string' && c.body.includes(MARKER)); } catch { /* ignore */ }
  }
  const payload = JSON.stringify({ body });
  const r = existing
    ? gh(['api', `repos/${repo}/issues/comments/${existing.id}`, '-X', 'PATCH', '--input', '-'], payload)
    : gh(['api', `repos/${repo}/issues/${pr}/comments`, '-X', 'POST', '--input', '-'], payload);
  if (r.status !== 0) console.log(`::warning::Could not post the PR comment: ${(r.stderr || '').trim().slice(0, 300)}`);
}

// ---------------- main ----------------
if (!env.BASE_SHA) fail('BASE_SHA is not set (the workflow must pass github.event.pull_request.base.sha).');
if (!env.HEAD_REF) fail('HEAD_REF is not set (the workflow must pass github.event.pull_request.head.ref).');

let head;
let changed;
try {
  head = gitOut(['rev-parse', 'HEAD']);
  changed = new Set(gitOut(['diff', '--name-only', '--diff-filter=ACMR', `${env.BASE_SHA}...${head}`]).split('\n').filter(Boolean).map(norm));
} catch (e) {
  fail(`${e.message}\n  Hint: checkout needs "fetch-depth: 0" so the PR can be compared with its base branch.`);
}

const selected = findManifests().filter((m) => changed.has(m) || listFiles(m).some((f) => changed.has(f)));
log(`PR changes ${changed.size} file(s); ${selected.length} manifest(s) affected.`);
if (selected.length === 0) {
  log('Nothing to do: no changed file belongs to a *.testmanifest.json.');
  process.exit(0);
}

const run = selected.slice(0, MAX);
const results = [];
fs.mkdirSync(path.join(ROOT, '.ai-test-gen', 'results'), { recursive: true });
run.forEach((m, i) => {
  const rf = path.join('.ai-test-gen', 'results', `${i}.json`);
  fs.rmSync(path.join(ROOT, rf), { force: true });
  log(`::group::ai-test-gen: ${m}`);
  const r = spawnSync(process.execPath, [path.join(TOOL_DIR, 'gen-test.mjs'), m, '--ci', '--result-file', rf], { cwd: ROOT, stdio: 'inherit', env });
  log('::endgroup::');
  let res = null;
  try { res = JSON.parse(fs.readFileSync(path.join(ROOT, rf), 'utf8')); } catch { /* handled below */ }
  if (!res) res = { manifest: m, status: 'failed', error: `no result written (exit code ${r.status})` };
  if (r.status !== 0 && res.status !== 'failed') res = { ...res, status: 'failed', error: `exit code ${r.status}` };
  res.manifest = res.manifest || m;
  results.push(res);
});
for (const m of selected.slice(MAX)) results.push({ manifest: m, name: path.basename(m).replace(/\.testmanifest\.json$/, ''), status: 'skipped-limit' });
if (selected.length > MAX) log(`::warning::Only the first ${MAX} manifests were processed (AI_TEST_GEN_MAX_MANIFESTS). The rest were skipped to save cost.`);

// Commit ONLY the specs that were just generated.
const newSpecs = results.filter((r) => r.status === 'generated' && r.spec).map((r) => norm(r.spec));
const commit = { state: 'none' };
if (newSpecs.length) {
  const add = git(['add', '--', ...newSpecs]);
  const staged = git(['diff', '--cached', '--quiet']);
  if (add.status === 0 && staged.status === 1) {
    git(['config', 'user.name', 'ai-test-gen[bot]']);
    git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
    const msg = ['test: add AI-generated unit tests', '', 'Generated by ai-test-gen. A human must review these specs before merging.', '', ...newSpecs.map((s) => `- ${s}`)].join('\n');
    const c = git(['commit', '-m', msg]);
    if (c.status !== 0) {
      Object.assign(commit, { state: 'failed', error: `commit failed: ${(c.stderr || c.stdout).trim().slice(0, 200)}` });
    } else if (env.AI_TEST_GEN_NO_PUSH === '1') {
      Object.assign(commit, { state: 'not-pushed' });
    } else {
      git(['pull', '--rebase', 'origin', env.HEAD_REF]); // in case the branch moved while we were running
      const p = git(['push', 'origin', `HEAD:refs/heads/${env.HEAD_REF}`]);
      if (p.status === 0) Object.assign(commit, { state: 'pushed', sha: gitOut(['rev-parse', '--short', 'HEAD']) });
      else Object.assign(commit, { state: 'failed', error: `push rejected: ${(p.stderr || '').trim().slice(0, 200)}` });
    }
  }
}

const body = buildComment(results, commit);
fs.writeFileSync(path.join(ROOT, '.ai-test-gen', 'pr-comment.md'), body);
if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, body + '\n');
if (env.AI_TEST_GEN_NO_COMMENT !== '1') upsertComment(body);

const failed = results.filter((r) => r.status === 'failed').length + (commit.state === 'failed' ? 1 : 0);
log(`\nSummary: ${results.map((r) => `${r.name || r.manifest}=${r.status}`).join(', ')}`);
if (failed && STRICT) {
  console.error(`::error::${failed} problem(s): see the summary above. Set AI_TEST_GEN_STRICT=0 to make this a warning instead.`);
  process.exit(1);
}
