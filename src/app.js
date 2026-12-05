// -----------------------------------------------------------------------------
// The integration itself: the configuration, the trust in the plugin's
// certificate, the API key, the pause, the cap of the appends, the daily
// note, the widget, the scene actions and the test button. index.js only
// wires the SDK handlers to it.
//
// Pace: nothing is read in the background but one `GET /` every 5 minutes
// (the status; none while the key is refused or the certificate waits for
// the user). The widget and "read the daily note" read the note when asked,
// cached a minute (30 s for a scene). An append is: one read of the chosen
// note (it must exist; its end decides the line break), then one POST.
//
// Clocks: every decision (cap, pause) reads the monotonic clock once; the
// wall clock only dates what /data keeps.
// -----------------------------------------------------------------------------

import { createHmac } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import { configFingerprint, normalizeConfig } from './config.js';
import {
  BACKUP_BUDGET,
  DAY,
  HEALTH_MS,
  MAX_APPEND_CHARS,
  MAX_CONTENT_OUTPUT,
  NOTE_TTL_MS,
  PAUSE,
  REQUEST_TIMEOUT_MS,
  SAVE_WAIT_MS,
  SCENE_NOTE_MAX_AGE_MS,
  WIDGETS,
} from './constants.js';
import { NetError, probe as httpsProbe, request as httpsRequest } from './http.js';
import { T } from './i18n.js';
import { appendText, cut, summarize } from './note.js';
import { ObsidianClient, ObsidianError } from './obsidian.js';
import { Store, restore } from './store.js';
import { dailyWidget, messageWidget } from './widget.js';

const defaultTimers = { setTimeout, clearTimeout, setInterval, clearInterval };

/** An error whose message a user reads: `text` is { en, fr }. */
export class UserError extends Error {
  constructor(text, { sent = false } = {}) {
    super(text.en);
    this.name = 'UserError';
    this.text = text;
    this.sent = sent;
  }
}

/**
 * The answers to an append the plugin documents as refused before any write
 * (bad request, key, path, a directory). Anything else (429, 5xx, a cut
 * connection) may have written the text.
 */
const NOT_PROCESSED = new Set([400, 401, 403, 404, 405]);

const toast = (text) =>
  Object.fromEntries(Object.entries(text).map(([lang, value]) => [lang, value.slice(0, 200)]));

