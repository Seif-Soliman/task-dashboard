#!/usr/bin/env node
/**
 * ai-test-gen  (Step 1: local version)
 *
 * What it does, in order:
 *   1. Reads a small "manifest" JSON that lists the files for ONE component/service.
 *   2. Sends those files + your testing rules (prompts/angular-testing.md) to any
 *      OpenAI-compatible API (Qwen / Alibaba Model Studio by default).
 *   3. Writes the .spec.ts the model returns.
 *   4. Runs the REAL test runner on that spec. The runner decides pass/fail, not the AI.
 *   5. If tests fail, sends the error back to the model and retries (default 3 attempts).
 *
 * Zero npm dependencies. Needs Node 18+ (uses built-in fetch).
 *
 * Usage:
 *   node ai-test-gen/gen-test.mjs --init src/app/foo/foo.component.ts   # create a manifest
 *   node ai-test-gen/gen-test.mjs src/app/foo/foo.component.testmanifest.json
 *   node ai-test-gen/gen-test.mjs <manifest> --dry-run                  # build prompt only, no API call
 *   node ai-test-gen/gen-test.mjs <manifest> --force                    # overwrite an existing spec
 *   node ai-test-gen/gen-test.mjs <manifest> --no-run                   # write the spec, don't run tests
 *   node ai-test-gen/gen-test.mjs <manifest> --max-attempts 5
 *   node ai-test-gen/gen-test.mjs <manifest> --no-coverage              # skip the coverage step
 *   node ai-test-gen/gen-test.mjs <manifest> --min-coverage 90          # raise all four thresholds
 *
 * Coverage: once the tests pass, the script measures coverage of the main source file, and if it is
 * below your thresholds it asks the model to add tests for the uncovered lines/branches. A passing
 * spec is never replaced by one that fails.
 *
 * Exit codes: 0 = spec written and tests passed (or already up to date)
 *             1 = generation failed (tests never passed / API error)
 *             2 = usage or configuration problem
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.cwd();
const WORK_DIR = path.join(ROOT, '.ai-test-gen');
const HEADER_RE = /^\/\/ ai-test-gen: inputs=([a-f0-9]+)/;

const DEFAULTS = {
  framework: 'vitest',
  promptFile: 'prompts/angular-testing.md',
  testCommand: 'npx ng test --watch=false --include={spec}',
  testTimeoutSeconds: 300,
  maxAttempts: 3,
  temperature: 0.2,
  maxOutputTokens: 6000,
  requestTimeoutSeconds: 180,
  maxInputChars: 120000,
  minTests: 3,
  maxManifestFiles: 12,
  initDepth: 2,
  extraBody: {},
  coverage: true,
  coverageCommand:
    'npx ng test --watch=false --coverage --coverage-reporters=json --include={spec}',
  coverageDir: 'coverage',
  coverageThresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
  coverageMaxRounds: 2,
};

// ---------- small helpers ----------
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Optional machine-readable result (used by the CI driver): --result-file <path>
let RESULT_FILE = null;
const RESULT = { status: 'failed' };
function saveResult(patch) {
  Object.assign(RESULT, patch);
  if (!RESULT_FILE) return;
  try {
    fs.mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
    fs.writeFileSync(RESULT_FILE, JSON.stringify(RESULT, null, 2));
  } catch {
    /* never let reporting break the run */
  }
}

function die(msg, code = 2) {
  console.error(`\n✖ ${msg}\n`);
  if (RESULT_FILE) saveResult({ status: 'failed', error: msg.split('\n')[0] });
  process.exit(code);
}

function inRoot(p) {
  const abs = path.resolve(ROOT, p);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) {
    die(`Path points outside the project folder, refusing: ${p}`);
  }
  return abs;
}

function usage() {
  log(`ai-test-gen — generate an Angular .spec.ts with an LLM, run it, retry on failure

  node ai-test-gen/gen-test.mjs --init <component-or-service.ts>   create a manifest next to it
  node ai-test-gen/gen-test.mjs <manifest.json> [options]

Options:
  --dry-run          build the prompt and save it, but do not call the API
  --force            overwrite an existing spec (a backup is kept in .ai-test-gen/backups)
  --no-run           write the spec but do not run the tests
  --max-attempts N   how many times the model may try (default from config)
  --coverage         measure coverage after the tests pass (default: see config "coverage")
  --no-coverage      skip the coverage step
  --min-coverage N   require N% for statements, branches, functions and lines
  --ci               for pipelines: never overwrite; a stale or hand-written spec is skipped with a warning
  --result-file P    write a JSON summary of what happened to P
  -h, --help         show this help`);
}

