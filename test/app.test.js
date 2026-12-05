// The integration against the SDK's fake Gladys and a fake Local REST API
// plugin over real HTTPS (CA + leaf, like the plugin since its CA/leaf split).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { SCENE_ACTIONS, WIDGETS } from '../src/constants.js';
import { NetError } from '../src/http.js';
import { certs, reply } from './kit/index.mjs';
import { configFor, fakePlugin, newKey, setup, tempDir, until } from './helpers.js';

const NOTE = 'Inbox/Gladys.md';
const status = (gladys) => gladys.fake.connectionStatus;
const state = async (dir) => JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = (promise) =>
  promise.then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );

/** A /data whose writes can be held (`slow`, then `release()`) or fail (`fail`). */
function gatedFs() {
  const gate = { slow: false, fail: false, entered: 0, release: () => {} };
  gate.fs = {
    writeFile: async (...args) => {
      if (gate.slow) {
        gate.entered += 1;
        await new Promise((resolve) => {
          gate.release = resolve;
        });
      }
      if (gate.fail) throw Object.assign(new Error('disk'), { code: 'EIO' });
      return fsp.writeFile(...args);
    },
  };
  return gate;
}

test('first start: the CA pinned in /data before the key is sent, then connected', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: 'Hello\n' } });
  const { gladys, dir } = await setup(t, { config: configFor(plugin) });
  assert.equal(status(gladys).connected, true, JSON.stringify(status(gladys)));
  assert.match(status(gladys).message.en, /Local REST API 5\.6\.0/);
  // The fingerprint of the pinned CA is shown, to compare with the plugin's.
  assert.ok(status(gladys).message.en.includes(certs.plugin.ca.fingerprint256));
  assert.ok(status(gladys).message.fr.includes(certs.plugin.ca.fingerprint256));
  const [first, second, ...rest] = plugin.requests;
  assert.equal(first.path, '/obsidian-local-rest-api.crt');
  assert.equal(first.headers.authorization, undefined, 'the probe sends no key');
  assert.equal(second.path, '/', 'the service is checked before pinning');
  assert.equal(second.headers.authorization, undefined, 'without the key');
  assert.ok(rest.length > 0);
  assert.ok(rest.every((r) => r.headers.authorization === `Bearer ${plugin.key}`));
  const kept = await state(dir);
  assert.equal(kept.ca.fp, certs.plugin.ca.fingerprint256);
  assert.doesNotMatch(JSON.stringify(kept), new RegExp(plugin.key));
});

test('append: one line at the end of the chosen note, counted', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: 'Hello' } });
  const { gladys } = await setup(t, { config: configFor(plugin, { max_appends_per_day: 3 }) });
  const result = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, {
    text: 'Courrier  arrivé\n!',
  });
  assert.equal(result.success, true, result.error);
  assert.deepEqual(result.data.outputs, { status: 'appended', remaining_today: 2 });
  assert.equal(plugin.notes.get(NOTE), 'Hello\n- Courrier  arrivé !\n');
  await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'deux' });
  assert.equal(plugin.notes.get(NOTE), 'Hello\n- Courrier  arrivé !\n- deux\n');
});

test("widget: today's note, its open tasks, the add form", async (t) => {
  const plugin = await fakePlugin(t, {
    key: newKey(),
    notes: {
      [NOTE]: '',
      'Daily/2026-01-01.md': '---\ntags: [x]\n---\n# Jour\n- [ ] Pain\n- [x] Lait\nTexte libre\n',
    },
  });
  const { gladys } = await setup(t, { config: configFor(plugin) });
  const answer = await gladys.fake.widgetGet(WIDGETS.DAILY, { settings: {}, language: 'fr' });
  const content = answer.data.content;
  assert.deepEqual(validateWidgetContent(content), []);
  assert.equal(content.components[0].text, '2026-01-01');
  const out = await gladys.fake.sceneAction(SCENE_ACTIONS.DAILY, {});
  assert.equal(out.success, true, out.error);
  assert.equal(out.data.outputs.open_tasks, 1);
  assert.equal(out.data.outputs.next_task, 'Pain');
});

