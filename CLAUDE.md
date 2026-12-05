# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human contributors.

## What this is

A Gladys Assistant **external integration** of type `provider` (no device): a Node.js service (Node 22+,
ESM, no build step) in its own sandboxed Docker container, talking to Gladys through
`@gladysassistant/integration-sdk`. It reads and appends to an **Obsidian** vault through the community
plugin **Local REST API** (MIT) running in the user's Obsidian, over HTTPS on the local network, with
the plugin's API key. The daily note comes through the extension **Local REST API - Periodic Notes**.
Unofficial: not affiliated with Obsidian (Dynalist Inc.).

## Commands

```bash
npm install
npm test                       # node --test --test-timeout=60000
node --test test/app.test.js   # one file
npm run lint && npm run format:check && npm run audit
node scripts/mutants.mjs       # mutants of the guards, in a private copy
```

## Architecture

```
index.js          SDK wiring only
src/handlers.js   the SDK handlers; getConfig() retried without end in `connected`
src/app.js        ObsidianApp: trust (CA pin), key refusal, pause, cap, daily note, widget, actions
src/obsidian.js   the plugin's routes and answers (every Obsidian field name is here)
src/http.js       the only network access: TLS with the pinned CA, deadline, size caps, probe
src/store.js      /data/state.json: CA, appends, pause, refusal marks; unreadable != empty
src/note.js       markdown: front matter, tasks, the appended line (pure)
src/widget.js     the "daily_note" widget (pure)
src/config.js     config_schema normalized and checked (host, note path, key, fingerprint)
src/constants.js  routes, codes, bounds, manifest keys; VERSION read from package.json
src/i18n.js       runtime texts (en/fr)
test/kit/         copy of gladys-testkit (HTTPS servers, clocks, certificates incl. a CA chain)
```

## Rules

- **Nothing written outside the chosen note**: only `POST /vault/<note_path>`, after a `GET` that proves
  it exists (the plugin would create it). The path is checked in `src/config.js`; never accept a path
  where a segment before the last ends in `.md`. The daily note is only read (`GET /periodic/daily/`).
- **The API key** travels only in the `Authorization` header, on a connection the pinned CA verified
  (`src/http.js`), never in a log, a status, an error or /data. Never `rejectUnauthorized: false` on a
  connection that carries it; never `agent: false` with `createConnection`.
- **The CA pin** is never replaced on its own: a different CA needs the fingerprint typed by the user.
- **The cap** is reserved and saved before the POST; an append that may have left is counted and never
  resent. /data failing: backup budget of 2 per 24 h.
- **Decisions on the monotonic clock**; the wall clock only dates /data.
- **Keys are forever**: manifest keys (`src/constants.js`), output keys, widget key.
- **Versions belong to the Release workflow**: never edit `version` by hand after 0.1.0, never write a
  version in `src/` or in a test.
- **Changelog**: every user-visible change adds a line under `## [Unreleased]`.
- **User-facing text** is bilingual (`docs/en.md`, `docs/fr.md`, `src/i18n.js`); the key is "kept by Gladys in its database", nothing more.
- **Tests never leave 127.0.0.1**; certificates and keys are generated at run time.
- Logo: the official one, unmodified (`assets/`), with the trademark mention; see TODO.md "Decisions".

## CI and pushes

- Group the commits and push at most once a day unless the maintainer asks otherwise.
- If every CI job fails in under 2 seconds, the Actions quota is exhausted.
