// The real clock, sped up 300 times: the status check runs every 5 minutes,
// never faster, and nothing runs once stopped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ObsidianApp } from '../src/app.js';
import { HEALTH_MS } from '../src/constants.js';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { certs, measurePeriod, realClock, spyOn } from './kit/index.mjs';
import { configFor, fakePlugin, memoryLogger, newKey, tempDir, until } from './helpers.js';

test('the status check: one GET / per 5 minutes (real clock x300)', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { 'Inbox/Gladys.md': '' } });
  const clock = realClock({ speed: 300 });
  const gladys = createFakeGladys({ config: {} });
  // The CA already pinned (the 1 s wait of a save is 3 ms at x300).
  const dataDir = await tempDir(t);
  await writeFile(
    join(dataDir, 'state.json'),
    JSON.stringify({ ca: { pem: certs.plugin.ca.cert, fp: certs.plugin.ca.fingerprint256 } }),
  );
  const app = new ObsidianApp({
    gladys,
    logger: memoryLogger(),
    dataDir,
    monotonic: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
  });
  t.after(async () => {
    app.stop();
    await app.store.stop(200);
    clock.close();
  });
  await app.start(configFor(plugin));
  // The start waits 2 s (7 ms at x300) for /data: a slow read then runs the check itself.
  await until(() => gladys.fake.connectionStatus.connected === true);
  const spy = spyOn(app, 'check', clock);
  const gaps = await measurePeriod(spy, { count: 3, period: HEALTH_MS });
  assert.equal(gaps.length, 2);
  app.stop();
  // The last check may still be on its way to the plugin.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const calls = spy.calls.length;
  const requests = plugin.requests.length;
  await clock.sleep(2 * HEALTH_MS);
  assert.equal(spy.calls.length, calls, 'nothing after stop');
  assert.equal(plugin.requests.length, requests);
});