test('not configured, then an invalid field: the status names it, nothing sent', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey() });
  const { gladys, app } = await setup(t, { config: {} });
  assert.match(status(gladys).message.en, /Fill in the address/);
  await app.start(configFor(plugin, { note_path: 'a.md/heading/b.md' }));
  assert.equal(status(gladys).connected, false);
  assert.match(status(gladys).message.fr, /Note des ajouts/);
  assert.equal(plugin.requests.length, 0);
  const widget = (await gladys.fake.widgetGet(WIDGETS.DAILY, { settings: {} })).data.content;
  assert.deepEqual(validateWidgetContent(widget), []);
  assert.equal((await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' })).success, false);
  assert.equal(plugin.requests.length, 0);
});

test('a refused key: kept refused (memory, then /data), never sent again on its own', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const wrong = newKey();
  const { gladys, app, dir } = await setup(t, { config: configFor(plugin, { api_key: wrong }) });
  assert.match(status(gladys).message.en, /refused the API key/);
  const sent = plugin.withKey().length;
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(failed.success, false);
  assert.match(failed.error, /refused the API key/);
  await gladys.fake.widgetGet(WIDGETS.DAILY, { settings: {} });
  assert.equal(plugin.withKey().length, sent, 'nothing sent with the refused key');
  // Kept in /data at once (no wait for the grouped save).
  const kept = await state(dir);
  assert.match(kept.refused.a, /^[0-9a-f]{2}$/);
  assert.match(kept.refused.b, /^[0-9a-f]{2}$/);
  assert.doesNotMatch(JSON.stringify(kept), new RegExp(wrong));
  // A restart with the same key: refused from /data, nothing sent.
  app.stop();
  await app.store.stop(500);
  const again = await setup(t, { config: configFor(plugin, { api_key: wrong }), dataDir: dir });
  assert.match(status(again.gladys).message.en, /refused the API key/);
  assert.equal(plugin.withKey().length, sent);
  // The right key is tried at once and lifts the refusal.
  await again.app.configUpdated(configFor(plugin));
  assert.equal(status(again.gladys).connected, true);
  await again.app.store.saveNow(500);
  assert.equal((await state(dir)).refused, undefined, 'the marks are erased on success');
});

test('a new key whose two 8-bit marks coincide with the refused one is still tried', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const wrong = newKey();
  const { gladys, app } = await setup(t, { config: configFor(plugin, { api_key: wrong }) });
  const marks = app.keyMarks(wrong);
  // A bounded search for another key with the same two marks (1 in 65 536).
  let twin;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const candidate = `${wrong.slice(0, 48)}${i.toString(16).padStart(16, '0')}`;
    const m = app.keyMarks(candidate);
    if (candidate !== wrong && m.a === marks.a && m.b === marks.b) twin = candidate;
  }
  assert.ok(twin, 'a colliding key exists within the bound');
  plugin.key = twin;
  const before = plugin.withKey().length;
  await app.configUpdated(configFor(plugin, { api_key: twin }));
  assert.ok(plugin.withKey().length > before, 'the new key was sent');
  assert.equal(status(gladys).connected, true);
});

test('the test button tries a refused key again and lifts the refusal on success', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const real = plugin.key;
  plugin.key = 'something-else-entirely';
  const { gladys, app } = await setup(t, { config: configFor(plugin, { api_key: real }) });
  assert.equal(app.isRefused(), true);
  plugin.key = real; // fixed in Obsidian (the user set the old key back)
  const answer = await gladys.fake.action('test_connection');
  assert.match(JSON.stringify(answer), /API key accepted/);
  assert.equal(app.isRefused(), false);
  assert.equal(status(gladys).connected, true);
});

