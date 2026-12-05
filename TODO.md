# TODO

## Before announcing

- [ ] Test on a real Gladys with a real Obsidian (desktop) and the plugins Local REST API 5.6+ and Local
      REST API - Periodic Notes 1.0+: binding address set to the LAN, the pin of the CA, the widget, both
      scene actions, the test button, a regenerated certificate (the fingerprint shown, typed, accepted).
- [ ] Reserve "Obsidian" in the forum thread t/10385, then add the `gladys-assistant-integration` topic.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).

## To confirm with a real Obsidian (built blind)

- [ ] The plugin sends its CA in the TLS chain or only the leaf (both are handled; the leaf alone is
      verified against the pinned CA).
- [ ] The leaf renewed by the plugin (yearly, same CA) keeps working without a new pin.
- [ ] The answer of an unknown route (Periodic Notes extension missing) is a 404 without the
      `errorCode` 40461/40460 (read as "extension missing").
- [ ] `GET /periodic/daily/` answers a 307 with a relative `Location: /vault/<path>`.
- [ ] A `text/markdown; charset=utf-8` body is accepted by `POST /vault/<path>` (the OpenAPI document
      says `text/markdown`).
- [ ] An IP the user types that the certificate does not list still works (the host name is not
      checked: the pinned CA is the identity).

## Next patch

- Two-step first pin (review r1, I1 b): show the fingerprint seen and send the key only after a click or
  the fingerprint typed. Today: the fingerprint is shown in the status and the test result, and the
  "Certificate fingerprint" field, filled first, accepts nothing else.
- `timeout-minutes` on the jobs of build.yml, release.yml and github-release.yml (only ci.yml has it).

- Review r2 minors (`_lots/lot29/reviews/obsidian-r2.md`): M1 two-step pinning (see docs); M2 test each of the guards that back each other up; M3 a call right after a config change waits for the old pinning and fails once; M4 `timeout-minutes` is only in ci.yml.

## Ideas

- A "search" scene action (`POST /search/simple/`), read-only.
- Append under a heading of the note (`/vault/<path>/heading/<name>`), the heading fixed in the
  configuration.
- The weekly note in the widget (`/periodic/weekly/`).

## Decisions

- **Version 0.1.0** set by hand in package.json, the lock, the manifest and `docker_image`; read from
  package.json at run time (User-Agent), never written in the code.
- **Name "Obsidian"** (8 characters): the brand page reserves no name for integrations; it asks only not
  to edit the logo and to ask before a commercial use. The integration is free and unofficial; every
  surface says it.
- **Logo**: the official gradient logo of https://obsidian.md/brand on the cover, unmodified (rasterized
  with `rsvg-convert`, composited pixel for pixel by `scripts/cover.mjs`), with the mention "Obsidian and
  its logo are trademarks of Dynalist Inc." in the docs, the README and THIRD_PARTY_NOTICES. Never in the
  repository name nor the display name.
- **Local only, no cloud**: the plugin runs on the user's PC; `transports: ["local"]`; no `countries`.
- **Trust**: the CA of the plugin is pinned (not the leaf, renewed yearly). First use: a probe that sends
  no key reads `/obsidian-local-rest-api.crt`, checks that the leaf of the same connection is signed by
  it, asks `GET /` without the key on a connection that CA verifies (its `service` must be the plugin's),
  and keeps it in /data (the save must succeed before the key is sent: `this.ca` is set only after it,
  and a call made meanwhile waits for the same pinning). Later connections trust that
  CA only (`ca: [pem]`, `socket.authorized` checked before any write); never `rejectUnauthorized: false`
  with the key. A changed CA is never learnt again on its own: the status shows its fingerprint, typed
  by the user in "Certificate fingerprint". After a damaged /data, same rule (`pinLost`).
- **Host name not checked** against the certificate: users type an IP the plugin's certificate may not
  list (its SANs are the binding host and `localhost`); the pinned CA is the identity.
- **The note must exist**: the plugin creates a missing file on POST; the integration reads the note first
  and refuses when it is missing (a typo never creates a stray note). The path is checked (segments, `.md`
  only at the end: `a.md/heading/x` would address a section of `a.md`).
- **Daily note read only**: `GET /periodic/daily/` (never PUT/POST, which create it); the 307 is followed
  once, only to `/vault/<...>.md` on the same server.
- **Cap**: 50 appends per sliding 24 h by default (1-500), reserved and saved in /data before the POST;
  slow (> 1 s) or failing: 2 appends per 24 h at most (backup budget); unreadable: nothing is sent
  unless the fingerprint is typed (no pin can be kept), then the same backup budget; a damaged
  /data: backup budget for 24 h. An append that may have left (timeout, cut, 429, 5xx) is counted and
  never resent; only 400/401/403/404/405 say "nothing written" (still counted, as the reservation was).
- **API key**: a refusal is only `authenticated: false` on `GET /` with that key; a 401 elsewhere is
  checked that way first. Refused: two 8-bit salted fingerprints in /data (never of an accepted key,
  erased on success), the exact key compared in memory during the run (a new key is always tried); no
  automatic retry, lifted by a successful test button or a new key.
- **Pause**: a 429 of the plugin (too many wrong keys from the address) pauses every call for its
  Retry-After (60 s to 6 h), kept in /data. A 5xx pauses nothing (local plugin, no background polling).
- **Background**: one `GET /` every 5 minutes for the status (not while the key is refused or the
  certificate waits for the user); nothing else.
- **No `keywords`** in the manifest (store rule).
- **Fixtures**: synthetic, built from the OpenAPI document of the plugin; no real answer captured.