function parseArgs(argv) {
  const a = {
    manifest: null,
    init: null,
    dryRun: false,
    force: false,
    noRun: false,
    maxAttempts: null,
    help: false,
    coverage: null,
    minCoverage: null,
    ci: false,
    resultFile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--dry-run') a.dryRun = true;
    else if (x === '--force') a.force = true;
    else if (x === '--no-run') a.noRun = true;
    else if (x === '--ci') a.ci = true;
    else if (x === '--result-file') a.resultFile = argv[++i];
    else if (x === '--coverage') a.coverage = true;
    else if (x === '--no-coverage') a.coverage = false;
    else if (x === '--min-coverage') a.minCoverage = Number(argv[++i]);
    else if (x === '--init') a.init = argv[++i];
    else if (x === '--max-attempts') a.maxAttempts = Number(argv[++i]);
    else if (x === '-h' || x === '--help') a.help = true;
    else if (x.startsWith('--')) die(`Unknown option: ${x}  (try --help)`);
    else if (!a.manifest) a.manifest = x;
    else die(`Unexpected extra argument: ${x}`);
  }
  if (a.maxAttempts !== null && (!Number.isInteger(a.maxAttempts) || a.maxAttempts < 1)) {
    die('--max-attempts must be a whole number >= 1');
  }
  if (a.minCoverage !== null && !(a.minCoverage >= 0 && a.minCoverage <= 100)) {
    die('--min-coverage must be a number between 0 and 100');
  }
  return a;
}

