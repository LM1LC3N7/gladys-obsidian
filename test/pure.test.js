// The pure parts: configuration checks, the markdown of a note, the widget,
// /data sanitizing, Retry-After.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import {
  checkHost,
  checkNotePath,
  normalizeConfig,
  normalizeFingerprint,
  vaultPath,
} from '../src/config.js';
import { appendText, stripFrontmatter, summarize } from '../src/note.js';
import { retryAfterMs } from '../src/obsidian.js';
import { sanitizeState, restore } from '../src/store.js';
import { dailyWidget, messageWidget } from '../src/widget.js';
import { T } from '../src/i18n.js';

test('the note path: a .md file of the vault, nothing that could write elsewhere', () => {
  assert.deepEqual(checkNotePath('Inbox/Gladys.md'), { path: 'Inbox/Gladys.md' });
  assert.deepEqual(checkNotePath('/Journal.md'), { path: 'Journal.md' });
  assert.deepEqual(checkNotePath(''), { path: '' });
  for (const bad of [
    '../secret.md',
    'a/../b.md',
    'a/./b.md',
    'a//b.md',
    'notes.txt',
    'a.md/heading/b.md',
    'a.md/block/x.md',
    'a\\b.md',
    'a:b.md',
    'a#b.md',
    'a|b.md',
    'a\nb.md',
    '.md',
    'a /b.md',
    `${'x'.repeat(254)}.md`,
  ]) {
    assert.ok(checkNotePath(bad).error, bad);
  }
  assert.equal(vaultPath('Journal/Été 2026.md'), '/vault/Journal/%C3%89t%C3%A9%202026.md');
});

test('the host: IP or name, never broadcast, multicast or 0.0.0.0; a pasted URL is read', () => {
  assert.deepEqual(checkHost('192.168.1.20'), { host: '192.168.1.20', port: undefined });
  assert.deepEqual(checkHost('obsidian-pc.local'), { host: 'obsidian-pc.local', port: undefined });
  assert.deepEqual(checkHost('https://192.168.1.20:27125/'), { host: '192.168.1.20', port: 27125 });
  assert.deepEqual(checkHost('[fe80::1]'), { host: 'fe80::1', port: undefined });
  for (const bad of [
    '0.0.0.0',
    '255.255.255.255',
    '224.0.0.1',
    'ff02::1',
    '::',
    'http://192.168.1.2',
    'a b',
    'x\r\ny',
    '',
  ]) {
    assert.ok(checkHost(bad).error, bad);
  }
});

test('normalizeConfig: defaults, bounds, the key cleaned, the fingerprint in one spelling', () => {
  const key = 'ab'.repeat(32);
  const config = normalizeConfig({
    host: '10.0.0.5',
    api_key: ` Bearer ${key} `,
    port: '99999',
    max_appends_per_day: 0,
    cert_fingerprint: 'aa'.repeat(32),
  });
  assert.equal(config.apiKey, key);
  assert.equal(config.port, 65535);
  assert.equal(config.dailyCap, 1);
  assert.equal(config.format, 'bullet');
  assert.equal(config.fingerprint, Array(32).fill('AA').join(':'));
  assert.deepEqual(config.missing, []);
  assert.deepEqual(config.invalid, []);
  assert.deepEqual(normalizeConfig({}).missing, ['host', 'api_key']);
  assert.deepEqual(normalizeConfig({ host: 'x', api_key: 'short' }).invalid, ['api_key']);
  assert.deepEqual(
    normalizeConfig({ host: 'x', api_key: `${key}\u0007` }).invalid,
    ['api_key'],
    'a control byte never reaches a header',
  );
  assert.deepEqual(normalizeConfig({ host: 'x', api_key: key, cert_fingerprint: 'zz' }).invalid, [
    'cert_fingerprint',
  ]);
  assert.equal(normalizeFingerprint('SHA256 Fingerprint=' + 'b1:'.repeat(31) + 'b1').length, 95);
});

