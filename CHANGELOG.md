# Changelog

All notable changes to this integration are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- First version: today's daily note on the dashboard (open tasks, text, an "Add to note" form), the scene
  actions "Add text to the Obsidian note" and "Read today's Obsidian note", and a test button, through the
  Local REST API plugin of Obsidian over HTTPS on the local network.
- The certificate authority of the plugin is pinned the first time (or from the fingerprint typed);
  the API key is only sent on a connection it verified.
- A cap on the appends over a sliding 24 hours (50 by default), kept in `/data`, with a backup budget of 2
  while `/data` cannot keep the count.