test('a 401 on a note read is not a refusal when GET / accepts the key', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  plugin.override['GET /vault/Inbox/Gladys.md'] = () =>
    reply(401, '<html>nope</html>', { 'content-type': 'text/html' });
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(failed.success, false);
  assert.equal(app.isRefused(), false);
  assert.equal(plugin.count('POST'), 0);
});

test('the note must exist: never created, nothing posted', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: {} });
  const { gladys } = await setup(t, { config: configFor(plugin) });
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(failed.success, false);
  assert.match(failed.error, /does not exist/);
  assert.equal(plugin.count('POST'), 0);
  assert.equal(plugin.notes.has(NOTE), false);
});

test('empty, too long or no note chosen: refused before any request', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  const before = plugin.requests.length;
  for (const text of ['', '  \n ', 'x'.repeat(2001)]) {
    assert.equal((await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text })).success, false);
  }
  const long = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x'.repeat(2001) });
  assert.match(long.error, /Text too long \(2000 characters at most\)/);
  await app.configUpdated(configFor(plugin, { note_path: '' }));
  const after = plugin.requests.length;
  const none = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.match(none.error, /No note is chosen/);
  assert.equal(plugin.requests.length, after);
  assert.equal(plugin.count('POST'), 0);
  assert.ok(after >= before);
});

test('the cap over a sliding 24 h: counted before sending, kept across a restart', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const config = configFor(plugin, { max_appends_per_day: 2 });
  const { gladys, app, clock, dir } = await setup(t, { config });
  for (const text of ['un', 'deux']) {
    assert.equal((await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text })).success, true);
  }
  const third = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'trois' });
  assert.equal(third.success, false);
  assert.match(third.error, /Cap reached: 2 appends per 24 h/);
  assert.equal(plugin.count('POST'), 2);
  app.stop();
  await app.store.stop(500);
  const again = await setup(t, { config, dataDir: dir, clockStart: clock.now() + 60_000 });
  const still = await again.gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'trois' });
  assert.equal(still.success, false, 'the count survives the restart');
  await again.clock.advance(24 * 3600_000 + 1000);
  const later = await again.gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'trois' });
  assert.equal(later.success, true, later.error);
  assert.equal(plugin.count('POST'), 3);
});

test('save() failing: two appends per 24 h at most (backup budget)', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  let failWrites = false;
  const storeFs = {
    writeFile: async (...args) => {
      if (failWrites) throw Object.assign(new Error('disk'), { code: 'EIO' });
      const { writeFile } = await import('node:fs/promises');
      return writeFile(...args);
    },
  };
  const { gladys } = await setup(t, { config: configFor(plugin), storeFs });
  failWrites = true;
  for (const text of ['un', 'deux']) {
    const ok = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text });
    assert.equal(ok.success, true, ok.error);
  }
  const third = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'trois' });
  assert.equal(third.success, false);
  assert.match(third.error, /cannot keep the count/);
  assert.equal(plugin.count('POST'), 2);
});

test('sent without an answer: "unconfirmed", counted, never sent again', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin), timeoutMs: 1500 });
  plugin.override.POST = 'silent';
  const result = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(result.success, true, result.error);
  assert.equal(result.data.outputs.status, 'unconfirmed');
  assert.equal(result.data.outputs.remaining_today, 49);
  assert.equal(plugin.count('POST'), 1);
  assert.equal(app.remaining(), 49);
});

test('a 500 may have written (unconfirmed), a 400 did not (refused); both counted', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  plugin.override.POST = () => reply(500, '<h1>oops</h1>', { 'content-type': 'text/html' });
  const maybe = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(maybe.data.outputs.status, 'unconfirmed');
  plugin.override.POST = () => reply(400, JSON.stringify({ message: 'bad', errorCode: 40010 }));
  const refused = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(refused.success, false);
  assert.match(refused.error, /refused the append/);
  assert.equal(app.remaining(), 48);
});

