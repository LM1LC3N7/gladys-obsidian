// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized and
// checked. Nothing here reaches the network: the checks decide what may.
// -----------------------------------------------------------------------------

import net from 'node:net';
import { APPEND_FORMATS, DAILY_CAP, MAX_PATH_CHARS, PLUGIN } from './constants.js';

/** Defaults: they MUST match the `default` values of the manifest. */
export const DEFAULTS = {
  port: PLUGIN.DEFAULT_PORT,
  append_format: 'bullet',
  max_appends_per_day: DAILY_CAP.default,
};

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Characters Obsidian refuses in a file name, or that break a link to it. */
const FORBIDDEN_IN_NAME = /[\\:*?"<>|#^[\]]/;

/** `AA:BB:...` upper case, from any spelling (colons, spaces or none); null if not 64 hex digits. */
export function normalizeFingerprint(value) {
  const hex = String(value ?? '')
    .replace(/^sha-?256\s*(fingerprint)?\s*[:=]?\s*/i, '')
    .replace(/[\s:]/g, '')
    .toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return null;
  return hex.match(/../g).join(':');
}

/** The address of the PC running Obsidian: an IP or a host name, never broadcast or multicast. */
export function checkHost(raw) {
  let text = String(raw ?? '').trim();
  let port;
  if (!text || CONTROL.test(text)) return { error: 'host' };
  if (/^[a-z]+:\/\//i.test(text)) {
    // A pasted URL ("https://192.168.1.20:27124/"): its host and port.
    try {
      const url = new URL(text);
      if (url.protocol !== 'https:' || url.username || url.password) return { error: 'host' };
      text = url.hostname.replace(/^\[(.*)\]$/, '$1');
      port = url.port ? Number(url.port) : undefined;
    } catch {
      return { error: 'host' };
    }
  } else {
    text = text.replace(/^\[(.*)\]$/, '$1');
  }
  const family = net.isIP(text);
  if (family === 4) {
    const [a, , , d] = text.split('.').map(Number);
    if (a === 0 || (a >= 224 && a <= 255) || (a === 255 && d === 255)) return { error: 'host' };
  } else if (family === 6) {
    const lower = text.toLowerCase();
    if (lower === '::' || lower.startsWith('ff')) return { error: 'host' };
  } else if (
    text.length > 253 ||
    !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(
      text,
    )
  ) {
    return { error: 'host' };
  }
  return { host: text, port };
}

/**
 * The note the appends go to: a vault-relative path of a `.md` file. Every
 * segment checked (no `.`/`..`, no empty one, no character Obsidian refuses),
 * and only the last one may end in `.md`: the plugin reads `a.md/heading/x`
 * as the section "x" of `a.md`, so a path like that would write elsewhere
 * than the note named.
 */
export function checkNotePath(raw) {
  const text = String(raw ?? '')
    .trim()
    .replace(/^\/+/, '');
  if (!text) return { path: '' };
  if (text.length > MAX_PATH_CHARS || CONTROL.test(text)) return { error: 'note_path' };
  const segments = text.split('/');
  if (!/\.md$/i.test(text)) return { error: 'note_path' };
  for (const [i, segment] of segments.entries()) {
    if (
      !segment ||
      segment !== segment.trim() ||
      segment === '.' ||
      segment === '..' ||
      FORBIDDEN_IN_NAME.test(segment) ||
      (i < segments.length - 1 && /\.md$/i.test(segment)) ||
      (i === segments.length - 1 && segment.length <= 3)
    ) {
      return { error: 'note_path' };
    }
  }
  return { path: segments.join('/') };
}

/** The vault URL path of a checked note path: each segment encoded on its own. */
export const vaultPath = (path) =>
  `${PLUGIN.VAULT_PREFIX}${path.split('/').map(encodeURIComponent).join('/')}`;

function checkKey(raw) {
  const key = typeof raw === 'string' ? raw.trim().replace(/^Bearer\s+/i, '') : '';
  if (!key) return { key: '' };
  // Printable ASCII only: it travels in an HTTP header.
  if (key.length < 16 || key.length > 512 || !/^[\x21-\x7e]+$/.test(key))
    return { error: 'api_key' };
  return { key };
}

const integer = (value, [min, max], fallback) => {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/**
 * { host, port, apiKey, fingerprint, notePath, format, dailyCap, missing[], invalid[] }.
 * `missing`/`invalid` name the fields (manifest keys) that stop the integration.
 */
export function normalizeConfig(raw = {}) {
  const value = raw ?? {};
  const missing = [];
  const invalid = [];
  const host = checkHost(value.host);
  if (!String(value.host ?? '').trim()) missing.push('host');
  else if (host.error) invalid.push('host');
  const key = checkKey(value.api_key);
  if (!key.key && !key.error) missing.push('api_key');
  else if (key.error) invalid.push('api_key');
  const note = checkNotePath(value.note_path);
  if (note.error) invalid.push('note_path');
  let fingerprint = null;
  if (String(value.cert_fingerprint ?? '').trim()) {
    fingerprint = normalizeFingerprint(value.cert_fingerprint);
    if (!fingerprint) invalid.push('cert_fingerprint');
  }
  const format = APPEND_FORMATS.includes(value.append_format)
    ? value.append_format
    : DEFAULTS.append_format;
  return {
    host: host.host ?? '',
    port: integer(value.port, [1, 65535], host.port ?? DEFAULTS.port),
    /** Sent to the plugin only, in the Authorization header, on a verified connection. */
    apiKey: key.key ?? '',
    fingerprint,
    notePath: note.path ?? '',
    format,
    dailyCap: integer(
      value.max_appends_per_day,
      [DAILY_CAP.min, DAILY_CAP.max],
      DEFAULTS.max_appends_per_day,
    ),
    missing,
    invalid,
  };
}

/** What restarts the integration when it changes: every key, sorted. */
export function configFingerprint(raw = {}) {
  const value = raw ?? {};
  return JSON.stringify(value, Object.keys(value).sort());
}
