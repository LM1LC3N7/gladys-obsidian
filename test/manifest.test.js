// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, and check the texts users read. Also the files every image
// and every page must carry (encoding, license, cover).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS } from '../src/config.js';
import {
  ACTION_TIMEOUT_S,
  ACTIONS,
  APPEND_FORMATS,
  DAILY_CAP,
  MAX_APPEND_CHARS,
  REQUEST_TIMEOUT_MS,
  SCENE_ACTIONS,
  USER_AGENT,
  WIDGETS,
} from '../src/constants.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const handlers = read('src/handlers.js');
const pkg = JSON.parse(read('package.json'));

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, entry] of node.entries()) yield* texts(entry, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
const allFields = [
  ...manifest.config_schema,
  ...manifest.actions.flatMap((a) => a.fields ?? []),
  ...manifest.scene_actions.flatMap((a) => a.fields ?? []),
];

test('the store basics: versions agree, semver, never pinned in the code', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'provider');
  assert.ok(manifest.name.length <= 30);
  assert.equal(manifest.gladys_version, '>=5.1.0');
  assert.equal(manifest.countries, undefined, 'world wide');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.name, 'gladys-obsidian');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  for (const version of [manifest.version, lock.version, lock.packages[''].version]) {
    assert.equal(version, pkg.version);
  }
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-obsidian:${pkg.version}`);
  assert.equal(
    manifest.cover_image,
    'https://raw.githubusercontent.com/LM1LC3N7/gladys-obsidian/main/cover.png',
  );
  assert.deepEqual(manifest.transports, ['local']);
  assert.deepEqual(manifest.categories, ['services']);
  assert.equal(manifest.keywords, undefined);
  assert.match(pkg.scripts.test, /^node --test --test-timeout=\d+ "test\/\*\.test\.js"$/);
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^0\.16\.\d+$/);
  assert.equal(
    USER_AGENT,
    `gladys-obsidian/${pkg.version} (+https://github.com/LM1LC3N7/gladys-obsidian)`,
  );
  for (const file of ['src/constants.js', 'src/http.js', 'src/app.js']) {
    assert.doesNotMatch(read(file), /\b\d+\.\d+\.\d+\b/, `${file}: no version written`);
  }
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
  }
});

test('every text is in English and French, trimmed; sections bounded; unofficial, never tested', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) {
      assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
      assert.equal(text[lang], text[lang].trim(), `${path}.${lang} has blanks around`);
    }
  }
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    for (const lang of ['en', 'fr']) assert.ok(section.description[lang].length <= 1000);
    assert.ok((section.links ?? []).every((l) => l.url.startsWith('https://')));
  }
  assert.match(fields.intro.description.en, /Never tested with a real Obsidian/);
  assert.match(fields.intro.description.fr, /Jamais testé avec un vrai Obsidian/);
  assert.match(fields.intro.description.en, /not affiliated with Obsidian/);
  assert.match(manifest.description.en, /^Unofficial/);
});

test('the configuration matches the code: defaults, bounds, no gladys_ key', () => {
  for (const [key, value] of Object.entries(DEFAULTS))
    assert.equal(fields[key].default, value, key);
  for (const field of manifest.config_schema.filter((f) => f.default !== undefined)) {
    assert.ok(field.key in DEFAULTS, `${field.key} has no default in the code`);
  }
  const cap = fields.max_appends_per_day;
  assert.deepEqual(
    [cap.default, cap.min, cap.max],
    [DAILY_CAP.default, DAILY_CAP.min, DAILY_CAP.max],
  );
  assert.deepEqual(
    fields.append_format.options.map((o) => o.value),
    APPEND_FORMATS,
  );
  for (const field of allFields) assert.doesNotMatch(field.key, /^gladys_/);
  assert.notEqual(fields.host.placeholder?.en, 'host', 'an example is not the field id');
});

test('the API key is a secret: no default, kept by Gladys, never said encrypted', () => {
  const secrets = allFields.filter((f) => f.type === 'secret');
  assert.deepEqual(
    secrets.map((f) => f.key),
    ['api_key'],
  );
  const [key] = secrets;
  assert.equal(key.default, undefined);
  assert.equal(key.placeholder, undefined);
  assert.match(
    key.description.en,
    /Kept by Gladys in its database, never shown again, sent only to the plugin/,
  );
  assert.match(
    key.description.fr,
    /Gardée par Gladys dans sa base, jamais réaffichée, envoyée seulement au plugin/,
  );
  for (const path of [
    'gladys-assistant-integration.json',
    'docs/en.md',
    'docs/fr.md',
    'README.md',
    'TODO.md',
    'CHANGELOG.md',
    'CLAUDE.md',
    'src/i18n.js',
  ]) {
    assert.doesNotMatch(read(path), /chiffré|chiffrement|crypté|encrypt|hachage|hashed/i, path);
  }
});