test('unreachable before sending: "nothing written", not counted', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  plugin.override['GET /vault/Inbox/Gladys.md'] = 'drop';
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(failed.success, false);
  assert.equal(app.remaining(), 50);
  assert.equal(status(gladys).connected, false);
});

test('a 429 pauses every call (Retry-After, bounded), kept across a restart', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app, dir, clock } = await setup(t, { config: configFor(plugin) });
  plugin.override['GET /vault/Inbox/Gladys.md'] = () =>
    reply(429, JSON.stringify({ message: 'slow', errorCode: 42901 }), { 'retry-after': '600' });
  await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.match(status(gladys).message.en, /paused for 10 min/);
  // Kept in /data at once: a crash right after keeps the pause.
  assert.ok((await state(dir)).pause.until > clock.now() + 590_000);
  delete plugin.override['GET /vault/Inbox/Gladys.md'];
  const count = plugin.requests.length;
  assert.equal((await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' })).success, false);
  assert.equal(plugin.requests.length, count, 'nothing sent while paused');
  app.stop();
  await app.store.stop(500);
  const again = await setup(t, {
    config: configFor(plugin),
    dataDir: dir,
    clockStart: clock.now() + 1000,
  });
  assert.match(status(again.gladys).message.en, /paused/);
  assert.equal(plugin.requests.length, count);
  await again.clock.advance(601_000);
  assert.equal(
    (await again.gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'y' })).success,
    true,
  );
});

test('another certificate: nothing with the key reaches it, the new CA fingerprint is shown', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { app, dir } = await setup(t, { config: configFor(plugin) });
  await app.store.saveNow(500);
  app.stop();
  await app.store.stop(500);
  const other = await fakePlugin(t, {
    key: plugin.key,
    cert: certs.otherPlugin,
    notes: { [NOTE]: '' },
  });
  const again = await setup(t, { config: configFor(other), dataDir: dir });
  assert.equal(status(again.gladys).connected, false);
  assert.match(status(again.gladys).message.en, /certificate of the plugin changed/);
  assert.match(status(again.gladys).message.en, new RegExp(certs.otherPlugin.ca.fingerprint256));
  assert.equal(other.withKey().length, 0, 'the key never reached it');
  assert.equal(
    (await again.gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' })).success,
    false,
  );
  assert.equal(other.withKey().length, 0);
  // The user types the new fingerprint: pinned, then used.
  await again.app.configUpdated(
    configFor(other, { cert_fingerprint: certs.otherPlugin.ca.fingerprint256.toLowerCase() }),
  );
  assert.equal(status(again.gladys).connected, true);
});

test("a typed fingerprint that is not the plugin's: nothing sent with the key", async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys } = await setup(t, {
    config: configFor(plugin, { cert_fingerprint: certs.otherPlugin.ca.fingerprint256 }),
  });
  assert.match(status(gladys).message.en, /not the one of the fingerprint typed/);
  assert.equal(plugin.withKey().length, 0);
});

test('a leaf not signed by the CA the server serves: never trusted', async (t) => {
  const mixed = { server: certs.otherPlugin.server, ca: certs.plugin.ca };
  const plugin = await fakePlugin(t, { key: newKey(), cert: mixed });
  const { gladys } = await setup(t, { config: configFor(plugin) });
  assert.match(status(gladys).message.en, /not signed by the authority/);
  assert.equal(plugin.withKey().length, 0);
});

test('an older install (one self-signed certificate) is pinned as its own authority', async (t) => {
  const legacy = { server: certs.device, ca: certs.device };
  const plugin = await fakePlugin(t, { key: newKey(), cert: legacy, notes: { [NOTE]: '' } });
  const { gladys } = await setup(t, { config: configFor(plugin) });
  assert.equal(status(gladys).connected, true, JSON.stringify(status(gladys)));
});

