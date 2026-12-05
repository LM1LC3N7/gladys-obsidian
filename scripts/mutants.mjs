// -----------------------------------------------------------------------------
// Mutants of the guards of gladys-obsidian. Each one breaks one guard; the
// whole suite must fail, never hang. Run one at a time in a private copy of
// the repository (never the working tree), under a RAM cap and a deadline
// that kills the whole process group:
//
//   node scripts/mutants.mjs [names...]
//   MUTANTS_REPO=<another clone> node scripts/mutants.mjs   (default: this repository)
//
// The unmodified suite runs first in the copy: red, the run stops ("baseline
// FAILED", exit 1) and no mutant is judged.
//
// Needs `memcap`, `setsid` and `timeout` (the dev VM). Not in the image.
// -----------------------------------------------------------------------------

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(
  process.env.MUTANTS_REPO ?? join(dirname(fileURLToPath(import.meta.url)), '..'),
);
const only = process.argv.slice(2);

const A = 'src/app.js';
const H = 'src/http.js';
const C = 'src/config.js';
const O = 'src/obsidian.js';
const D = 'src/store.js';
const G = 'src/handlers.js';

/** [name, [file, from, to], ...]: each `from` must occur exactly once. */
const MUTANTS = [
  // Trust.
  ['tls-not-checked', [H, 'if (ca && !socket.authorized) {', 'if (false) {']],
  [
    'probe-leaf-not-checked',
    [H, 'leafFp === caFp || (leaf.checkIssued(ca.x509) && leaf.verify(ca.x509.publicKey))', 'true'],
  ],
  ['pin-lost-relearnt', [A, 'if (!typed && this.pinLost) {', 'if (false) {']],
  ['typed-ignored', [A, 'if (typed && found.caFp !== typed) {', 'if (false) {']],
  ['pin-not-saved-first', [A, 'if (!(await this.store.saveNow(SAVE_WAIT_MS))) {', 'if (false) {']],
  // Answers.
  ['no-size-cap', [H, '            if (size > maxBytes) {', '            if (false) {']],
  [
    'redirect-anywhere',
    [O, 'if (url.origin !== new URL(origin).origin || url.search || url.hash) return null;', ''],
  ],
  [
    'redirect-dotdot',
    [
      O,
      "if (segments.some((s) => !s || s === '.' || s === '..' || s.includes('/'))) return null;",
      '',
    ],
  ],
  // The note path.
  ['path-md-segment', [C, '(i < segments.length - 1 && /\\.md$/i.test(segment)) ||', '']],
  ['path-dotdot', [C, "segment === '..' ||", '']],
  [
    'note-created',
    [
      A,
      'if (!note) throw new UserError(T.noteMissing(path));',
      'if (!note) return { status: "x" };',
    ],
  ],
  // Key.
  ['refusal-ignored', [A, 'if (!bypassRefusal && this.isRefused()) return T.badKey;', '']],
  [
    'new-key-not-tried',
    [A, "if ([...this.verdicts.values()].includes('refused')) return false;", ''],
  ],
  [
    'marks-not-erased',
    [A, '      this.refusedMarks = undefined;\n      this.save();', '      this.save();'],
  ],
  [
    '401-is-refusal',
    [
      A,
      'text = (await this.confirmKey(key)) ? T.pluginError(err.message) : T.badKey;',
      'this.markRefused(key);\n        text = T.badKey;',
    ],
  ],
  [
    'health-with-refused-key',
    [A, 'if (!this.trustBlocked && !this.isRefused()) {', 'if (!this.trustBlocked) {'],
  ],
  // Pause.
  ['pause-ignored', [A, 'if (paused > 0) return T.paused(paused);', '']],
  [
    'pause-not-kept',
    [
      D,
      'const left = state.pause ? Math.min(state.pause.until - wall, PAUSE.max) : 0;',
      'const left = 0;',
    ],
  ],
  // Cap.
  ['cap-off-by-one', [A, 'if (this.appends.length >= cap) {', 'if (this.appends.length > cap) {']],
  [
    'cap-not-restored',
    [
      D,
      'const appends = state.appends.filter((at) => wall - at >= 0 && wall - at < DAY);',
      'const appends = [];',
    ],
  ],
  [
    'backup-off',
    [
      A,
      '} else if (this.appends.filter((e) => !e.saved).length > BACKUP_BUDGET) {',
      '} else if (false) {',
    ],
  ],
  [
    'distrust-ignored',
    [
      A,
      'const saved = !distrust && (await this.store.saveNow(SAVE_WAIT_MS));',
      'const saved = await this.store.saveNow(SAVE_WAIT_MS);',
    ],
  ],
  [
    'not-sent-counted',
    [
      A,
      '        if (!failure.sent) {\n          this.unreserve(entry);',
      '        if (!failure.sent) {',
    ],
  ],
  [
    'maybe-sent-uncounted',
    [
      A,
      "        this.logger.warn('Append sent without confirmation');",
      '        this.unreserve(entry);',
    ],
  ],
  // /data.
  ['unreadable-is-empty', [D, "if (err?.code === 'ENOENT') {", 'if (true) {']],
  [
    'damaged-trusted',
    [
      D,
      'return { ...sanitizeState({}), distrustUntil: this.wallNow() + DAY, pinLost: true };',
      'return sanitizeState({});',
    ],
  ],
  // getConfig.
  ['config-retry-storm', [G, 'delay = Math.min(delay * 2, CONFIG_RETRY.max);', 'delay = 0;']],
];

