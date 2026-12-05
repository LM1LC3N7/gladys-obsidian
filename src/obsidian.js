// -----------------------------------------------------------------------------
// The calls to the Local REST API plugin: status, a note, the daily note, an
// append. Every Obsidian route and answer shape lives here. The connection
// and the trust are src/http.js; the decisions (refusal, pause, cap) are the
// app's: this file reports what the plugin answered, and never retries.
// -----------------------------------------------------------------------------

import { request as httpsRequest } from './http.js';
import { vaultPath } from './config.js';
import {
  ERROR_CODES,
  MAX_NOTE_BYTES,
  MAX_SMALL_BYTES,
  PLUGIN,
  REQUEST_TIMEOUT_MS,
} from './constants.js';

export class ObsidianError extends Error {
  /**
   * `code`: unauthorized (401) | throttled (429) | not_found | forbidden |
   * server (5xx) | http (other) | bad_answer. `sent`: the request reached the
   * plugin (always true for an HTTP answer).
   */
  constructor(code, status, { errorCode, retryAfterMs, detail } = {}) {
    super(`HTTP ${status}${errorCode ? ` (${errorCode})` : ''}${detail ? `: ${detail}` : ''}`);
    this.name = 'ObsidianError';
    this.code = code;
    this.status = status;
    this.errorCode = errorCode;
    this.retryAfterMs = retryAfterMs;
    this.sent = true;
  }
}