test('a damaged /data: no CA learnt blindly, backup budget for 24 h', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const dir = await tempDir(t);
  await writeFile(join(dir, 'state.json'), '{"salt": "ab", "appe');
  const { gladys, app } = await setup(t, { config: configFor(plugin), dataDir: dir });
  assert.match(status(gladys).message.en, /\/data was damaged/);
  assert.match(status(gladys).message.en, new RegExp(certs.plugin.ca.fingerprint256));
  assert.equal(plugin.withKey().length, 0);
  await app.configUpdated(configFor(plugin, { cert_fingerprint: certs.plugin.ca.fingerprint256 }));
  assert.equal(status(gladys).connected, true);
  for (const text of ['un', 'deux']) {
    assert.equal((await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text })).success, true);
  }
  const third = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'trois' });
  assert.match(third.error, /cannot keep the count/);
});

test('/data unreadable: nothing sent, read again every 10 s, then started', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  let failReads = 1;
  const storeFs = {
    readFile: async (...args) => {
      if (failReads > 0) {
        failReads -= 1;
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      }
      const { readFile: read } = await import('node:fs/promises');
      return read(...args);
    },
  };
  const { gladys, clock } = await setup(t, { config: configFor(plugin), storeFs });
  assert.match(status(gladys).message.en, /Waiting for \/data/);
  assert.equal(plugin.requests.length, 0);
  await clock.advance(10_000);
  await until(() => status(gladys).connected === true);
});

test('the daily note: redirect followed in the vault only; missing, disabled, no extension', async (t) => {
  const plugin = await fakePlugin(t, {
    key: newKey(),
    notes: { [NOTE]: '', 'Daily/2026-01-01.md': 'x' },
  });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  const read = async () => {
    app.daily = undefined;
    return gladys.fake.sceneAction(SCENE_ACTIONS.DAILY, {});
  };
  assert.equal((await read()).data.outputs.exists, true);
  plugin.daily = 'Daily/2026-01-02.md';
  assert.deepEqual((await read()).data.outputs, {
    exists: false,
    path: null,
    content: null,
    open_tasks: null,
    next_task: null,
  });
  plugin.override['GET /periodic/daily/'] = () =>
    reply(400, JSON.stringify({ message: 'x', errorCode: 40060 }));
  assert.match((await read()).error, /not enabled/);
  plugin.override['GET /periodic/daily/'] = () =>
    reply(307, '', { location: '/vault/../secret.md' });
  assert.equal((await read()).success, false);
  plugin.override['GET /periodic/daily/'] = () =>
    reply(307, '', { location: 'https://evil.example:27124/vault/a.md' });
  assert.equal((await read()).success, false);
  // An encoded slash hides a `..` from the URL parser: refused by the segment check.
  plugin.override['GET /periodic/daily/'] = () =>
    reply(307, '', { location: '/vault/x%2F..%2Fsecret.md' });
  assert.equal((await read()).success, false);
  // A backslash (a separator in a Windows vault), a NUL, a query: refused.
  for (const location of [
    '/vault/..%5Csecret.md',
    '/vault/a%00secret.md',
    '/vault/secret.md?x=1',
  ]) {
    plugin.override['GET /periodic/daily/'] = () => reply(307, '', { location });
    assert.equal((await read()).success, false, location);
  }
  assert.equal(plugin.requests.filter((r) => r.url.includes('secret')).length, 0);
  assert.equal(plugin.requests.filter((r) => r.url.includes('secret')).length, 0);
  delete plugin.override['GET /periodic/daily/'];
  plugin.extension = false;
  assert.match((await read()).error, /Periodic Notes/);
  // Nothing was ever created by reading.
  assert.equal(plugin.count('POST'), 0);
  assert.equal(plugin.notes.has('Daily/2026-01-02.md'), false);
});