function apply(file, from, to) {
  const text = readFileSync(file, 'utf8');
  const count = text.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`${count} occurrences of ${JSON.stringify(from.slice(0, 60))}`);
  }
  writeFileSync(
    file,
    text.replace(from, () => to),
  );
}

/** The whole suite in `cwd`, its process group killed at the deadline. */
function suite(cwd) {
  const started = Date.now();
  const run = spawnSync(
    'setsid',
    [
      'memcap',
      '-m',
      '3G',
      'timeout',
      '-k',
      '5',
      '300',
      'node',
      '--test',
      '--test-timeout=60000',
      '--test-concurrency=2',
      'test/*.test.js',
    ],
    { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const out = `${run.stdout}${run.stderr}`;
  return {
    status: run.status,
    failed: /ℹ fail (\d+)/.exec(out)?.[1],
    hung: run.status === 124 || run.status === 137,
    seconds: Math.round((Date.now() - started) / 1000),
    failures: [...new Set(out.split('\n').filter((l) => /^✖ [a-z]/.test(l)))],
  };
}

// A private copy (node_modules copied, never linked), removed at the end.
// Only `.git` itself is left out (`.github` holds the release script a test imports).
const git = join(repo, '.git');
const work = mkdtempSync(join(tmpdir(), 'obsidian-mutants-'));
let survivors = 0;
try {
  const copy = join(work, 'repo');
  cpSync(repo, copy, {
    recursive: true,
    filter: (src) => src !== git && !src.startsWith(`${git}${sep}`),
  });
  const base = suite(copy);
  console.log(`baseline: exit ${base.status}, fail ${base.failed}, ${base.seconds} s`);
  if (base.status !== 0 || base.failed !== '0') {
    console.log('baseline FAILED: the unmodified suite is red, no mutant judged');
    for (const line of base.failures) console.log(`  ${line}`);
    survivors = Infinity;
  }
  for (const [name, ...edits] of survivors === 0 ? MUTANTS : []) {
    if (only.length > 0 && !only.includes(name)) {
      continue;
    }
    const originals = new Map();
    let line;
    try {
      for (const [file, from, to] of edits) {
        const path = join(copy, file);
        if (!originals.has(path)) {
          originals.set(path, readFileSync(path, 'utf8'));
        }
        apply(path, from, to);
      }
      const run = suite(copy);
      const killed = !run.hung && run.failed !== undefined && run.failed !== '0';
      if (!killed) {
        survivors += 1;
      }
      const verdict = run.hung ? `HUNG(${run.status})` : killed ? 'KILLED' : 'SURVIVED';
      line = `${name}: ${verdict} (fail ${run.failed}, ${run.seconds} s)`;
    } catch (err) {
      survivors += 1;
      line = `${name}: ERROR ${err.message}`;
    } finally {
      for (const [path, original] of originals) {
        writeFileSync(path, original);
      }
    }
    console.log(line);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exitCode = survivors > 0 ? 1 : 0;