test('appendText: one line, the line break only when needed, controls dropped', () => {
  assert.equal(appendText('Courrier', 'bullet', 'Hello'), '\n- Courrier\n');
  assert.equal(appendText('Courrier', 'bullet', 'Hello\n'), '- Courrier\n');
  assert.equal(appendText('Courrier', 'task', ''), '- [ ] Courrier\n');
  assert.equal(appendText('a\r\nb', 'bullet', ''), '- a b\n');
  assert.equal(appendText('a\r\nb', 'line', ''), 'a\nb\n');
  assert.equal(appendText('a\u0000\u001bb ', 'line', ''), 'ab\n');
  assert.equal(appendText(' \n ', 'bullet', ''), null);
  assert.equal(appendText('x'.repeat(2001), 'line', ''), null);
});

test('summarize: front matter out, open and done tasks, the prose', () => {
  const note =
    '---\ntitle: x\n---\n# Jour\n- [ ] Pain\n  * [ ] Sous-tâche\n- [x] Lait\n- [X] Œufs\nTexte\n';
  assert.equal(stripFrontmatter(note).startsWith('# Jour'), true);
  const s = summarize(note);
  assert.deepEqual(s.open, ['Pain', 'Sous-tâche']);
  assert.equal(s.done, 2);
  assert.equal(s.text, '# Jour\nTexte');
  assert.deepEqual(summarize('').open, []);
  assert.equal(stripFrontmatter('---\nnot closed'), '---\nnot closed');
});

test('the widget contents fit the vocabulary and its budget', () => {
  const many = Array.from({ length: 14 }, (_, i) => `- [ ] Tâche ${i}`).join('\n');
  for (const content of [
    dailyWidget({ note: { path: 'Daily/2026-01-01.md', content: many }, canAdd: true }),
    dailyWidget({ note: { path: 'Daily/2026-01-01.md', content: '' }, canAdd: false }),
    dailyWidget({ note: { path: 'D.md', content: `# T\n${'x'.repeat(800)}` }, canAdd: true }),
    messageWidget(T.widget.missing, { canAdd: true }),
    messageWidget(T.notConfigured),
  ]) {
    assert.deepEqual(validateWidgetContent(content), []);
  }
  const list = dailyWidget({ note: { path: 'D.md', content: many }, canAdd: false });
  const status = list.components.find((c) => c.type === 'status');
  assert.equal(status.items.length, 10);
  assert.equal(status.items[9].label.en, '+ 5 more');
});

test('/data sanitizing keeps only well-formed fields; future dates are dropped', () => {
  const state = sanitizeState({
    salt: 'x',
    appends: [1, 'a', null, 2],
    ca: { pem: 'nope', fp: 'AA' },
    refused: { a: 'zz', b: '01' },
    pause: { until: 'later' },
  });
  assert.equal(state.salt, undefined);
  assert.deepEqual(state.appends, [1, 2]);
  assert.equal(state.ca, undefined);
  assert.equal(state.refused, undefined);
  assert.equal(state.pause, undefined);
  const wall = 1_000_000_000_000;
  const back = restore(
    { appends: [wall - 1000, wall + 5000, wall - 25 * 3600_000], pause: { until: wall + 99e9 } },
    wall,
  );
  // A date in the future (the wall clock went back) stays counted, as of now.
  assert.deepEqual(back.appends, [wall - 1000, wall]);
  assert.equal(back.pauseLeft, 6 * 3600_000, 'a pause is bounded to 6 h');
});

test('Retry-After: seconds, or a date read against the Date header only', () => {
  assert.equal(retryAfterMs({ 'retry-after': '120' }), 120_000);
  assert.equal(
    retryAfterMs({
      'retry-after': 'Thu, 01 Jan 2026 00:10:00 GMT',
      date: 'Thu, 01 Jan 2026 00:00:00 GMT',
    }),
    600_000,
  );
  assert.equal(retryAfterMs({ 'retry-after': 'Thu, 01 Jan 2026 00:10:00 GMT' }), undefined);
  assert.equal(retryAfterMs({}), undefined);
});