test('the widget form appends; a core without forms gets a clear answer', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  const toast = await app.widgetAction('append', {}, { values: { text: 'du widget' } });
  assert.match(toast.en, /Added to/);
  assert.equal(plugin.notes.get(NOTE), '- du widget\n');
  assert.match((await app.widgetAction('append', {}, {})).en, /Gladys 5\.2/);
  plugin.daily = null;
  const content = (await gladys.fake.widgetGet(WIDGETS.DAILY, { settings: {} })).data.content;
  assert.deepEqual(validateWidgetContent(content), []);
});

test('getConfig() failing in `connected`: retried, spaced, then started', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, handlers, clock } = await setup(t, { config: configFor(plugin) });
  let failures = 2;
  const original = gladys.getConfig.bind(gladys);
  t.mock.method(gladys, 'getConfig', async () => {
    if (failures > 0) {
      failures -= 1;
      throw new Error('boom');
    }
    return original();
  });
  // A reconnection: the SDK fires `connected` again.
  gladys.emit('connected');
  await handlers.pending;
  assert.match(status(gladys).message.en, /Could not read the configuration/);
  await clock.advance(9_000);
  assert.equal(gladys.getConfig.mock.callCount(), 1, 'spaced');
  await clock.advance(1_100);
  await handlers.pending;
  assert.equal(gladys.getConfig.mock.callCount(), 2);
  await clock.advance(19_000);
  assert.equal(gladys.getConfig.mock.callCount(), 2, 'the second wait is longer');
  await clock.advance(1_100);
  await handlers.pending;
  assert.equal(gladys.getConfig.mock.callCount(), 3);
  assert.equal(status(gladys).connected, true);
  await clock.advance(600_000);
  assert.equal(gladys.getConfig.mock.callCount(), 3, 'no more reads once started');
});

test('the status check runs every 5 min, never with a refused key', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { app, clock } = await setup(t, { config: configFor(plugin) });
  const before = plugin.count('GET', '/');
  await clock.advance(5 * 60_000);
  await until(() => plugin.count('GET', '/') === before + 1);
  app.markRefused(plugin.key);
  const checks = t.mock.method(app, 'check');
  await clock.advance(15 * 60_000);
  assert.equal(checks.mock.callCount(), 0, 'no automatic try with a refused key');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(plugin.count('GET', '/'), before + 1);
});

test('the key never appears in the logs, the status or /data', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const wrong = newKey();
  const { gladys, logger, dir, app } = await setup(t, {
    config: configFor(plugin, { api_key: wrong }),
  });
  await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  await app.configUpdated(configFor(plugin));
  await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  await app.store.saveNow(500);
  const all = `${logger.lines.join('\n')}${JSON.stringify(status(gladys))}${await readFile(join(dir, 'state.json'), 'utf8')}`;
  for (const key of [wrong, plugin.key]) assert.equal(all.includes(key), false);
});

