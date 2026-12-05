// -----------------------------------------------------------------------------
// /data/state.json: what must survive a restart.
//   - `ca`: the pinned certificate authority of the plugin (public, PEM) and
//     its fingerprint;
//   - `appends`: the dates of the appends of the last 24 h (the cap);
//   - `pause`: the end of a pause asked by the plugin (429);
//   - `refused`: two 8-bit salted fingerprints of a refused API key (never
//     the key, never a fingerprint of an accepted one);
//   - `distrustUntil`, `pinLost`: after a damaged file (see below).
//
// An unreadable file (EACCES, EIO, EISDIR...) is not an empty one: read again
// every 10 s, one read at a time, never overwritten before a read succeeded.
// A damaged one (invalid JSON, above 1 MB) is started over, but the count of
// the last 24 h is unknown: the backup budget applies for 24 h
// (`distrustUntil`), and the CA is not learnt again without the fingerprint
// typed by the user (`pinLost`). Nothing on the path of an action waits for
// /data longer than SAVE_WAIT_MS.
// -----------------------------------------------------------------------------

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DAY, PAUSE, STORE } from './constants.js';

const defaultTimers = { setTimeout, clearTimeout };
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const FP = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

/** Keeps the well-formed fields of a parsed file; anything else is dropped. */
export function sanitizeState(raw) {
  const state = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const salt =
    typeof state.salt === 'string' && /^[0-9a-f]{32}$/.test(state.salt) ? state.salt : undefined;
  const appends = Array.isArray(state.appends) ? state.appends.filter(finite).slice(-1000) : [];
  const ca =
    state.ca &&
    typeof state.ca.pem === 'string' &&
    state.ca.pem.length < 16_384 &&
    state.ca.pem.includes('-----BEGIN CERTIFICATE-----') &&
    typeof state.ca.fp === 'string' &&
    FP.test(state.ca.fp)
      ? { pem: state.ca.pem, fp: state.ca.fp }
      : undefined;
  const pause = state.pause && finite(state.pause.until) ? { until: state.pause.until } : undefined;
  const refused =
    state.refused &&
    typeof state.refused.a === 'string' &&
    typeof state.refused.b === 'string' &&
    /^[0-9a-f]{2}$/.test(state.refused.a) &&
    /^[0-9a-f]{2}$/.test(state.refused.b)
      ? { a: state.refused.a, b: state.refused.b }
      : undefined;
  return {
    salt,
    ca,
    appends,
    pause,
    refused,
    distrustUntil: finite(state.distrustUntil) ? state.distrustUntil : undefined,
    pinLost: state.pinLost === true,
  };
}

export class Store {
  constructor({ dir = '/data', timers = defaultTimers, logger, fs, wallNow = Date.now } = {}) {
    this.file = join(dir, STORE.file);
    this.dir = dir;
    this.timers = timers;
    this.logger = logger;
    this.wallNow = wallNow;
    this.fs = { mkdir, readFile, rename, writeFile, ...fs };
    this.loaded = false;
    this.reading = false;
    this.readTimer = undefined;
    this.saveTimer = undefined;
    this.writing = undefined;
    this.dirty = false;
    this.stopped = false;
    this.warnedRead = false;
    this.warnedWrite = false;
    /** False after a failed write, true after a successful one. */
    this.lastWriteOk = true;
    /** Set by the owner: called once with the state read. */
    this.onLoad = () => {};
    /** Set by the owner: the state to write. */
    this.snapshot = () => ({});
  }

  /** Starts reading; resolves when the first read ended (loaded or not). */
  start() {
    this.stopped = false;
    return this.read();
  }

