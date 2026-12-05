// -----------------------------------------------------------------------------
// The only network access of the integration: HTTPS to the Local REST API
// plugin, on node:tls + node:http. A deadline for the whole exchange, a size
// cap on every answer (cut before the end), no redirect followed here.
//
// Trust: the plugin serves a certificate signed by its own authority (CA),
// generated on the user's PC. The integration pins that CA:
//   - `probe()` (no API key sent): one TLS connection that accepts any
//     certificate, reads the CA the plugin serves at
//     /obsidian-local-rest-api.crt and checks that the certificate presented
//     on that same connection was signed by it (or is it: older installs use
//     one self-signed certificate);
//   - `request()`: the CA kept in /data is the ONLY authority trusted for the
//     connection (never the system ones, never `rejectUnauthorized: false`
//     with a key); the handshake is checked BEFORE a byte of the request is
//     written, so the API key never reaches another certificate. The host
//     name is not checked against the certificate (the user types an IP the
//     plugin's certificate may not list): the pinned CA is the identity.
// The yearly renewal of the server certificate keeps the CA: no new pin.
// -----------------------------------------------------------------------------

import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { MAX_SMALL_BYTES, PLUGIN, USER_AGENT } from './constants.js';

export class NetError extends Error {
  /**
   * `code`: unreachable | timeout | tls_changed | tls_expired | tls_invalid | too_large | bad_answer.
   * `sent`: false when nothing of the request can have left (the connection
   * was never verified); true when it may have reached the plugin.
   */
  constructor(code, message, { sent = false, seen } = {}) {
    super(message);
    this.name = 'NetError';
    this.code = code;
    this.sent = sent;
    /** tls_changed: the fingerprint of the certificate presented (never secret). */
    this.seen = seen;
  }
}

function transportError(err, sent) {
  const code = String(err?.code ?? '');
  if (code.startsWith('HPE_') || code === 'EPROTO' || code.startsWith('ERR_SSL_')) {
    return new NetError('bad_answer', `Not the expected protocol (${code})`, { sent });
  }
  return new NetError('unreachable', code || 'Connection failed', { sent });
}

const servernameOf = (host) => (net.isIP(host) ? undefined : host);

/**
 * One TLS connection. With `ca`, resolves only a socket whose chain that CA
 * verifies; without, any certificate (the probe). Never writes anything.
 */
function connect({ host, port, ca, deadline }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername: servernameOf(host),
      // The chain is checked below against `ca` alone, before any write.
      rejectUnauthorized: false,
      ...(ca ? { ca: [ca] } : {}),
      checkServerIdentity: () => undefined,
    });
    const fail = (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new NetError('timeout', 'No TLS connection in time')),
      Math.max(1, deadline - performance.now()),
    );
    socket.once('error', (err) => fail(transportError(err, false)));
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      // A late error is read by the HTTP exchange; never an unhandled one.
      socket.removeAllListeners('error');
      socket.on('error', () => {});
      const cert = socket.getPeerCertificate();
      if (!cert?.raw) {
        fail(new NetError('tls_invalid', 'No certificate'));
        return;
      }
      if (ca && !socket.authorized) {
        // Signed by the pinned CA but out of its dates: said so, not "changed".
        const reason = String(socket.authorizationError?.code ?? socket.authorizationError ?? '');
        if (reason === 'CERT_HAS_EXPIRED' || reason === 'CERT_NOT_YET_VALID') {
          fail(new NetError('tls_expired', `Certificate out of its validity dates (${reason})`));
          return;
        }
        fail(
          new NetError('tls_changed', `Certificate not signed by the pinned authority`, {
            seen: String(cert.fingerprint256 ?? '').toUpperCase(),
          }),
        );
        return;
      }
      resolve(socket);
    });
  });
}

/**
 * One HTTP exchange on a socket already verified. Resolves
 * { status, headers, body (Buffer) } for any status.
 */
function exchange(socket, { host, port, method, path, headers, body, maxBytes, deadline }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req?.destroy();
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    // From here the request may reach the plugin: a failure is "maybe sent".
    const timer = setTimeout(
      () => finish(new NetError('timeout', 'No answer in time', { sent: true })),
      Math.max(1, deadline - performance.now()),
    );
    try {
      req = http.request(
        {
          method,
          host,
          port,
          path,
          // No agent: the verified socket, used once.
          createConnection: () => socket,
          headers: {
            'User-Agent': USER_AGENT,
            Host: net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`,
            Connection: 'close',
            ...headers,
            ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }),
          },
        },
        (res) => {
          const declared = Number(res.headers['content-length']);
          if (Number.isFinite(declared) && declared > maxBytes) {
            finish(new NetError('too_large', `Answer above ${maxBytes} bytes`, { sent: true }));
            return;
          }
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
              finish(new NetError('too_large', `Answer above ${maxBytes} bytes`, { sent: true }));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () =>
            finish(null, {
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
          res.on('error', (err) => finish(transportError(err, true)));
        },
      );
    } catch (err) {
      // A header node refuses (an invisible character): nothing left.
      finish(transportError(err, false));
      return;
    }
    req.on('error', (err) => finish(transportError(err, true)));
    req.end(body);
  });
}

/**
 * A request to the plugin, trusting the pinned CA only. `headers` may carry
 * the API key: they are written only after the chain was verified.
 */
export async function request({
  host,
  port,
  ca,
  method = 'GET',
  path,
  headers = {},
  body,
  maxBytes = MAX_SMALL_BYTES,
  timeoutMs,
}) {
  if (!ca) throw new NetError('tls_invalid', 'No pinned certificate authority');
  const deadline = performance.now() + timeoutMs;
  const socket = await connect({ host, port, ca, deadline });
  return exchange(socket, { host, port, method, path, headers, body, maxBytes, deadline });
}

/** The first certificate of a PEM text, or null. */
function firstCertificate(text) {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(text);
  if (!match) return null;
  try {
    return { pem: `${match[0]}\n`, x509: new X509Certificate(match[0]) };
  } catch {
    return null;
  }
}

/**
 * Reads the CA the plugin serves, on a connection that accepts any
 * certificate, and checks the certificate of that connection against it.
 * Sends no API key. Resolves { caPem, caFp, leafFp, signed }.
 */
export async function probe({ host, port, timeoutMs }) {
  const deadline = performance.now() + timeoutMs;
  const socket = await connect({ host, port, deadline });
  const leaf = new X509Certificate(socket.getPeerCertificate().raw);
  const answer = await exchange(socket, {
    host,
    port,
    method: 'GET',
    path: PLUGIN.CERT_PATH,
    headers: { Accept: 'application/x-pem-file, */*' },
    maxBytes: MAX_SMALL_BYTES,
    deadline,
  });
  if (answer.status !== 200) {
    throw new NetError('bad_answer', `HTTP ${answer.status} on ${PLUGIN.CERT_PATH}`, {
      sent: true,
    });
  }
  const ca = firstCertificate(answer.body.toString('utf8'));
  if (!ca) throw new NetError('bad_answer', 'No certificate in the answer', { sent: true });
  const leafFp = leaf.fingerprint256.toUpperCase();
  const caFp = ca.x509.fingerprint256.toUpperCase();
  const signed = leafFp === caFp || (leaf.checkIssued(ca.x509) && leaf.verify(ca.x509.publicKey));
  return { caPem: ca.pem, caFp, leafFp, signed };
}
