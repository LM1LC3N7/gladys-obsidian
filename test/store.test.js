// /data/state.json: unreadable is not empty, damaged is started over with a
// backup budget, writes are atomic, nothing waits on a stuck disk forever.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { testClock, settle } from './kit/index.mjs';
import { memoryLogger, tempDir } from './helpers.js';

const WALL = Date.UTC(2026, 0, 1);

function store(dir, fs = {}) {
  const clock = testClock({ start: WALL });
  const s = new Store({
    dir,
    fs,
    timers: clock.timers,
    logger: memoryLogger(),
    wallNow: clock.now,
  });
  const loads = [];
  s.onLoad = (state) => loads.push(state);
  s.snapshot = () => ({ salt: loads.at(-1)?.salt, appends: [WALL - 1] });
  return { s, clock, loads };
}

for (const code of ['EACCES', 'EIO', 'EISDIR']) {
  test(`${code} on read: not loaded, never written, read again 10 s later`, async (t) => {
    const dir = await tempDir(t);
    let fail = true;
    const writes = [];
    const { s, clock, loads } = store(dir, {
      readFile: async () => {
        if (fail) throw Object.assign(new Error(code), { code });
        return Buffer.from(JSON.stringify({ appends: [WALL - 5] }));
      },
      writeFile: async (...args) => writes.push(args),
    });
    await s.start();
    assert.equal(s.loaded, false);
    assert.equal(await s.saveNow(100), false);
    assert.equal(writes.length, 0, 'an unreadable file is never overwritten');
    fail = false;
    await clock.advance(10_000);
    await settle();
    assert.equal(s.loaded, true);
    assert.deepEqual(loads[0].appends, [WALL - 5]);
  });
}

for (const [name, content] of [
  ['truncated JSON', '{"appends": [1, 2'],
  ['above 1 MB', `{"pad": "${'x'.repeat(1024 * 1024)}"}`],
]) {
  test(`${name}: started over, backup budget for 24 h, the CA to confirm`, async (t) => {
    const dir = await tempDir(t);
    await writeFile(join(dir, 'state.json'), content);
    const { s, loads } = store(dir);
    await s.start();
    assert.equal(s.loaded, true);
    assert.equal(loads[0].pinLost, true);
    assert.ok(Math.abs(loads[0].distrustUntil - (WALL + 24 * 3600_000)) < 1);
    assert.deepEqual(loads[0].appends, []);
  });
}

test('no file: a fresh state with a salt; saveNow writes it atomically', async (t) => {
  const dir = await tempDir(t);
  const { s, loads } = store(dir);
  await s.start();
  assert.match(loads[0].salt, /^[0-9a-f]{32}$/);
  assert.equal(loads[0].pinLost, false);
  assert.equal(await s.saveNow(1000), true);
  const kept = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  assert.deepEqual(kept.appends, [WALL - 1]);
});

test('a failing write: saveNow is false, the next success true', async (t) => {
  const dir = await tempDir(t);
  let fail = true;
  const { s } = store(dir, {
    rename: async (from, to) => {
      if (fail) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      const { rename } = await import('node:fs/promises');
      return rename(from, to);
    },
  });
  await s.start();
  assert.equal(await s.saveNow(1000), false);
  fail = false;
  assert.equal(await s.saveNow(1000), true);
});

test('a stuck disk: saveNow and stop() give up after their wait', async (t) => {
  const dir = await tempDir(t);
  const { s, clock } = store(dir, { writeFile: () => new Promise(() => {}) });
  await s.start();
  const saving = s.saveNow(1000);
  await settle();
  await clock.advance(1000);
  assert.equal(await saving, false);
  const stopping = s.stop(2000);
  await settle();
  await clock.advance(2000);
  await stopping;
});

test(
  'a real unreadable file (chmod 000) is not an empty one',
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const dir = await tempDir(t);
    const file = join(dir, 'state.json');
    await writeFile(file, '{"appends": []}');
    await chmod(file, 0o000);
    t.after(() => chmod(file, 0o600).catch(() => {}));
    const { s } = store(dir);
    await s.start();
    assert.equal(s.loaded, false);
    assert.equal(await s.saveNow(100), false);
  },
);