test('the CA cannot be kept in /data: the key is not sent', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const storeFs = {
    writeFile: async () => {
      throw Object.assign(new Error('read-only'), { code: 'EROFS' });
    },
  };
  const { gladys } = await setup(t, { config: configFor(plugin), storeFs });
  assert.match(status(gladys).message.en, /could not be kept in \/data/);
  assert.equal(plugin.withKey().length, 0);
  assert.equal((await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' })).success, false);
  assert.equal(plugin.withKey().length, 0);
});

test('pinning: calls made while the CA is saved wait for it, no key before it is on disk', async (t) => {
  const plugin = await fakePlugin(t, {
    key: newKey(),
    notes: { [NOTE]: '', 'Daily/2026-01-01.md': 'x' },
  });
  const gate = gatedFs();
  const { app, dir } = await setup(t, { storeFs: gate.fs, start: false });
  gate.slow = true;
  const starting = app.start(configFor(plugin));
  await until(() => gate.entered === 1);
  // A widget, a scene and a check during the save of the first pin.
  const calls = [app.getDailyNote(), app.appendToNote({ text: 'x' }), app.check()].map(settled);
  await sleep(200);
  assert.equal(plugin.withKey().length, 0, 'no request with the key before the save');
  await assert.rejects(state(dir), 'nothing on disk yet');
  gate.slow = false;
  gate.release();
  await starting;
  const results = await Promise.all(calls);
  assert.ok(
    results.every((r) => r.ok),
    JSON.stringify(results.map((r) => r.error?.message)),
  );
  assert.equal((await state(dir)).ca.fp, certs.plugin.ca.fingerprint256);
  assert.ok(plugin.withKey().length > 0);
  assert.equal(plugin.count('GET', '/obsidian-local-rest-api.crt'), 1, 'one probe for all');
});

test('pinning: the save of the CA fails, nothing with the key, even for the calls that waited', async (t) => {
  const plugin = await fakePlugin(t, {
    key: newKey(),
    notes: { [NOTE]: '', 'Daily/2026-01-01.md': 'x' },
  });
  const gate = gatedFs();
  const { app, gladys } = await setup(t, { storeFs: gate.fs, start: false });
  gate.slow = true;
  gate.fail = true;
  const starting = app.start(configFor(plugin));
  await until(() => gate.entered === 1);
  const calls = [app.getDailyNote(), app.appendToNote({ text: 'x' }), app.check()].map(settled);
  await sleep(100);
  gate.slow = false;
  gate.release();
  await starting;
  const results = await Promise.all(calls);
  assert.ok(results.every((r) => !r.ok));
  assert.match(status(gladys).message.en, /could not be kept in \/data/);
  // A later call learns again, and the save still fails: still no key.
  await settled(app.getDailyNote());
  assert.equal(plugin.withKey().length, 0);
  assert.equal(app.ca, undefined);
  assert.equal(plugin.count('POST'), 0);
});

test('first use: an address that does not answer as the plugin (GET / without the key) is never pinned', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  plugin.override['GET /'] = () =>
    reply(200, JSON.stringify({ status: 'OK', service: 'Something else', authenticated: false }), {
      'content-type': 'application/json',
    });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  assert.match(status(gladys).message.en, /not the Local REST API plugin/);
  assert.equal(app.ca, undefined);
  assert.equal(plugin.withKey().length, 0);
});

test('the POST fails before any byte left: "nothing written", not counted', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  const real = app.client.request;
  app.client.request = (options) =>
    options.method === 'POST'
      ? Promise.reject(new NetError('unreachable', 'ECONNREFUSED', { sent: false }))
      : real(options);
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(failed.success, false);
  assert.match(failed.error, /unreachable/);
  assert.equal(app.remaining(), 50);
  assert.equal(plugin.count('POST'), 0);
});

for (const how of ['stop', 'configUpdated']) {
  test(`${how} between the reservation and the POST: nothing posted, the count given back`, async (t) => {
    const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
    const gate = gatedFs();
    const { app } = await setup(t, { config: configFor(plugin), storeFs: gate.fs });
    gate.slow = true;
    const pending = settled(app.appendToNote({ text: 'x' }));
    await until(() => gate.entered === 1);
    if (how === 'stop') app.stop();
    else await app.configUpdated(configFor(plugin, { max_appends_per_day: 10 }));
    gate.slow = false;
    gate.release();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.error.message, /stopped/);
    assert.equal(plugin.count('POST'), 0);
    assert.equal(app.remaining(), app.config.dailyCap);
  });
}

test('two appends at once: one after the other, the line breaks exact', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: 'Hello' } });
  const { app } = await setup(t, { config: configFor(plugin) });
  const results = await Promise.all([
    app.appendToNote({ text: 'un' }),
    app.appendToNote({ text: 'deux' }),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['appended', 'appended'],
  );
  const onNote = plugin.requests.filter((r) => r.path === '/vault/Inbox/Gladys.md');
  assert.deepEqual(
    onNote.map((r) => r.method),
    ['GET', 'POST', 'GET', 'POST'],
  );
  assert.equal(plugin.notes.get(NOTE), 'Hello\n- un\n- deux\n');
});

