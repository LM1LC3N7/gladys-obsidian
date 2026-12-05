# gladys-obsidian

![Obsidian for Gladys Assistant](cover.png)

Unofficial [Gladys Assistant](https://gladysassistant.com) integration for **Obsidian**: today's daily
note on the dashboard (open tasks, text, an "Add to note" form) and text appended to a note you choose
from your scenes, through the community plugin
[Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api), in HTTPS on your local
network. No cloud, no account.

Obsidian and its logo are trademarks of Dynalist Inc.; unofficial integration, not affiliated with nor
endorsed by Dynalist Inc.

**Never tested with a real Obsidian**: built from the documentation of the plugin and tested against fake
servers made from it.

- Guide: [English](docs/en.md) · [Français](docs/fr.md)
- Manifest: [`gladys-assistant-integration.json`](gladys-assistant-integration.json)
- Changes: [CHANGELOG.md](CHANGELOG.md) · Notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## What it does

- **Widget "Obsidian daily note"**: today's note, never created by displaying it.
- **Scene action "Add text to the Obsidian note"**: to the one note of the configuration, which must
  exist; capped per sliding 24 hours (50 by default); never sent twice.
- **Scene action "Read today's Obsidian note"**: its text, its open tasks.
- The plugin's certificate authority is pinned; the API key only leaves on a connection it verified.

## Development

```bash
npm install
npm test               # node --test (real HTTPS fake plugin on 127.0.0.1)
npm run lint
npm run format:check
npm run cover          # regenerates cover.png from assets/obsidian-logo.png
node scripts/mutants.mjs   # the guards' mutants (dev VM: memcap, setsid, timeout)
```

## License

Apache-2.0, see [LICENSE](LICENSE).
