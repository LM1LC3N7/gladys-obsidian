# Changelog

All notable changes to this integration are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-05

### Added

- First version: today's daily note on the dashboard (open tasks, text, an "Add to note" form), the scene
  actions "Add text to the Obsidian note" and "Read today's Obsidian note", and a test button, through the
  Local REST API plugin of Obsidian over HTTPS on the local network.
- The certificate authority of the plugin is pinned the first time (or from the fingerprint typed);
  the API key is only sent on a connection it verified.
- A cap on the appends over a sliding 24 hours (50 by default), kept in `/data`, with a backup budget of 2
  while `/data` cannot keep the count.

### Security

- Review r1: no request carries the key before the pinned certificate authority is saved in `/data`
  (calls made during the save wait for it); before a first pin, the address must answer `GET /` without
  the key as the Local REST API plugin; the status and the test button show the fingerprint of the
  pinned authority, documented with the way to compare it.

### Fixed

- `/data` unreadable with the certificate fingerprint typed: the backup budget of 2 appends, as
  documented (they stay counted once `/data` is read).
- A 429 pause and a refused key are written to `/data` at once; appends dated in the future stay counted.
- A scene fits its 20 s timeout (3 s per request, no POST once too late); an expired certificate and a
  note above 1 MB get their own message; a refused certificate is not probed again at each refresh.
- A daily-note redirect with `\` or a NUL in a segment is refused; CI jobs time out after 30 minutes.

[Unreleased]: https://github.com/LM1LC3N7/gladys-obsidian/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-obsidian/releases/tag/v0.1.1
