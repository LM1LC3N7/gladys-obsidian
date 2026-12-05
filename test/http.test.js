// The HTTPS layer on real TLS servers of 127.0.0.1: the CA pin decides
// before a byte of the request leaves; deadlines and size caps hold.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe, request } from '../src/http.js';
import { blackhole, certs, httpsServer, reply } from './kit/index.mjs';

const plugin = certs.plugin;

async function server(t, options = {}) {
  const srv = await httpsServer({
    cert: plugin.server,
    routes: {
      'GET /obsidian-local-rest-api.crt': () => reply(200, plugin.ca.cert),
      'GET /': { ok: true },
      ...options.routes,
    },
    ...options,
  });
  t.after(() => srv.close());
  return srv;
}

test('probe: reads the CA, checks the leaf of the same connection, sends no key', async (t) => {
  const srv = await server(t);
  const found = await probe({ host: '127.0.0.1', port: srv.port, timeoutMs: 3000 });
  assert.equal(found.caFp, plugin.ca.fingerprint256);
  assert.equal(found.leafFp, plugin.leaf.fingerprint256);
  assert.equal(found.signed, true);
  assert.equal(srv.requests[0].headers.authorization, undefined);
});

test('request: the pinned CA verifies the chain; the key is sent', async (t) => {
  const srv = await server(t);
  const answer = await request({
    host: '127.0.0.1',
    port: srv.port,
    ca: plugin.ca.cert,
    path: '/',
    headers: { Authorization: 'Bearer test' },
    timeoutMs: 3000,
  });
  assert.equal(answer.status, 200);
  assert.equal(srv.requests[0].headers.authorization, 'Bearer test');
});

test('request: a server certificate of another authority gets not one byte', async (t) => {
  const srv = await httpsServer({ cert: certs.otherPlugin.server, routes: { 'GET /': { ok: 1 } } });
  t.after(() => srv.close());
  await assert.rejects(
    request({
      host: '127.0.0.1',
      port: srv.port,
      ca: plugin.ca.cert,
      path: '/',
      headers: { Authorization: 'Bearer test' },
      timeoutMs: 3000,
    }),
    (err) => err.code === 'tls_changed' && err.sent === false && /^[0-9A-F:]{95}$/.test(err.seen),
  );
  assert.equal(srv.requests.length, 0);
});

test('request: an impostor answering before any request is never read, the key never sent', async (t) => {
  const imp = await httpsServer({ impostor: true });
  t.after(() => imp.close());
  await assert.rejects(
    request({
      host: '127.0.0.1',
      port: imp.port,
      ca: plugin.ca.cert,
      path: '/',
      headers: { Authorization: 'Bearer test' },
      timeoutMs: 3000,
    }),
    { code: 'tls_changed' },
  );
  assert.equal(imp.received, 0);
});

test('request: the leaf alone (no chain sent) still verifies against the pinned CA', async (t) => {
  const srv = await server(t, { cert: plugin.leafOnly });
  const answer = await request({
    host: '127.0.0.1',
    port: srv.port,
    ca: plugin.ca.cert,
    path: '/',
    timeoutMs: 3000,
  });
  assert.equal(answer.status, 200);
});

test('request: no pin, no connection', async () => {
  await assert.rejects(request({ host: '127.0.0.1', port: 1, path: '/', timeoutMs: 100 }), {
    code: 'tls_invalid',
    sent: false,
  });
});

test('a silent TCP port: timeout, nothing sent', async (t) => {
  const hole = await blackhole();
  t.after(() => hole.close());
  await assert.rejects(
    request({ host: '127.0.0.1', port: hole.port, ca: plugin.ca.cert, path: '/', timeoutMs: 300 }),
    { code: 'timeout', sent: false },
  );
});

test('a server that never answers after the request: timeout, maybe sent', async (t) => {
  const srv = await server(t, { routes: { 'POST /vault/a.md': 'silent' } });
  await assert.rejects(
    request({
      host: '127.0.0.1',
      port: srv.port,
      ca: plugin.ca.cert,
      method: 'POST',
      path: '/vault/a.md',
      body: 'x',
      timeoutMs: 1500,
    }),
    { code: 'timeout', sent: true },
  );
});

test('an answer above the cap is cut before its end', async (t) => {
  const srv = await server(t, { bigBody: 64 * 1024 });
  await assert.rejects(
    request({
      host: '127.0.0.1',
      port: srv.port,
      ca: plugin.ca.cert,
      path: '/',
      maxBytes: 1024,
      timeoutMs: 3000,
    }),
    { code: 'too_large' },
  );
});

test('a header with an invisible character never crashes and sends nothing', async (t) => {
  const srv = await server(t);
  await assert.rejects(
    request({
      host: '127.0.0.1',
      port: srv.port,
      ca: plugin.ca.cert,
      path: '/',
      headers: { Authorization: 'Bearer a\nb' },
      timeoutMs: 3000,
    }),
    { sent: false },
  );
  assert.equal(srv.requests.length, 0);
});
