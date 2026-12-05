// Shared pieces of the tests: a fake Local REST API plugin over real HTTPS on
// 127.0.0.1 (the kit's server, with a CA and the leaf it signed, shaped after
// the plugin's OpenAPI document), a logger keeping its lines, an app wired to
// the SDK fake Gladys on a test clock and a private /data removed after the test.
// No fixture is a captured answer: every body is built here from the spec.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ObsidianApp } from '../src/app.js';
import { register } from '../src/handlers.js';
import { certs, httpsServer, reply, testClock } from './kit/index.mjs';

/** A key shaped like the plugin's (64 hex digits), built at run time, never committed. */
export const newKey = () => randomBytes(32).toString('hex');

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(`${level} ${args.map((a) => a?.message ?? String(a)).join(' ')}`);
  return { lines, debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

export async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gladys-obsidian-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const json = (body, status = 200, headers = {}) =>
  reply(status, JSON.stringify(body), {
    'content-type': 'application/json',
    ...headers,
  });
const canned = (status, errorCode, message = 'error') => json({ message, errorCode }, status);

/**
 * The plugin: a vault of notes (path -> content), today's daily note path,
 * one API key. `plugin.override[route]` replaces an answer for a test.
 */
export async function fakePlugin(
  t,
  { key, cert = certs.plugin, notes = {}, daily = 'Daily/2026-01-01.md' } = {},
) {
  const plugin = {
    key,
    notes: new Map(Object.entries(notes)),
    daily,
    extension: true,
    override: {},
    ca: cert.ca ?? cert,
  };
  const authed = (request) => request.headers.authorization === `Bearer ${plugin.key}`;
  const vaultPathOf = (path) =>
    path.slice('/vault/'.length).split('/').map(decodeURIComponent).join('/');
  const route = (request) => {
    const name = `${request.method} ${request.path}`;
    const override = plugin.override[name] ?? plugin.override[request.method];
    if (override) return typeof override === 'function' ? override(request) : override;
    if (name === 'GET /obsidian-local-rest-api.crt') {
      return reply(200, plugin.ca.cert, { 'content-type': 'application/x-pem-file' });
    }
    if (name === 'GET /') {
      return json({
        status: 'OK',
        service: 'Obsidian Local REST API',
        authenticated: authed(request),
        versions: { obsidian: '1.15.1', self: '5.6.0' },
      });
    }
    if (!authed(request)) return canned(401, 40101, 'Authorization required.');
    if (name === 'GET /periodic/daily/') {
      if (!plugin.extension) return reply(404, 'Not Found');
      if (!plugin.daily) return canned(404, 40461);
      if (!plugin.notes.has(plugin.daily)) return canned(404, 40461);
      return reply(307, '', {
        location: `/vault/${plugin.daily.split('/').map(encodeURIComponent).join('/')}`,
      });
    }
    if (request.path.startsWith('/vault/')) {
      const path = vaultPathOf(request.path);
      if (request.method === 'GET') {
        if (!plugin.notes.has(path)) return canned(404, 40400, 'Not Found');
        return json({ path, content: plugin.notes.get(path), frontmatter: {}, tags: [] });
      }
      if (request.method === 'POST') {
        if (!String(request.headers['content-type']).startsWith('text/markdown')) {
          return canned(400, 40010);
        }
        // The plugin creates a missing note: the integration must never let it.
        plugin.notes.set(path, `${plugin.notes.get(path) ?? ''}${request.body}`);
        return reply(204, '');
      }
    }
    return reply(404, 'Not Found');
  };
  const server = await httpsServer({ cert: cert.server ?? cert, routes: {} });
  // Every path goes through `route` (the kit matches exact paths only).
  server.routes = new Proxy({}, { get: () => route });
  plugin.server = server;
  plugin.port = server.port;
  plugin.requests = server.requests;
  plugin.count = (method, path) =>
    server.requests.filter((r) => r.method === method && (!path || r.path === path)).length;
  plugin.withKey = () => server.requests.filter((r) => r.headers.authorization !== undefined);
  t.after(() => server.close());
  return plugin;
}

/** A configuration for `plugin` (host 127.0.0.1, its port and key). */
export const configFor = (plugin, extra = {}) => ({
  host: '127.0.0.1',
  port: plugin.port,
  api_key: plugin.key,
  note_path: 'Inbox/Gladys.md',
  ...extra,
});

/**
 * An app on the fake Gladys, a test clock and a private /data. `start`:
 * started with `config` (handlers wired as index.js does).
 */
export async function setup(
  t,
  {
    config = {},
    dataDir,
    storeFs,
    start = true,
    timeoutMs = 3_000,
    clockStart = Date.UTC(2026, 0, 1, 8),
  } = {},
) {
  const clock = testClock({ start: clockStart });
  const logger = memoryLogger();
  const gladys = createFakeGladys({ config });
  const dir = dataDir ?? (await tempDir(t));
  const app = new ObsidianApp({
    gladys,
    logger,
    dataDir: dir,
    monotonic: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
    storeFs,
    timeoutMs,
  });
  const handlers = register(gladys, app, { timers: clock.timers });
  t.after(async () => {
    handlers.stop();
    app.stop();
    await app.store.stop(100);
    clock.close?.();
  });
  if (start) {
    await gladys.connect();
    await handlers.pending;
  }
  return { app, gladys, clock, logger, dir, handlers };
}

/** Waits until `fn()` is true, polling every 10 ms for at most `ms` (rejects after). */
export async function until(fn, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('until: timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