export class ObsidianApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'obsidian' }),
    store,
    dataDir = '/data',
    monotonic = () => performance.now(),
    wallNow = Date.now,
    timers = defaultTimers,
    request = httpsRequest,
    probe = httpsProbe,
    timeoutMs = REQUEST_TIMEOUT_MS,
    storeFs,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.monotonic = monotonic;
    this.wallNow = wallNow;
    this.timers = timers;
    this.request = request;
    this.probe = probe;
    this.timeoutMs = timeoutMs;
    this.store = store ?? new Store({ dir: dataDir, logger, wallNow, timers, fs: storeFs });
    this.store.onLoad = (state) => this.load(state);
    this.store.snapshot = () => this.snapshot();
    this.storeStarted = false;

    this.config = normalizeConfig();
    this.fingerprint = undefined;
    this.client = undefined;
    this.started = false;
    this.generation = 0;
    this.healthTimer = undefined;
    this.lastStatus = undefined;
    /** The pinned CA: { pem, fp }. */
    this.ca = undefined;
    this.pinLost = false;
    this.trusting = undefined;
    /** Set when the certificate waits for the user: no automatic check. */
    this.trustBlocked = false;
    /** Appends of the last 24 h: { mono, wall, saved }. */
    this.appends = [];
    this.distrustUntil = -Infinity;
    this.distrustWall = undefined;
    this.pauseUntil = -Infinity;
    this.pauseWall = undefined;
    this.salt = undefined;
    /** The two 8-bit fingerprints of the last refused key, from /data or this run. */
    this.refusedMarks = undefined;
    /** key -> 'refused' | 'accepted': what this run learnt (memory only, 4 keys at most). */
    this.verdicts = new Map();
    this.lastVersion = null;
    this.daily = undefined;
    this.dailyFlight = undefined;
    this.writeLock = Promise.resolve();
  }

  // --- /data ---------------------------------------------------------------------

  load(state) {
    const now = this.monotonic();
    const wall = this.wallNow();
    this.salt = state.salt;
    this.ca = state.ca;
    this.pinLost = state.pinLost && !state.ca;
    this.refusedMarks = state.refused;
    const { appends, pauseLeft } = restore(state, wall);
    this.appends = appends.map((at) => ({ mono: now - (wall - at), wall: at, saved: true }));
    if (pauseLeft > 0) {
      this.pauseUntil = now + pauseLeft;
      this.pauseWall = wall + pauseLeft;
    }
    if (state.distrustUntil !== undefined) {
      const left = Math.min(state.distrustUntil - wall, DAY);
      if (left > 0) {
        this.distrustUntil = now + left;
        this.distrustWall = wall + left;
      }
    }
    if (this.started) {
      this.check().catch((err) => this.logger.warn(`Check failed: ${err.message}`));
    }
  }

  snapshot() {
    const now = this.monotonic();
    return {
      salt: this.salt,
      ca: this.ca,
      appends: this.appends.filter((e) => now - e.mono < DAY).map((e) => e.wall),
      pause: now < this.pauseUntil ? { until: this.pauseWall } : undefined,
      refused: this.refusedMarks,
      distrustUntil: now < this.distrustUntil ? this.distrustWall : undefined,
      pinLost: this.pinLost || undefined,
    };
  }

  save() {
    this.store.scheduleSave();
  }

  // --- Lifecycle -----------------------------------------------------------------

  async start(raw = {}) {
    this.stop();
    const generation = this.generation;
    const fingerprint = configFingerprint(raw);
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint;
      this.config = normalizeConfig(raw);
      this.daily = undefined;
      this.trustBlocked = false;
      const { host, port, apiKey } = this.config;
      this.client =
        this.config.missing.length === 0 && this.config.invalid.length === 0
          ? new ObsidianClient({
              host,
              port,
              apiKey,
              getCa: () => this.ca?.pem,
              request: this.request,
              timeoutMs: this.timeoutMs,
            })
          : undefined;
    }
    if (!this.storeStarted) {
      this.storeStarted = true;
      // The first read of /data, awaited 2 s at most (a stuck disk never holds the start).
      let timer;
      await Promise.race([
        this.store.start(),
        new Promise((resolve) => {
          timer = this.timers.setTimeout(resolve, 2_000);
        }),
      ]);
      this.timers.clearTimeout(timer);
      if (generation !== this.generation) return;
    }
    // From here a late first read of /data runs the check itself (load()).
    this.started = true;
    if (this.config.missing.length > 0) {
      await this.setStatus(false, T.notConfigured);
      return;
    }
    if (this.config.invalid.length > 0) {
      await this.setStatus(false, T.invalid(this.config.invalid));
      return;
    }
    this.healthTimer = this.timers.setInterval(() => {
      if (!this.trustBlocked && !this.isRefused()) {
        this.check().catch((err) => this.logger.warn(`Check failed: ${err.message}`));
      }
    }, HEALTH_MS);
    if (generation === this.generation) {
      // The status says what failed; a start never throws for it.
      await this.check().catch((err) => {
        if (!(err instanceof UserError)) this.logger.warn(`Check failed: ${err.message}`);
      });
    }
  }

  /** A configuration update: only a real change restarts. */
  async configUpdated(raw = {}) {
    if (configFingerprint(raw) === this.fingerprint) return;
    this.logger.info('Configuration updated: restarting');
    await this.start(raw);
  }

  stop() {
    this.generation += 1;
    this.started = false;
    this.timers.clearInterval(this.healthTimer);
    this.healthTimer = undefined;
  }

  /** The process stops: timers cleared, /data written (bounded wait). */
  async shutdown() {
    this.stop();
    await this.store.stop();
  }

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err.message}`));
  }

  // --- The API key -----------------------------------------------------------------

  keyMarks(key) {
    const mark = (label) =>
      createHmac('sha256', this.salt).update(`${label}\0${key}`).digest('hex').slice(0, 2);
    return { a: mark('refused-a'), b: mark('refused-b') };
  }

  /**
   * A key known in this run is judged by what this run saw (an exact
   * comparison in memory); a key not seen yet by the two fingerprints of
   * /data. A new key is always tried: a coinciding 8-bit fingerprint alone
   * never refuses one configured during this run.
   */
  isRefused(key = this.config.apiKey) {
    const verdict = this.verdicts.get(key);
    if (verdict) return verdict === 'refused';
    if (!this.refusedMarks || !this.salt || !key) return false;
    // The marks belong to a key this run already knows: any other one is new.
    if ([...this.verdicts.values()].includes('refused')) return false;
    const marks = this.keyMarks(key);
    const refused = marks.a === this.refusedMarks.a && marks.b === this.refusedMarks.b;
    if (refused) this.setVerdict(key, 'refused');
    return refused;
  }

  setVerdict(key, verdict) {
    this.verdicts.delete(key);
    this.verdicts.set(key, verdict);
    while (this.verdicts.size > 4) this.verdicts.delete(this.verdicts.keys().next().value);
  }

  markRefused(key) {
    this.setVerdict(key, 'refused');
    if (this.salt) this.refusedMarks = this.keyMarks(key);
    this.daily = undefined;
    this.save();
  }

  markAccepted(key) {
    this.setVerdict(key, 'accepted');
    if (this.refusedMarks) {
      this.refusedMarks = undefined;
      this.save();
    }
  }

  // --- Pause -------------------------------------------------------------------------

  pausedFor(now = this.monotonic()) {
    return now < this.pauseUntil ? this.pauseUntil - now : 0;
  }

  pause(ms) {
    const now = this.monotonic();
    const length = Math.min(PAUSE.max, Math.max(PAUSE.min, ms ?? PAUSE.min));
    if (now + length > this.pauseUntil) {
      this.pauseUntil = now + length;
      this.pauseWall = this.wallNow() + length;
      this.save();
    }
    return length;
  }

  // --- Trust -------------------------------------------------------------------------

  /** The CA to trust: the pinned one, or learnt now (one at a time). */
  ensureTrust() {
    const typed = this.config.fingerprint;
    if (this.ca && (!typed || typed === this.ca.fp)) return Promise.resolve();
    this.trusting ??= this.learnTrust(typed).finally(() => {
      this.trusting = undefined;
    });
    return this.trusting;
  }

  async learnTrust(typed) {
    const { host, port } = this.config;
    const generation = this.generation;
    // A damaged /data lost the pin: never learnt again blindly.
    if (!typed && this.pinLost) {
      const seen = await this.probe({ host, port, timeoutMs: this.timeoutMs }).then(
        (p) => p.caFp,
        () => undefined,
      );
      this.trustBlocked = true;
      throw new UserError(T.pinLost(seen));
    }
    const found = await this.probe({ host, port, timeoutMs: this.timeoutMs });
    if (!found.signed) {
      this.trustBlocked = true;
      throw new UserError(T.leafNotSigned);
    }
    if (typed && found.caFp !== typed) {
      this.trustBlocked = true;
      throw new UserError(T.typedMismatch(found.caFp));
    }
    if (generation !== this.generation) throw new UserError(T.notSent('stopped'));
    const previous = { ca: this.ca, pinLost: this.pinLost };
    this.ca = { pem: found.caPem, fp: found.caFp };
    this.pinLost = false;
    // The pin is on disk before the key is ever sent with it.
    if (!(await this.store.saveNow(SAVE_WAIT_MS))) {
      this.ca = previous.ca;
      this.pinLost = previous.pinLost;
      throw new UserError(T.pinNotSaved);
    }
    this.logger.info(`Certificate authority of the plugin pinned: ${found.caFp}`);
  }

  // --- Calls to the plugin -------------------------------------------------------------

  /** Why nothing may be sent right now, or undefined. */
  blocker({ bypassRefusal = false } = {}) {
    if (!this.client) {
      return this.config.missing.length > 0 ? T.notConfigured : T.invalid(this.config.invalid);
    }
    if (!this.store.loaded) return T.waitingData;
    const paused = this.pausedFor();
    if (paused > 0) return T.paused(paused);
    if (!bypassRefusal && this.isRefused()) return T.badKey;
    return undefined;
  }

  /**
   * Runs `fn(client)` once the call is allowed and the certificate trusted;
   * reads what an error means (pause, refusal, certificate) and rethrows it.
   */
  async withPlugin(fn, { bypassRefusal = false } = {}) {
    const blocked = this.blocker({ bypassRefusal });
    if (blocked) throw new UserError(blocked);
    const generation = this.generation;
    try {
      await this.ensureTrust();
      const result = await fn(this.client);
      return result;
    } catch (err) {
      throw await this.readError(err, generation);
    }
  }

  /** What an error means for the status; returns the error to throw (a UserError when known). */
  async readError(err, generation) {
    if (err instanceof UserError) {
      await this.report(generation, false, err.text);
      return err;
    }
    const key = this.config.apiKey;
    let text;
    if (err instanceof NetError) {
      if (err.code === 'tls_changed') {
        const seen = await this.probe({
          host: this.config.host,
          port: this.config.port,
          timeoutMs: this.timeoutMs,
        }).then(
          (p) => p.caFp,
          () => undefined,
        );
        this.trustBlocked = true;
        text = T.tlsChanged(seen);
      } else if (err.code === 'bad_answer' && !err.sent) {
        text = T.notPlugin;
      } else {
        text = T.unreachable(err.code);
      }
    } else if (err instanceof ObsidianError) {
      if (err.code === 'throttled') {
        text = T.paused(this.pause(err.retryAfterMs));
      } else if (err.code === 'unauthorized') {
        // A 401 is a refusal only if GET / says so for this key.
        text = (await this.confirmKey(key)) ? T.pluginError(err.message) : T.badKey;
      } else if (err.code === 'bad_answer') {
        text = T.notPlugin;
      } else {
        text = T.pluginError(err.message);
      }
    } else {
      text = T.pluginError(err?.message ?? 'error');
    }
    await this.report(generation, false, text);
    return new UserError(text, { sent: err?.sent === true });
  }

  /** GET / with the key after a 401: false (and the key marked) only on `authenticated: false`. */
  async confirmKey(key) {
    try {
      const status = await this.client.status();
      if (!status.authenticated) {
        this.markRefused(key);
        this.logger.warn('The plugin refused the API key');
        return false;
      }
      this.markAccepted(key);
    } catch {
      // Unknown: never a refusal.
    }
    return true;
  }

  async report(generation, connected, text) {
    if (generation === this.generation) await this.setStatus(connected, text);
  }

  /**
   * The status check (start, every 5 min, test button): the certificate,
   * then GET / with the key. Resolves { ok, version } or throws a UserError.
   */
  async check({ bypassRefusal = false } = {}) {
    const generation = this.generation;
    const blocked = this.blocker({ bypassRefusal });
    if (blocked) {
      await this.report(generation, false, blocked);
      throw new UserError(blocked);
    }
    const key = this.config.apiKey;
    const status = await this.withPlugin((client) => client.status(), { bypassRefusal });
    if (!status.authenticated) {
      this.markRefused(key);
      this.logger.warn('The plugin refused the API key');
      await this.report(generation, false, T.badKey);
      throw new UserError(T.badKey);
    }
    this.markAccepted(key);
    this.trustBlocked = false;
    this.lastVersion = status.version;
    await this.report(generation, true, T.ok(status.version));
    return status;
  }

  // --- Cap of the appends ----------------------------------------------------------------

  /**
   * One append reserved before it leaves: refused at the cap; kept in /data
   * first, or within the backup budget when /data cannot keep it.
   */
  async reserve() {
    const now = this.monotonic();
    this.appends = this.appends.filter((e) => now - e.mono < DAY);
    const cap = this.config.dailyCap;
    if (this.appends.length >= cap) {
      throw new UserError(T.cap(cap, this.appends[0].mono + DAY - now));
    }
    const entry = { mono: now, wall: this.wallNow(), saved: false };
    this.appends.push(entry);
    const pending = this.appends.filter((e) => !e.saved);
    const distrust = now < this.distrustUntil;
    const saved = !distrust && (await this.store.saveNow(SAVE_WAIT_MS));
    if (saved) {
      for (const e of pending) e.saved = true;
    } else if (this.appends.filter((e) => !e.saved).length > BACKUP_BUDGET) {
      this.unreserve(entry);
      throw new UserError(T.backup(BACKUP_BUDGET));
    }
    return entry;
  }

  unreserve(entry) {
    this.appends = this.appends.filter((e) => e !== entry);
    this.save();
  }

  remaining() {
    const now = this.monotonic();
    const used = this.appends.filter((e) => now - e.mono < DAY).length;
    return Math.max(0, this.config.dailyCap - used);
  }

  /** Writes one after the other: the cap and the line breaks stay exact. */
  exclusiveWrite(fn) {
    const run = this.writeLock.then(fn);
    this.writeLock = run.catch(() => {});
    return run;
  }

  // --- Scene actions -------------------------------------------------------------------

  /**
   * "Append to the note": to the note of the configuration only, which must
   * exist. Resolves { status: 'appended' | 'unconfirmed', remaining_today };
   * throws when nothing was written. Never sent twice.
   */
  appendToNote(fields = {}) {
    const raw = String(fields.text ?? '');
    if (!raw.trim()) return Promise.reject(new UserError(T.emptyText));
    if (raw.trim().length > MAX_APPEND_CHARS) {
      return Promise.reject(new UserError(T.tooLong(MAX_APPEND_CHARS)));
    }
    const path = this.config.notePath;
    if (this.client && !path) return Promise.reject(new UserError(T.noNote));
    return this.exclusiveWrite(async () => {
      const generation = this.generation;
      const note = await this.withPlugin((client) => client.readNote(path));
      if (!note) throw new UserError(T.noteMissing(path));
      const body = appendText(raw, this.config.format, note.content);
      if (body === null) throw new UserError(T.emptyText);
      const entry = await this.reserve();
      // Stopped, paused or refused meanwhile: nothing leaves.
      const blocked = generation !== this.generation ? T.notSent('stopped') : this.blocker();
      if (blocked) {
        this.unreserve(entry);
        throw new UserError(blocked);
      }
      let failure;
      try {
        await this.client.append(path, body);
      } catch (err) {
        failure = err;
      }
      this.daily = undefined;
      if (failure) {
        const error = await this.readError(failure, generation);
        if (!failure.sent) {
          this.unreserve(entry);
          throw error;
        }
        // It may have been written: counted, never sent again. Only the
        // answers the plugin documents as "not processed" say it was not.
        if (failure instanceof ObsidianError && NOT_PROCESSED.has(failure.status)) {
          throw new UserError(T.rejected(failure.message), { sent: true });
        }
        this.logger.warn('Append sent without confirmation');
        return { status: 'unconfirmed', remaining_today: this.remaining() };
      }
      this.gladys.requestWidgetRefresh(WIDGETS.DAILY);
      this.logger.info('Text appended to the note');
      await this.report(generation, true, T.ok(this.lastVersion));
      return { status: 'appended', remaining_today: this.remaining() };
    });
  }

  /** The daily note, cached `maxAge`; concurrent readers share one request. */
  async readDaily(maxAge) {
    const now = this.monotonic();
    if (this.daily && now - this.daily.at < maxAge && this.daily.generation === this.generation) {
      return this.daily.value;
    }
    if (!this.dailyFlight) {
      const generation = this.generation;
      this.dailyFlight = this.withPlugin((client) => client.readDaily())
        .then((value) => {
          if (generation === this.generation) {
            this.daily = { at: this.monotonic(), value, generation };
          }
          return value;
        })
        .finally(() => {
          this.dailyFlight = undefined;
        });
    }
    return this.dailyFlight;
  }

  /** "Read the daily note": never creates it. */
  async getDailyNote() {
    const daily = await this.readDaily(SCENE_NOTE_MAX_AGE_MS);
    if (daily.state === 'no_extension') throw new UserError(T.noExtension);
    if (daily.state === 'disabled') throw new UserError(T.dailyDisabled);
    if (daily.state === 'missing') {
      return { exists: false, path: null, content: null, open_tasks: null, next_task: null };
    }
    const { body, open } = summarize(daily.note.content);
    return {
      exists: true,
      path: daily.note.path,
      content: cut(body, MAX_CONTENT_OUTPUT),
      open_tasks: open.length,
      next_task: open[0] ?? null,
    };
  }

  // --- Dashboard widget ----------------------------------------------------------------

  async getWidget() {
    if (!this.client) return messageWidget(T.widget.notConfigured);
    const canAdd = Boolean(this.config.notePath);
    try {
      const daily = await this.readDaily(NOTE_TTL_MS);
      if (daily.state === 'ok') return dailyWidget({ note: daily.note, canAdd });
      const text =
        daily.state === 'missing'
          ? T.widget.missing
          : daily.state === 'disabled'
            ? T.dailyDisabled
            : T.noExtension;
      return messageWidget(text, { canAdd, ttl: 120 });
    } catch (err) {
      return messageWidget(err instanceof UserError ? err.text : T.pluginError(err.message), {
        ttl: 60,
        canAdd,
      });
    }
  }

  async widgetAction(actionKey, _params, { values } = {}) {
    if (actionKey !== 'append') return undefined;
    // An older core drops the form and relays the tap without values.
    if (!values) return T.widget.needsForm;
    try {
      const result = await this.appendToNote({ text: values.text });
      return toast(result.status === 'appended' ? T.appended(this.config.notePath) : T.unconfirmed);
    } catch (err) {
      return toast(err instanceof UserError ? err.text : T.pluginError(err.message));
    }
  }

  // --- Configuration screen button -------------------------------------------------------

  /** Checks the key (even a refused one: a success lifts the refusal), the note, the daily note. */
  async testConnection() {
    let status;
    try {
      status = await this.check({ bypassRefusal: true });
    } catch (err) {
      return T.testFailed(err instanceof UserError ? err.text : T.pluginError(err.message));
    }
    let note = T.testNote.none;
    if (this.config.notePath) {
      try {
        const found = await this.withPlugin((client) => client.readNote(this.config.notePath));
        note = found
          ? T.testNote.found(this.config.notePath)
          : T.testNote.missing(this.config.notePath);
      } catch (err) {
        note = T.testDaily.error(err.message);
      }
    }
    let daily;
    try {
      this.daily = undefined;
      const read = await this.readDaily(0);
      daily = read.state === 'ok' ? T.testDaily.ok(read.note.path) : T.testDaily[read.state];
    } catch (err) {
      daily = T.testDaily.error(err.message);
    }
    return T.testOk({ version: status.version, note, daily });
  }
}
