// -----------------------------------------------------------------------------
// Constants of the Obsidian integration: the plugin's routes and codes, the
// pacing, the bounds and the manifest keys (forever: stored in user scenes
// and dashboards).
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** Read from package.json: the release workflow bumps it, never this file. */
export const VERSION = pkg.version;
export const USER_AGENT = `gladys-obsidian/${VERSION} (+https://github.com/LM1LC3N7/gladys-obsidian)`;

/** The plugin "Local REST API" (coddingtonbear/obsidian-local-rest-api, MIT). */
export const PLUGIN = {
  DEFAULT_PORT: 27124,
  /** Unauthenticated: the CA that signed the server certificate, in PEM. */
  CERT_PATH: '/obsidian-local-rest-api.crt',
  /** Unauthenticated, but a key sent with it is checked (`authenticated`). */
  STATUS_PATH: '/',
  /** The extension "Local REST API - Periodic Notes" answers here (a 307 to /vault/...). */
  DAILY_PATH: '/periodic/daily/',
  VAULT_PREFIX: '/vault/',
  SERVICE: 'Obsidian Local REST API',
  /** The JSON view of a note: { content, path, frontmatter, tags, stat }. */
  NOTE_JSON: 'application/vnd.olrapi.note+json',
};

/** The `errorCode` values of the plugin and of its Periodic Notes extension. */
export const ERROR_CODES = {
  API_KEY_REQUIRED: 40101,
  TOO_MANY_AUTH_FAILURES: 42901,
  PERIOD_NOT_ENABLED: 40060,
  PERIOD_DOES_NOT_EXIST: 40460,
  PERIODIC_NOTE_DOES_NOT_EXIST: 40461,
  METHOD_FILES_ONLY: 40510,
};

/**
 * One exchange with the plugin (local network): connection, request, answer.
 * Short enough for an action (probe, identify, read, POST) to fit in
 * ACTION_TIMEOUT_S: see `postBudget()` in app.js.
 */
export const REQUEST_TIMEOUT_MS = 3_000;
/** The answers read at most: a note above this is refused, cut before the end. */
export const MAX_NOTE_BYTES = 1024 * 1024;
/** Status, errors and the certificate authority are small. */
export const MAX_SMALL_BYTES = 16 * 1024;

/** The daily note is read again after this (widget); a scene accepts a younger one. */
export const NOTE_TTL_MS = 60_000;
export const SCENE_NOTE_MAX_AGE_MS = 30_000;
/** While the plugin is not reachable or the key not checked, the status is rechecked this often. */
export const HEALTH_MS = 5 * 60_000;
/** A 429 of the plugin (too many wrong keys from this address) pauses every call, 60 s to 6 h. */
export const PAUSE = { min: 60_000, max: 6 * 3600_000 };

/** The cap of the appends, over a sliding 24 h, counted before the request leaves. */
export const DAY = 24 * 3600_000;
export const DAILY_CAP = { default: 50, min: 1, max: 500 };
/** Appends allowed over 24 h while /data cannot keep the count (unreadable, slow, save failed). */
export const BACKUP_BUDGET = 2;
/** The save of a reservation is awaited this long, then the backup budget applies. */
export const SAVE_WAIT_MS = 1_000;

/** One appended text at most (characters). */
export const MAX_APPEND_CHARS = 2_000;
/** The note path: vault-relative, `.md`, this long at most. */
export const MAX_PATH_CHARS = 256;
/** Longest `content` output of "read the daily note". */
export const MAX_CONTENT_OUTPUT = 2_000;
/** Open tasks listed by the widget. */
export const WIDGET_ROWS = 10;

/** Scene actions and the test button answer within this (manifest `timeout_seconds`). */
export const ACTION_TIMEOUT_S = 20;

/** /data/state.json. */
export const STORE = {
  file: 'state.json',
  retryMs: 10_000,
  saveDelayMs: 1_000,
  maxBytes: 1024 * 1024,
};

/** Manifest keys. */
export const ACTIONS = { TEST: 'test_connection' };
export const SCENE_ACTIONS = { APPEND: 'append_to_note', DAILY: 'get_daily_note' };
export const WIDGETS = { DAILY: 'daily_note' };
export const WIDGET_ACTIONS = { APPEND: 'append' };
export const APPEND_FORMATS = ['bullet', 'task', 'line'];