test('the actions, scene actions and widget are the ones the code handles', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.deepEqual(
    manifest.scene_actions.map((a) => a.key),
    Object.values(SCENE_ACTIONS),
  );
  assert.deepEqual(
    manifest.widgets.map((w) => w.key),
    Object.values(WIDGETS),
  );
  assert.match(handlers, /onAction\(ACTIONS\.TEST,/);
  assert.match(handlers, /onSceneAction\(SCENE_ACTIONS\.APPEND,/);
  assert.match(handlers, /onSceneAction\(SCENE_ACTIONS\.DAILY,/);
  assert.match(handlers, /onWidgetGet\(WIDGETS\.DAILY,/);
  for (const action of [...manifest.actions, ...manifest.scene_actions]) {
    assert.equal(action.timeout_seconds, ACTION_TIMEOUT_S);
  }
  // The longest append: probe, identify, read, POST and the probe after a
  // changed certificate, with two saves of /data, 3 s spare (postBudget()).
  assert.ok(5 * REQUEST_TIMEOUT_MS + 2 * 1_000 <= (ACTION_TIMEOUT_S - 3) * 1000);
  const append = manifest.scene_actions.find((a) => a.key === SCENE_ACTIONS.APPEND);
  assert.deepEqual(
    append.outputs.map((o) => o.key),
    ['status', 'remaining_today'],
  );
  assert.match(append.description.en, new RegExp(String(MAX_APPEND_CHARS)));
  const daily = manifest.scene_actions.find((a) => a.key === SCENE_ACTIONS.DAILY);
  assert.deepEqual(
    daily.outputs.map((o) => o.key),
    ['exists', 'path', 'content', 'open_tasks', 'next_task'],
  );
  assert.equal(manifest.scene_triggers, undefined);
});

test('select options follow the core rules (label, unique value, no other key)', () => {
  for (const field of allFields.filter((f) => f.options)) {
    const values = field.options.map((o) => `${o.value}`);
    assert.equal(new Set(values).size, values.length, field.key);
    for (const option of field.options) {
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
      assert.equal(typeof option.value, 'string');
      assert.ok(option.value.trim() === option.value && option.value);
      for (const lang of ['en', 'fr']) {
        assert.equal(typeof option.label[lang], 'string');
        assert.ok(option.label[lang] === option.label[lang].trim() && option.label[lang]);
      }
    }
    if (field.default !== undefined) assert.ok(values.includes(field.default));
  }
  // A provider publishes no device: no supported_options anywhere.
  assert.equal(JSON.stringify(manifest).includes('supported_options'), false);
});

// --- Files ---------------------------------------------------------------------------

const MOJIBAKE = /[ÂÃ][\u0080-¿€]|â€/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const FILES = [
  'gladys-assistant-integration.json',
  'docs/en.md',
  'docs/fr.md',
  'README.md',
  'CHANGELOG.md',
  'CLAUDE.md',
  'TODO.md',
  'THIRD_PARTY_NOTICES.md',
  'SECURITY.md',
  'src/i18n.js',
];

for (const file of FILES) {
  test(`${file}: UTF-8 without BOM, no control byte, no mojibake`, () => {
    const bytes = readFileSync(new URL(`../${file}`, import.meta.url));
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM');
    const text = bytes.toString('utf8');
    assert.ok(!text.includes('�'), 'invalid UTF-8');
    const lines = text.split('\n');
    assert.equal(lines.findIndex((l) => CONTROL.test(l)) + 1, 0, 'control byte on this line');
    assert.equal(lines.findIndex((l) => MOJIBAKE.test(l)) + 1, 0, 'mojibake on this line');
  });
}

test('the patterns catch what they should', () => {
  assert.match('FranÃ§ais', MOJIBAKE);
  assert.match('lâ€™app', MOJIBAKE);
  assert.doesNotMatch('Français « Découverte » 800×534 — l’app…', MOJIBAKE);
  assert.match('a\u0007b', CONTROL);
  assert.doesNotMatch('a\tb', CONTROL);
});

test('LICENSE names nobody; the image ships it with the notices', () => {
  const license = read('LICENSE');
  assert.match(license, /Apache License/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
  assert.doesNotMatch(license, /Copyright (?:\(c\) )?\d{4}/i);
  assert.match(read('Dockerfile'), /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
});

test('the Obsidian logo is the official one, credited everywhere it must be', () => {
  const png = readFileSync(new URL('../cover.png', import.meta.url));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 534);
  assert.match(read('assets/obsidian-logo.svg'), /logo-bottom-left/);
  for (const file of ['README.md', 'docs/en.md', 'THIRD_PARTY_NOTICES.md']) {
    assert.match(read(file), /Obsidian and its logo are trademarks of Dynalist Inc/, file);
  }
  assert.match(read('docs/fr.md'), /Obsidian et son logo sont des marques de Dynalist Inc/);
});