test('/data unreadable with the fingerprint typed: 2 appends at most, still counted once /data is read', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  let failReads = true;
  const storeFs = {
    readFile: async (...args) => {
      if (failReads) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fsp.readFile(...args);
    },
  };
  const config = configFor(plugin, { cert_fingerprint: certs.plugin.ca.fingerprint256 });
  const { gladys, app, clock, dir } = await setup(t, { config, storeFs });
  assert.equal(status(gladys).connected, true, JSON.stringify(status(gladys)));
  for (const text of ['un', 'deux']) {
    const ok = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text });
    assert.equal(ok.success, true, ok.error);
  }
  const third = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'trois' });
  assert.match(third.error, /cannot keep the count/);
  assert.equal(plugin.count('POST'), 2);
  failReads = false;
  await clock.advance(10_000);
  await until(() => app.store.loaded);
  assert.equal(app.remaining(), 48, 'the two appends stay counted');
  await clock.advance(1_100);
  await until(async () => (await settled(state(dir))).value?.appends?.length === 2);
  assert.equal((await state(dir)).ca.fp, certs.plugin.ca.fingerprint256);
});

test('an expired certificate is called expired, nothing with the key', async (t) => {
  const plugin = await fakePlugin(t, {
    key: newKey(),
    cert: certs.expiredPlugin,
    notes: { [NOTE]: '' },
  });
  const { gladys } = await setup(t, { config: configFor(plugin) });
  assert.match(status(gladys).message.en, /expired or not valid yet/);
  assert.equal(plugin.withKey().length, 0);
});

test('a note above 1 MB: "too large", nothing posted', async (t) => {
  const plugin = await fakePlugin(t, {
    key: newKey(),
    notes: { [NOTE]: 'x'.repeat(1024 * 1024 + 10) },
  });
  const { gladys, app } = await setup(t, { config: configFor(plugin) });
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.match(failed.error, /too large to be read/);
  assert.equal(plugin.count('POST'), 0);
  assert.equal(app.remaining(), 50);
});

test('an append that already took too long is not posted (the scene timeout holds)', async (t) => {
  const plugin = await fakePlugin(t, { key: newKey(), notes: { [NOTE]: '' } });
  const { gladys, app, clock } = await setup(t, { config: configFor(plugin) });
  const reserve = app.reserve.bind(app);
  app.reserve = async () => {
    const entry = await reserve();
    await clock.advance(app.postBudget() + 1_000);
    return entry;
  };
  const failed = await gladys.fake.sceneAction(SCENE_ACTIONS.APPEND, { text: 'x' });
  assert.equal(failed.success, false);
  assert.match(failed.error, /timeout/);
  assert.equal(plugin.count('POST'), 0);
  assert.equal(app.remaining(), 50);
});

test('a blocked certificate is not probed again at each refresh; the test button tries again', async (t) => {
  const mixed = { server: certs.otherPlugin.server, ca: certs.plugin.ca };
  const plugin = await fakePlugin(t, { key: newKey(), cert: mixed });
  const { gladys } = await setup(t, { config: configFor(plugin) });
  assert.match(status(gladys).message.en, /not signed by the authority/);
  const before = plugin.requests.length;
  await gladys.fake.widgetGet(WIDGETS.DAILY, { settings: {} });
  await gladys.fake.sceneAction(SCENE_ACTIONS.DAILY, {});
  assert.equal(plugin.requests.length, before, 'no new connection');
  const answer = await gladys.fake.action('test_connection');
  assert.match(JSON.stringify(answer), /not signed by the authority/);
  assert.ok(plugin.requests.length > before, 'the button probes again');
  assert.equal(plugin.withKey().length, 0);
});
