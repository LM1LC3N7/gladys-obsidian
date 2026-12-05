// -----------------------------------------------------------------------------
// The SDK handlers, shared by index.js and the tests. `connected` reads the
// configuration; a failed getConfig() is retried without end (10 s doubling
// to 5 min), with the status saying so.
// -----------------------------------------------------------------------------

import { ACTIONS, SCENE_ACTIONS, WIDGETS } from './constants.js';

export const CONFIG_RETRY = { first: 10_000, max: 5 * 60_000 };

const T_CONFIG = {
  en: 'Could not read the configuration from Gladys: trying again.',
  fr: 'Lecture de la configuration depuis Gladys impossible : nouvel essai.',
};

export function register(gladys, app, { timers = { setTimeout, clearTimeout } } = {}) {
  let retryTimer;
  let delay = CONFIG_RETRY.first;
  let session = 0;

  const connect = async (current) => {
    let config;
    try {
      config = await gladys.getConfig();
    } catch (err) {
      if (current !== session) return;
      app.logger.warn(`getConfig failed: ${err.message}`);
      await gladys.setConnectionStatus(false, T_CONFIG).catch(() => {});
      retryTimer = timers.setTimeout(() => {
        handle.pending = connect(current);
      }, delay);
      delay = Math.min(delay * 2, CONFIG_RETRY.max);
      return;
    }
    if (current !== session) return;
    delay = CONFIG_RETRY.first;
    app.lastStatus = undefined; // a new session: the status is published again
    await app.start(config).catch((err) => app.logger.error('Start failed', err));
  };

  gladys.onSceneAction(SCENE_ACTIONS.APPEND, (fields) => app.appendToNote(fields ?? {}));
  gladys.onSceneAction(SCENE_ACTIONS.DAILY, () => app.getDailyNote());
  gladys.onWidgetGet(WIDGETS.DAILY, (request) => app.getWidget(request));
  gladys.onWidgetAction(WIDGETS.DAILY, (key, params, context) =>
    app.widgetAction(key, params, context),
  );
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  gladys.onConfigUpdated((config) => app.configUpdated(config));
  const handle = {
    /** The start in progress after the last `connected` (the tests await it). */
    pending: undefined,
    stop() {
      session += 1;
      timers.clearTimeout(retryTimer);
    },
  };
  gladys.on('connected', () => {
    session += 1;
    timers.clearTimeout(retryTimer);
    delay = CONFIG_RETRY.first;
    handle.pending = connect(session);
    return handle.pending;
  });
  gladys.on('disconnected', () => {
    session += 1;
    timers.clearTimeout(retryTimer);
    app.stop();
  });
  return handle;
}