  /** One read at a time; on failure another one 10 s later, until it works. */
  async read() {
    if (this.reading || this.loaded || this.stopped) return;
    this.reading = true;
    let state;
    try {
      const bytes = await this.fs.readFile(this.file);
      if (bytes.length > STORE.maxBytes) {
        state = this.damaged('above 1 MB');
      } else {
        let parsed;
        try {
          parsed = JSON.parse(bytes.toString('utf8'));
        } catch {
          parsed = undefined;
        }
        state = parsed === undefined ? this.damaged('invalid JSON') : sanitizeState(parsed);
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        state = sanitizeState({});
      } else if (!this.warnedRead) {
        this.warnedRead = true;
        this.logger?.warn(
          `/data/${STORE.file} unreadable (${err?.code ?? 'error'}): kept as is, read again every ${STORE.retryMs / 1000} s`,
        );
      }
    } finally {
      this.reading = false;
    }
    if (this.stopped) return;
    if (!state) {
      this.timers.clearTimeout(this.readTimer);
      this.readTimer = this.timers.setTimeout(() => this.read(), STORE.retryMs);
      return;
    }
    if (!state.salt) {
      state.salt = randomBytes(16).toString('hex');
      this.dirty = true;
    }
    this.loaded = true;
    if (this.warnedRead) this.logger?.info(`/data/${STORE.file} read again`);
    this.onLoad(state);
    if (this.dirty) this.scheduleSave();
  }

  /** A damaged file: started over, with the backup budget for 24 h and no blind CA. */
  damaged(why) {
    this.logger?.warn(
      `/data/${STORE.file} damaged (${why}): started over; appends limited for 24 h, certificate to confirm`,
    );
    this.dirty = true;
    return { ...sanitizeState({}), distrustUntil: this.wallNow() + DAY, pinLost: true };
  }

  /** Groups the writes of the next second in one. */
  scheduleSave() {
    this.dirty = true;
    if (!this.loaded || this.saveTimer || this.stopped) return;
    this.saveTimer = this.timers.setTimeout(() => {
      this.saveTimer = undefined;
      this.flush().catch(() => {});
    }, STORE.saveDelayMs);
  }

  /**
   * Writes now and tells whether the state of this moment is on disk, waiting
   * `waitMs` at most (the write goes on behind). False before a read.
   */
  async saveNow(waitMs) {
    if (!this.loaded || this.stopped) return false;
    this.dirty = true;
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve(false), waitMs);
    });
    const done = this.flush().then(
      () => this.lastWriteOk && !this.dirty,
      () => false,
    );
    try {
      return await Promise.race([done, late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /** Writes now (one write at a time, atomic rename); never before a read. */
  async flush() {
    if (!this.loaded) return;
    while (this.writing) await this.writing;
    if (!this.dirty) return;
    this.dirty = false;
    const text = `${JSON.stringify(this.snapshot())}\n`;
    const tmp = `${this.file}.tmp`;
    this.writing = (async () => {
      try {
        await this.fs.mkdir(this.dir, { recursive: true });
        await this.fs.writeFile(tmp, text, { mode: 0o600 });
        await this.fs.rename(tmp, this.file);
        this.lastWriteOk = true;
        if (this.warnedWrite) {
          this.warnedWrite = false;
          this.logger?.info(`/data/${STORE.file} written again`);
        }
      } catch (err) {
        this.dirty = true;
        this.lastWriteOk = false;
        if (!this.warnedWrite) {
          this.warnedWrite = true;
          this.logger?.warn(`/data/${STORE.file} not written (${err?.code ?? 'error'})`);
        }
      }
    })();
    try {
      await this.writing;
    } finally {
      this.writing = undefined;
    }
  }

  /**
   * Clean stop: timers cleared, the last state written, waiting `waitMs` at
   * most (a stuck disk never holds the shutdown).
   */
  async stop(waitMs = 2_000) {
    this.stopped = true;
    this.timers.clearTimeout(this.readTimer);
    this.timers.clearTimeout(this.saveTimer);
    this.readTimer = undefined;
    this.saveTimer = undefined;
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, waitMs);
    });
    const write = (async () => {
      while (this.writing) await this.writing;
      if (this.dirty) await this.flush();
    })().catch(() => {});
    await Promise.race([write, late]);
    this.timers.clearTimeout(timer);
  }
}

/**
 * The pause and the appends kept in /data, read back against the wall clock.
 * An append dated in the future (the wall clock went back) is kept, as of now:
 * the count of a cap never drops because of the clock.
 */
export function restore(state, wall) {
  const appends = state.appends.filter((at) => wall - at < DAY).map((at) => Math.min(at, wall));
  const left = state.pause ? Math.min(state.pause.until - wall, PAUSE.max) : 0;
  return { appends, pauseLeft: left > 0 ? left : 0 };
}