// Only LLM_* variables are read from .env files, so your app's other secrets are never touched.
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*(LLM_[A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

function loadConfig() {
  const file = path.join(TOOL_DIR, 'ai-test-gen.config.json');
  let user = {};
  if (fs.existsSync(file)) {
    try {
      user = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      die(`ai-test-gen.config.json is not valid JSON: ${e.message}`);
    }
  }
  return { ...DEFAULTS, ...user };
}

// ---------- --init : build a manifest automatically ----------
function initManifest(componentPath, cfg) {
  const abs = inRoot(componentPath);
  if (!fs.existsSync(abs) || !abs.endsWith('.ts') || abs.endsWith('.spec.ts')) {
    die(`--init needs an existing .ts source file (not a .spec.ts): ${componentPath}`);
  }
  const found = [abs];
  const seen = new Set([abs]);
  const queue = [[abs, 0]];
  while (queue.length) {
    const [file, depth] = queue.shift();
    const src = fs.readFileSync(file, 'utf8');
    if (depth === 0) {
      for (const m of src.matchAll(/templateUrl\s*:\s*['"`]([^'"`]+)['"`]/g)) {
        const t = path.resolve(path.dirname(file), m[1]);
        if (fs.existsSync(t) && !seen.has(t)) {
          seen.add(t);
          found.push(t);
        }
      }
    }
    if (depth >= cfg.initDepth) continue;
    for (const m of src.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = path.resolve(path.dirname(file), m[1]);
      const hit = [base + '.ts', path.join(base, 'index.ts')].find((c) => fs.existsSync(c));
      if (hit && !hit.endsWith('.spec.ts') && !seen.has(hit)) {
        seen.add(hit);
        found.push(hit);
        queue.push([hit, depth + 1]);
      }
    }
  }
  const files = found.slice(0, cfg.maxManifestFiles).map(rel);
  if (found.length > files.length) {
    log(
      `! Found ${found.length} files, keeping the first ${files.length} (maxManifestFiles). Edit the manifest if you need others.`,
    );
  }
  const source = fs.readFileSync(abs, 'utf8');
  const cls = source.match(/export\s+(?:default\s+)?(?:abstract\s+)?class\s+(\w+)/);
  const base = path.basename(abs);
  const type = /\.component\.ts$/.test(base)
    ? 'component'
    : /\.service\.ts$/.test(base)
      ? 'service'
      : /\.pipe\.ts$/.test(base)
        ? 'pipe'
        : /\.directive\.ts$/.test(base)
          ? 'directive'
          : /\.guard\.ts$/.test(base)
            ? 'guard'
            : 'other';
  const manifest = {
    name: cls ? cls[1] : base.replace(/\.ts$/, ''),
    type,
    spec: rel(abs.replace(/\.ts$/, '.spec.ts')),
    files,
    notes: '',
  };
  const out = abs.replace(/\.ts$/, '.testmanifest.json');
  if (fs.existsSync(out)) die(`Manifest already exists, not overwriting: ${rel(out)}`);
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  log(`✔ Created ${rel(out)}`);
  log(
    '  Open it and delete files the test does not need (child components, big models) to save tokens.',
  );
  log(`  Then run:  node ai-test-gen/gen-test.mjs ${rel(out)}`);
}

// ---------- manifest + prompt ----------
function loadManifest(file) {
  const abs = inRoot(file);
  if (!fs.existsSync(abs)) die(`Manifest not found: ${file}`);
  let m;
  try {
    m = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    die(`Manifest is not valid JSON (${file}): ${e.message}`);
  }
  if (typeof m.name !== 'string' || !m.name) die('Manifest needs a "name" (string).');
  if (typeof m.spec !== 'string' || !m.spec.endsWith('.spec.ts'))
    die('Manifest "spec" must be a path ending in .spec.ts');
  if (
    !Array.isArray(m.files) ||
    m.files.length === 0 ||
    m.files.some((f) => typeof f !== 'string')
  ) {
    die('Manifest "files" must be a non-empty list of paths.');
  }
  if (m.files.some((f) => f.endsWith('.spec.ts')))
    die('Do not list .spec.ts files in "files" — only source files.');
  for (const f of m.files) {
    if (!fs.existsSync(inRoot(f))) die(`Manifest lists a file that does not exist: ${f}`);
  }
  inRoot(m.spec);
  return { type: 'component', notes: '', ...m };
}

function readPrompt(cfg) {
  const p = path.isAbsolute(cfg.promptFile) ? cfg.promptFile : path.join(TOOL_DIR, cfg.promptFile);
  if (!fs.existsSync(p)) die(`Prompt file not found: ${p}`);
  return fs.readFileSync(p, 'utf8').replaceAll('{{FRAMEWORK}}', cfg.framework);
}

function fenceFor(text) {
  let f = '```';
  while (text.includes(f)) f += '`';
  return f;
}

const LANG = {
  '.ts': 'typescript',
  '.html': 'html',
  '.scss': 'scss',
  '.css': 'css',
  '.json': 'json',
};

function buildMessages(manifest, sources, promptText, cfg) {
  const system = `${promptText.trim()}

## Output contract (always applies)
- Reply with exactly ONE fenced \`\`\`typescript code block containing the COMPLETE contents of the spec file.
- No explanations before or after the code block.
- Only import things that exist in the provided files, in Angular, or in ${cfg.framework}.
- Import source files with paths relative to the spec file location.
- Never edit the source files; you only write the spec.`;

  const parts = sources.map((s) => {
    const fence = fenceFor(s.text);
    const lang = LANG[path.extname(s.rel)] || '';
    return `### ${s.rel}\n${fence}${lang}\n${s.text.replace(/\s+$/, '')}\n${fence}`;
  });
  const user = `Write the unit tests for \`${manifest.name}\` (${manifest.type}).
The spec file will be saved at: ${manifest.spec}

Source files:

${parts.join('\n\n')}
${manifest.notes ? `\nExtra instructions from the developer:\n${manifest.notes}\n` : ''}`;
  return { system, user };
}

// ---------- calling the model ----------
async function chat(llm, cfg, messages) {
  const url = llm.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const body = {
    model: llm.model,
    messages,
    temperature: cfg.temperature,
    max_tokens: cfg.maxOutputTokens,
    ...cfg.extraBody,
  };
  const tries = 4;
  for (let i = 1; i <= tries; i++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${llm.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.requestTimeoutSeconds * 1000),
      });
    } catch (e) {
      if (i === tries) throw new Error(`Could not reach the API at ${url}: ${e.message}`);
      log(`  network problem (${e.message}), retrying…`);
      await sleep(2000 * 2 ** (i - 1));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (i === tries)
        throw new Error(
          `API kept answering ${res.status} (rate limit or server trouble). Wait a bit and run again.`,
        );
      const ra = Number(res.headers.get('retry-after'));
      const wait = ra > 0 ? ra * 1000 : 2000 * 2 ** (i - 1);
      log(`  API said ${res.status}; waiting ${Math.round(wait / 1000)}s then retrying…`);
      await sleep(wait);
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      let hint = '';
      if (res.status === 401 || res.status === 403)
        hint =
          '\n  Hint: wrong/expired key, or the key belongs to a different region than LLM_BASE_URL.';
      if (res.status === 404) hint = '\n  Hint: check LLM_BASE_URL and LLM_MODEL spelling.';
      if (res.status === 400)
        hint =
          '\n  Hint: if the message mentions enable_thinking, edit "extraBody" in ai-test-gen.config.json.';
      throw new Error(`API error ${res.status}: ${text.slice(0, 600)}${hint}`);
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`API returned something that is not JSON: ${text.slice(0, 300)}`);
    }
    const choice = json.choices?.[0];
    const content = choice?.message?.content;
    if (!content) throw new Error(`API returned no content: ${text.slice(0, 400)}`);
    return { content, finishReason: choice.finish_reason, usage: json.usage || {} };
  }
}

// ---------- reading the model's answer ----------
function extractSpec(reply) {
  const closed = [...reply.matchAll(/```[a-zA-Z]*\r?\n([\s\S]*?)\r?\n?```/g)].map((m) => m[1]);
  const withDescribe = closed.filter((b) => b.includes('describe('));
  if (withDescribe.length)
    return withDescribe.sort((a, b) => b.length - a.length)[0].replace(/^\uFEFF/, '');
  if (!closed.length && reply.includes('describe(')) {
    const open = reply.match(/```[a-zA-Z]*\r?\n([\s\S]*)$/);
    return (open ? open[1] : reply).replace(/^\uFEFF/, '');
  }
  return null;
}

function sanityCheck(code, cfg) {
  if (!/\bdescribe\(/.test(code)) return 'The file has no describe() block.';
  const tests = (code.match(/\b(?:it|test)\(/g) || []).length;
  if (tests < cfg.minTests)
    return `Only ${tests} test(s) found; write at least ${cfg.minTests} meaningful tests.`;
  if (!/\bexpect\(/.test(code)) return 'No expect() assertions found.';
  return null;
}

// ---------- running the real tests ----------
function runTests(cfg, specRel) {
  const cmd = cfg.testCommand.replaceAll('{spec}', `"${specRel}"`);
  const r = spawnSync(cmd, {
    shell: true,
    cwd: ROOT,
    encoding: 'utf8',
    timeout: cfg.testTimeoutSeconds * 1000,
    maxBuffer: 50 * 1024 * 1024,
  });
  const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
  let output = stripAnsi(`${r.stdout || ''}\n${r.stderr || ''}`).trim();
  if (timedOut)
    output += `\n\n[ai-test-gen] Test command timed out after ${cfg.testTimeoutSeconds}s and was stopped.`;
  if (r.error && !timedOut)
    output += `\n\n[ai-test-gen] Could not start the test command: ${r.error.message}`;
  return { ok: r.status === 0 && !r.error, output, cmd, timedOut };
}

function clip(s, head = 2000, tail = 6000) {
  if (s.length <= head + tail) return s;
  return `${s.slice(0, head)}\n…(middle of output removed)…\n${s.slice(-tail)}`;
}

function failureFeedback(run, attempt, max) {
  return `The test run FAILED (attempt ${attempt} of ${max}).
Command: ${run.cmd}

Output:
\`\`\`
${clip(run.output)}
\`\`\`

Fix the spec so it compiles and every test passes.
- Do not weaken the tests (no empty tests, no deleting valid assertions). Only change an expectation if the source code shows your expectation was wrong.
- If something in the source looks like a bug, keep the test matching the real behaviour and add a "// REVIEW:" comment above it.
Return the COMPLETE corrected file in ONE \`\`\`typescript code block.`;
}

// ---------- coverage ----------
function runCommand(template, vars, timeoutSec) {
  let cmd = template;
  for (const [k, v] of Object.entries(vars)) cmd = cmd.replaceAll(`{${k}}`, `"${v}"`);
  const r = spawnSync(cmd, {
    shell: true,
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    maxBuffer: 50 * 1024 * 1024,
  });
  const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
  let output = stripAnsi(`${r.stdout || ''}\n${r.stderr || ''}`).trim();
  if (timedOut)
    output += `\n\n[ai-test-gen] Command timed out after ${timeoutSec}s and was stopped.`;
  if (r.error && !timedOut)
    output += `\n\n[ai-test-gen] Could not start the command: ${r.error.message}`;
  return { ok: r.status === 0 && !r.error, output, cmd };
}

// All coverage-final.json files (Istanbul JSON format) under the coverage folder, with their mtimes.
function listCoverageJson(dir) {
  const base = path.resolve(ROOT, dir);
  const found = new Map();
  const walk = (d, depth) => {
    if (depth > 5) return;
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === 'coverage-final.json') found.set(p, fs.statSync(p).mtimeMs);
    }
  };
  if (fs.existsSync(base)) walk(base, 0);
  return found;
}

// The newest coverage file that is new or was rewritten since `before` (so old reports are never used).
function findFreshCoverage(dir, before) {
  let best = null;
  for (const [p, t] of listCoverageJson(dir)) {
    if ((!before.has(p) || t > before.get(p)) && (!best || t > best.t)) best = { p, t };
  }
  return best ? best.p : null;
}

const pct = (covered, total) => (total === 0 ? 100 : Math.round((covered / total) * 10000) / 100);

function parseCoverage(file, targetRel) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const norm = (s) => s.replace(/\\/g, '/');
  const want = norm(targetRel);
  const key = Object.keys(data).find((k) => norm(k) === want || norm(k).endsWith('/' + want));
  if (!key) return null;
  const f = data[key];

  const s = Object.values(f.s || {});
  const fn = Object.values(f.f || {});
  const paths = Object.values(f.b || {}).flat();

  // A line counts as covered if any statement starting on it ran (same rule Istanbul uses).
  const lineHits = new Map();
  for (const [id, loc] of Object.entries(f.statementMap || {})) {
    const line = loc.start.line;
    const hits = (f.s || {})[id] || 0;
    if (!lineHits.has(line) || lineHits.get(line) < hits) lineHits.set(line, hits);
  }
  const lines = [...lineHits.values()];

  const uncoveredLines = [...lineHits.entries()]
    .filter(([, h]) => h === 0)
    .map(([l]) => l)
    .sort((a, b) => a - b);
  const uncoveredFunctions = Object.entries(f.fnMap || {})
    .filter(([id]) => ((f.f || {})[id] || 0) === 0)
    .map(([, m]) => ({ name: m.name, line: m.decl?.start?.line || m.loc?.start?.line }));
  const uncoveredBranches = [];
  for (const [id, counts] of Object.entries(f.b || {})) {
    const bm = (f.branchMap || {})[id] || {};
    counts.forEach((c, i) => {
      if (c !== 0) return;
      const line = bm.locations?.[i]?.start?.line || bm.loc?.start?.line || bm.line;
      uncoveredBranches.push({ line, type: bm.type, index: i, total: counts.length });
    });
  }

  return {
    statements: pct(s.filter((n) => n > 0).length, s.length),
    branches: pct(paths.filter((n) => n > 0).length, paths.length),
    functions: pct(fn.filter((n) => n > 0).length, fn.length),
    lines: pct(lines.filter((n) => n > 0).length, lines.length),
    uncoveredLines,
    uncoveredFunctions,
    uncoveredBranches,
  };
}

function describePath(type, i, n) {
  if (type === 'if')
    return i === 0
      ? 'the "if" branch is never taken'
      : 'the "else" path (condition false) is never taken';
  if (type === 'cond-expr')
    return i === 0
      ? 'the "true" side of a ternary is never taken'
      : 'the "false" side of a ternary is never taken';
  if (type === 'binary-expr')
    return `operand ${i + 1} of ${n} in a ||, && or ?? expression is never evaluated`;
  if (type === 'default-arg') return 'a default value is never used';
  if (type === 'switch') return `switch case ${i + 1} is never reached`;
  return `branch path ${i + 1} of ${n} is never taken`;
}

function sourceLine(targetRel, line) {
  try {
    const t = fs.readFileSync(inRoot(targetRel), 'utf8').split(/\r?\n/)[line - 1];
    return t === undefined ? '' : t.trim().slice(0, 140);
  } catch {
    return '';
  }
}

function belowThresholds(rep, thr) {
  return ['statements', 'branches', 'functions', 'lines'].filter((k) => rep[k] < thr[k]);
}

function fmtReport(rep) {
  return `statements ${rep.statements}% | branches ${rep.branches}% | functions ${rep.functions}% | lines ${rep.lines}%`;
}

function coverageFeedback(rep, targetRel, thr, low) {
  const items = [];
  const seen = new Set();
  const add = (line, text) => {
    const k = `${line}|${text}`;
    if (seen.has(k) || items.length >= 25) return;
    seen.add(k);
    const src = line ? sourceLine(targetRel, line) : '';
    items.push(`- line ${line ?? '?'}: ${text}${src ? `\n    source: ${src}` : ''}`);
  };
  for (const b of rep.uncoveredBranches) add(b.line, describePath(b.type, b.index, b.total));
  for (const fn of rep.uncoveredFunctions) add(fn.line, `function "${fn.name}" is never called`);
  for (const l of rep.uncoveredLines) add(l, 'this line never runs');
  return `Your tests pass. Coverage of ${targetRel} is:
${fmtReport(rep)}
Required: ${low.map((k) => `${k} ≥ ${thr[k]}%`).join(', ')}.

Not covered yet:
${items.join('\n')}

Add or extend tests so these paths run. Keep ALL existing tests and make sure every test still passes.
Skip a path only if it is truly unreachable. Do not weaken or delete existing assertions.
Return the COMPLETE updated spec file in ONE \`\`\`typescript code block.`;
}

// Runs after the tests already pass. A passing spec is never replaced by a failing one.
async function coveragePhase(ctx) {
  const { cfg, manifest, thr, llm, logDir } = ctx;
  const used = { in: 0, out: 0 };
  const target = manifest.coverageTarget || manifest.files.find((f) => f.endsWith('.ts'));
  if (!target) {
    log('\n[coverage] no .ts file in the manifest to measure; skipping.');
    return used;
  }

  for (let round = 0; round <= cfg.coverageMaxRounds; round++) {
    log(
      `\n[coverage${round ? ` — improvement round ${round}/${cfg.coverageMaxRounds}` : ''}] measuring ${target} …`,
    );
    const before = listCoverageJson(cfg.coverageDir);
    const run = runCommand(
      cfg.coverageCommand,
      { spec: manifest.spec, target },
      cfg.testTimeoutSeconds,
    );
    fs.writeFileSync(path.join(logDir, `coverage-round-${round}-output.txt`), run.output);
    const file = findFreshCoverage(cfg.coverageDir, before);
    const rep = file ? parseCoverage(file, target) : null;
    if (!rep) {
      log(
        '  ! Could not read coverage data, so the coverage step is skipped (your spec is still saved and passing).',
      );
      log(
        `    ${file ? `${rel(file)} has no entry for ${target}` : `no fresh coverage-final.json found under "${cfg.coverageDir}"`}.`,
      );
      log(
        '    Is @vitest/coverage-v8 installed? Does "coverageCommand" in the config work by hand? Details: ' +
          rel(logDir) +
          '/',
      );
      return used;
    }
    log(`  ${fmtReport(rep)}`);
    const low = belowThresholds(rep, thr);
    ctx.lastReport = {
      statements: rep.statements,
      branches: rep.branches,
      functions: rep.functions,
      lines: rep.lines,
      met: low.length === 0,
    };
    if (!low.length) {
      log('  ✔ coverage thresholds met');
      return used;
    }
    log(`  below target: ${low.map((k) => `${k} (need ${thr[k]}%)`).join(', ')}`);
    if (round === cfg.coverageMaxRounds) {
      log(
        `  Still below target after ${cfg.coverageMaxRounds} improvement round(s). Keeping the passing spec; add the missing tests by hand, or raise "coverageMaxRounds".`,
      );
      return used;
    }

    const messages = [
      { role: 'system', content: ctx.system },
      { role: 'user', content: ctx.user },
      { role: 'assistant', content: ctx.passingReply },
      { role: 'user', content: coverageFeedback(rep, target, thr, low) },
    ];
    log('  asking the model for tests that cover the gaps…');
    let res;
    try {
      res = await chat(llm, cfg, messages);
    } catch (e) {
      log(`  ! ${e.message}\n    Keeping the passing spec.`);
      return used;
    }
    used.in += res.usage.prompt_tokens || 0;
    used.out += res.usage.completion_tokens || 0;
    fs.writeFileSync(path.join(logDir, `coverage-round-${round + 1}-response.txt`), res.content);
    const code = res.finishReason === 'length' ? null : extractSpec(res.content);
    const problem = code ? sanityCheck(code, cfg) : 'reply was cut off or had no code block';
    if (problem) {
      log(`  ✖ ${problem}. Keeping the passing spec.`);
      return used;
    }

    ctx.writeSpec(code);
    const t = runTests(cfg, manifest.spec);
    fs.writeFileSync(path.join(logDir, `coverage-round-${round + 1}-test-output.txt`), t.output);
    if (!t.ok) {
      ctx.writeSpec(ctx.passingCode);
      log(
        '  ✖ the extra tests did not pass, so they were discarded. Your previous passing spec was restored.',
      );
      return used;
    }
    log('  ✔ extended spec passes');
    ctx.passingReply = res.content;
    ctx.passingCode = code;
  }
  return used;
}

// ---------- main ----------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    process.exit(0);
  }
  if (!args.manifest && !args.init) {
    usage();
    process.exit(2);
  }
  if (args.resultFile) RESULT_FILE = path.resolve(ROOT, args.resultFile);

  loadEnvFile(path.join(TOOL_DIR, '.env'));
  loadEnvFile(path.join(ROOT, '.env'));
  const cfg = loadConfig();

  if (args.init) return initManifest(args.init, cfg);

  const maxAttempts = args.maxAttempts ?? cfg.maxAttempts;
  const coverageOn = args.coverage ?? cfg.coverage;
  const thr = { statements: 80, branches: 80, functions: 80, lines: 80, ...cfg.coverageThresholds };
  if (args.minCoverage !== null) for (const k of Object.keys(thr)) thr[k] = args.minCoverage;
  const manifest = loadManifest(args.manifest);
  saveResult({
    manifest: args.manifest,
    name: manifest.name,
    spec: manifest.spec,
    status: 'failed',
  });
  const promptText = readPrompt(cfg);
  const sources = manifest.files.map((f) => ({ rel: f, text: fs.readFileSync(inRoot(f), 'utf8') }));
  const totalChars = sources.reduce((n, s) => n + s.text.length, 0);
  if (totalChars > cfg.maxInputChars) {
    die(
      `Source files total ${totalChars} characters, over the limit of ${cfg.maxInputChars}. Remove files from the manifest (or raise maxInputChars).`,
    );
  }

  const specAbs = inRoot(manifest.spec);
  const hash = sha(
    [
      cfg.framework,
      promptText,
      JSON.stringify({
        n: manifest.name,
        t: manifest.type,
        s: manifest.spec,
        notes: manifest.notes,
      }),
      ...sources.map((s) => `${s.rel}\n${s.text}`),
    ].join('\n--\n'),
  ).slice(0, 16);

  // Protect existing specs: skip when up to date, refuse to overwrite otherwise.
  let original = null;
  if (fs.existsSync(specAbs)) {
    original = fs.readFileSync(specAbs, 'utf8');
    const m = original.match(HEADER_RE);
    if (m && m[1] === hash && !args.force) {
      log(
        `✔ ${manifest.spec} is already up to date with its inputs. Nothing to do (use --force to regenerate).`,
      );
      saveResult({ status: 'up-to-date' });
      return;
    }
    if (!args.force && args.ci) {
      const why = m ? 'stale' : 'handwritten';
      const text = m
        ? `${manifest.spec} was generated earlier but its source files changed since. It was NOT touched. To refresh it, run locally: node ai-test-gen/gen-test.mjs ${args.manifest} --force`
        : `${manifest.spec} already exists and was not generated by ai-test-gen, so it was NOT touched.`;
      log(`::warning file=${manifest.spec}::${text}`);
      log(text);
      saveResult({ status: `skipped-${why}` });
      return;
    }
    if (!args.force) {
      die(
        `${manifest.spec} already exists and ${m ? 'the source files or rules changed since it was generated' : 'was not generated by this tool'}.\n  Nothing was changed. Re-run with --force to regenerate (your current file is backed up first).`,
      );
    }
  }

  const { system, user } = buildMessages(manifest, sources, promptText, cfg);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logDir = path.join(WORK_DIR, 'logs', `${manifest.name}-${stamp}`);
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, 'prompt-system.txt'), system);
  fs.writeFileSync(path.join(logDir, 'prompt-user.txt'), user);
  log(`Target: ${manifest.name} → ${manifest.spec}`);
  log(
    `Inputs: ${sources.length} file(s), ~${Math.round((system.length + user.length) / 4)} input tokens (rough estimate)`,
  );

  if (args.dryRun) {
    log(`✔ Dry run. Prompt saved in ${rel(logDir)}/ — no API call was made.`);
    return;
  }

  const llm = {
    baseUrl: process.env.LLM_BASE_URL,
    apiKey: process.env.LLM_API_KEY,
    model: process.env.LLM_MODEL,
  };
  const missing = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'].filter((k) => !process.env[k]);
  if (missing.length)
    die(
      `Missing settings: ${missing.join(', ')}.\n  Copy ai-test-gen/.env.example to ai-test-gen/.env and fill it in.`,
    );
  log(`Model:  ${llm.model} @ ${llm.baseUrl}`);

  if (original !== null) {
    const backupDir = path.join(WORK_DIR, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const b = path.join(backupDir, `${manifest.name}-${stamp}.spec.ts`);
    fs.writeFileSync(b, original);
    log(`Backup of the existing spec: ${rel(b)}`);
  }

  const writeSpec = (code) => {
    fs.mkdirSync(path.dirname(specAbs), { recursive: true });
    fs.writeFileSync(
      specAbs,
      `// ai-test-gen: inputs=${hash} | model=${llm.model}\n${code.trimEnd()}\n`,
    );
  };
  let passingCode = null;
  let passingReply = null;
  let lastReply = null;
  let lastCode = null;
  let feedback = null;
  let success = false;
  let tokensIn = 0;
  let tokensOut = 0;
  let attemptsUsed = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsUsed = attempt;
    // Only the latest failed try is sent back — keeps token use (and free quota) low.
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
    if (lastReply && feedback) {
      messages.push({ role: 'assistant', content: lastReply }, { role: 'user', content: feedback });
    }
    log(`\n[attempt ${attempt}/${maxAttempts}] asking the model…`);
    let res;
    try {
      res = await chat(llm, cfg, messages);
    } catch (e) {
      die(e.message, 1);
    }
    tokensIn += res.usage.prompt_tokens || 0;
    tokensOut += res.usage.completion_tokens || 0;
    lastReply = res.content;
    fs.writeFileSync(path.join(logDir, `attempt-${attempt}-response.txt`), res.content);

    if (res.finishReason === 'length') {
      log('  ✖ reply was cut off (hit max output tokens)');
      feedback =
        'Your reply was cut off before the file was finished. Return a shorter but COMPLETE file (fewer, focused tests) in ONE ```typescript block.';
      continue;
    }
    const code = extractSpec(res.content);
    if (!code) {
      log('  ✖ no code block found in the reply');
      feedback =
        'Your reply did not contain a complete ```typescript code block with a describe() block. Return the COMPLETE spec file in ONE ```typescript block and nothing else.';
      continue;
    }
    lastCode = code;
    const problem = sanityCheck(code, cfg);
    if (problem) {
      log(`  ✖ ${problem}`);
      feedback = `${problem} Return the COMPLETE improved spec in ONE \`\`\`typescript block.`;
      continue;
    }

    writeSpec(code);
    log(`  wrote ${manifest.spec}`);

    if (args.noRun) {
      success = true;
      break;
    }

    log('  running the real tests…');
    const run = runTests(cfg, manifest.spec);
    fs.writeFileSync(path.join(logDir, `attempt-${attempt}-test-output.txt`), run.output);
    if (run.ok) {
      success = true;
      passingCode = code;
      passingReply = res.content;
      log('  ✔ tests passed');
      break;
    }
    log('  ✖ tests failed — sending the error back to the model');
    feedback = failureFeedback(run, attempt, maxAttempts);
  }

  let coverageResult = null;
  if (success && !args.noRun && coverageOn) {
    const ctx = {
      cfg,
      manifest,
      thr,
      llm,
      logDir,
      system,
      user,
      passingCode,
      passingReply,
      writeSpec,
      lastReport: null,
    };
    const extra = await coveragePhase(ctx);
    tokensIn += extra.in;
    tokensOut += extra.out;
    coverageResult = ctx.lastReport;
  }

  log(`\nTokens used (as reported by the API): ${tokensIn} in / ${tokensOut} out`);

  if (success) {
    saveResult({
      status: 'generated',
      attempts: attemptsUsed,
      coverage: coverageResult,
      tokens: { in: tokensIn, out: tokensOut },
    });
    log(`\n✔ Done in ${attemptsUsed} attempt(s): ${manifest.spec}`);
    log(
      args.noRun
        ? '  (tests were NOT run because of --no-run)'
        : '  Review the file (look for "// REVIEW:" comments), then commit it.',
    );
    return;
  }

  // Failure: put things back the way they were and keep the last try for inspection.
  if (original !== null) fs.writeFileSync(specAbs, original);
  else if (fs.existsSync(specAbs)) fs.unlinkSync(specAbs);
  if (lastCode) {
    const failedDir = path.join(WORK_DIR, 'failed');
    fs.mkdirSync(failedDir, { recursive: true });
    const f = path.join(failedDir, `${manifest.name}.spec.ts.txt`);
    fs.writeFileSync(f, lastCode);
    log(`Last attempt saved for inspection: ${rel(f)}`);
  }
  saveResult({ attempts: attemptsUsed, tokens: { in: tokensIn, out: tokensOut } });
  die(
    `No passing spec after ${maxAttempts} attempt(s). Your project was left unchanged.\n  Details: ${rel(logDir)}/`,
    1,
  );
}

main().catch((e) => die(`Unexpected error: ${e.stack || e.message}`, 1));