/** Retry-After in ms: seconds, or an HTTP date read against the Date header of the answer. */
export function retryAfterMs(headers = {}) {
  const value = String(headers['retry-after'] ?? '').trim();
  if (/^\d{1,9}$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  const date = Date.parse(String(headers.date ?? ''));
  if (value && Number.isFinite(at) && Number.isFinite(date)) return Math.max(0, at - date);
  return undefined;
}

/** The JSON of an answer whatever its Content-Type (an error page may be HTML), or undefined. */
function jsonOf(body) {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

function errorOf(answer) {
  const json = jsonOf(answer.body);
  const errorCode = Number.isInteger(json?.errorCode) ? json.errorCode : undefined;
  // The plugin's own message (a fixed text), cut; never the request.
  const detail = typeof json?.message === 'string' ? json.message.slice(0, 120) : undefined;
  const { status } = answer;
  const code =
    status === 401
      ? 'unauthorized'
      : status === 429
        ? 'throttled'
        : status === 404
          ? 'not_found'
          : status === 403
            ? 'forbidden'
            : status >= 500
              ? 'server'
              : 'http';
  return new ObsidianError(code, status, {
    errorCode,
    detail,
    retryAfterMs: status === 429 ? retryAfterMs(answer.headers) : undefined,
  });
}

/** A note as the plugin's JSON view gives it: path and content, both strings. */
function noteOf(json) {
  if (!json || typeof json.content !== 'string' || typeof json.path !== 'string') {
    throw new ObsidianError('bad_answer', 200, { detail: 'not a note' });
  }
  return { path: json.path, content: json.content };
}

export class ObsidianClient {
  /** `getCa()` gives the pinned CA (PEM) at each call: a new pin applies at once. */
  constructor({
    host,
    port,
    apiKey,
    getCa,
    request = httpsRequest,
    timeoutMs = REQUEST_TIMEOUT_MS,
  }) {
    this.host = host;
    this.port = port;
    this.apiKey = apiKey;
    this.getCa = getCa;
    this.request = request;
    this.timeoutMs = timeoutMs;
  }

  call(
    method,
    path,
    { accept = 'application/json', body, contentType, maxBytes = MAX_SMALL_BYTES } = {},
  ) {
    const headers = { Accept: accept, Authorization: `Bearer ${this.apiKey}` };
    if (contentType) headers['Content-Type'] = contentType;
    return this.request({
      host: this.host,
      port: this.port,
      ca: this.getCa(),
      method,
      path,
      headers,
      body,
      maxBytes,
      timeoutMs: this.timeoutMs,
    });
  }

  /**
   * GET / with the key: { authenticated, version }. The only answer that
   * tells a refused key for sure (`authenticated: false`).
   */
  async status() {
    const answer = await this.call('GET', PLUGIN.STATUS_PATH);
    if (answer.status !== 200) throw errorOf(answer);
    const json = jsonOf(answer.body);
    if (!json || json.service !== PLUGIN.SERVICE || typeof json.authenticated !== 'boolean') {
      throw new ObsidianError('bad_answer', 200, { detail: 'not the Local REST API plugin' });
    }
    return {
      authenticated: json.authenticated,
      version: typeof json.versions?.self === 'string' ? json.versions.self.slice(0, 20) : null,
    };
  }

  /**
   * GET / WITHOUT the key, on a connection that `ca` verifies: resolves when
   * the answer is the Local REST API plugin's (its `service`), throws a
   * `bad_answer` otherwise. Asked before a CA is pinned.
   */
  async identify(ca) {
    const answer = await this.request({
      host: this.host,
      port: this.port,
      ca,
      method: 'GET',
      path: PLUGIN.STATUS_PATH,
      headers: { Accept: 'application/json' },
      maxBytes: MAX_SMALL_BYTES,
      timeoutMs: this.timeoutMs,
    });
    const json = answer.status === 200 ? jsonOf(answer.body) : undefined;
    if (json?.service !== PLUGIN.SERVICE) {
      throw new ObsidianError('bad_answer', answer.status, {
        detail: 'not the Local REST API plugin',
      });
    }
  }

  /** A note by its checked vault path: { path, content }, or null when it does not exist. */
  async readNote(path) {
    return this.readVault(vaultPath(path));
  }

  async readVault(urlPath) {
    const answer = await this.call('GET', urlPath, {
      accept: PLUGIN.NOTE_JSON,
      maxBytes: MAX_NOTE_BYTES,
    });
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw errorOf(answer);
    return noteOf(jsonOf(answer.body));
  }

  /**
   * Today's daily note through the Periodic Notes extension, never created:
   *   { state: 'ok', note } | { state: 'missing' } | { state: 'disabled' } | { state: 'no_extension' }
   * The extension answers a 307 to /vault/<path>: followed once, only to a
   * note of this vault on this same server.
   */
  async readDaily() {
    const answer = await this.call('GET', PLUGIN.DAILY_PATH, { accept: PLUGIN.NOTE_JSON });
    if (answer.status === 307 || answer.status === 302 || answer.status === 303) {
      const target = this.sameServerVaultPath(answer.headers.location);
      if (!target) throw new ObsidianError('bad_answer', answer.status, { detail: 'redirect' });
      const note = await this.readVault(target);
      return note ? { state: 'ok', note } : { state: 'missing' };
    }
    if (answer.status === 200) return { state: 'ok', note: noteOf(jsonOf(answer.body)) };
    const error = errorOf(answer);
    if (error.errorCode === ERROR_CODES.PERIODIC_NOTE_DOES_NOT_EXIST) return { state: 'missing' };
    if (
      error.errorCode === ERROR_CODES.PERIOD_NOT_ENABLED ||
      error.errorCode === ERROR_CODES.PERIOD_DOES_NOT_EXIST
    ) {
      return { state: 'disabled' };
    }
    // No such route: the extension is not installed (a 401 or a 429 stays an error).
    if (error.status === 404) return { state: 'no_extension' };
    throw error;
  }

  /** The path of a Location header when it names a `.md` note under /vault/ of this server, else null. */
  sameServerVaultPath(location) {
    if (typeof location !== 'string' || !location) return null;
    let url;
    const origin = `https://${this.host.includes(':') ? `[${this.host}]` : this.host}:${this.port}`;
    try {
      url = new URL(location, origin);
    } catch {
      return null;
    }
    if (url.origin !== new URL(origin).origin || url.search || url.hash) return null;
    const path = url.pathname;
    if (!path.startsWith(PLUGIN.VAULT_PREFIX) || !/\.md$/i.test(path)) return null;
    let segments;
    try {
      segments = path.slice(PLUGIN.VAULT_PREFIX.length).split('/').map(decodeURIComponent);
    } catch {
      return null;
    }
    if (segments.some((s) => !s || s === '.' || s === '..' || s.includes('/'))) return null;
    // A Windows vault reads `\` as a separator; a NUL ends a name.
    if (segments.some((s) => s.includes('\\') || s.includes('\0'))) return null;
    return path;
  }

  /** Appends to the end of a checked note path (the plugin answers 204). */
  async append(path, text) {
    const answer = await this.call('POST', vaultPath(path), {
      body: text,
      contentType: 'text/markdown; charset=utf-8',
    });
    if (answer.status !== 204 && answer.status !== 200) throw errorOf(answer);
  }
}
