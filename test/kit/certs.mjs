// -----------------------------------------------------------------------------
// X.509 certificates in plain Node (no openssl): the minimal DER of RFC 5280
// (v3, basicConstraints only on an authority), signed with RSA-SHA256: a
// self-signed device certificate, or a CA and the leaf it signed. Generated
// at first use and cached (`certs.*`): no private key in the repository.
// -----------------------------------------------------------------------------

import { X509Certificate, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const length = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, ...parts) => {
  const content = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(content.length), content]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const oid = (text) => {
  const [a, b, ...rest] = text.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f));
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
};
const name = (cn) => seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));
const time = (text) => tlv(0x17, Buffer.from(text));

const pem = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n')}\n-----END CERTIFICATE-----\n`;

/**
 * One certificate: self-signed, or signed by `issuer` ({ cn, privateKey }).
 * `ca: true` adds a critical basicConstraints CA:TRUE (a certificate
 * authority, as the Obsidian plugin generates since its CA/leaf split).
 */
function build({ cn, issuer, ca = false, notAfter = '491231235959Z' }) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const algorithm = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
  const serial = randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x01; // positive, never a leading 0x00 (DER minimal integer)
  const extensions = ca
    ? [
        tlv(
          0xa3,
          seq(
            seq(
              oid('2.5.29.19'),
              tlv(0x01, Buffer.from([0xff])),
              tlv(0x04, seq(tlv(0x01, Buffer.from([0xff])))),
            ),
          ),
        ),
      ]
    : [];
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([0x02]))),
    tlv(0x02, serial),
    algorithm,
    name(issuer?.cn ?? cn),
    seq(time('250101000000Z'), time(notAfter)),
    name(cn),
    publicKey.export({ type: 'spki', format: 'der' }),
    ...extensions,
  );
  const signature = sign('sha256', tbs, issuer?.privateKey ?? privateKey);
  const der = seq(tbs, algorithm, tlv(0x03, Buffer.from([0x00]), signature));
  const cert = pem(der);
  return {
    cn,
    privateKey,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert,
    fingerprint256: new X509Certificate(cert).fingerprint256,
  };
}

/** { key, cert, fingerprint256 } in PEM, for a TLS server on loopback. */
export function selfSigned(cn = 'device') {
  const { key, cert, fingerprint256 } = build({ cn });
  return { key, cert, fingerprint256 };
}

/**
 * A certificate authority and a server certificate it signed. `server` is
 * what a TLS server presents ({ key, cert: leaf + CA chain });
 * `ca.cert` is what the plugin serves at /obsidian-local-rest-api.crt.
 */
export function caChain(cn = 'Obsidian Local REST API', { leafNotAfter } = {}) {
  const ca = build({ cn: `${cn} CA`, ca: true });
  const leaf = build({ cn, issuer: ca, notAfter: leafNotAfter });
  return {
    ca: { cert: ca.cert, fingerprint256: ca.fingerprint256 },
    leaf: { cert: leaf.cert, fingerprint256: leaf.fingerprint256 },
    server: { key: leaf.key, cert: `${leaf.cert}${ca.cert}` },
    leafOnly: { key: leaf.key, cert: leaf.cert },
  };
}

// Generated on first use (no private key committed in this repository).
const cache = {};
/** A device certificate, and another one for an impostor. */
export const certs = {
  get device() {
    return (cache.device ??= selfSigned('device'));
  },
  get impostor() {
    return (cache.impostor ??= selfSigned('impostor'));
  },
  /** The plugin's material: a CA and the leaf it signed. */
  get plugin() {
    return (cache.plugin ??= caChain());
  },
  /** A CA whose leaf expired (2025-06-01). */
  get expiredPlugin() {
    return (cache.expiredPlugin ??= caChain('Expired', { leafNotAfter: '250601000000Z' }));
  },
  /** Another installation (the certificate regenerated, or another PC). */
  get otherPlugin() {
    return (cache.otherPlugin ??= caChain('Other'));
  },
};
