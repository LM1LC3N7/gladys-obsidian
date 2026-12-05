# Third-party notices

This integration contains no code taken from another project.

## Sources it follows

- **Local REST API for Obsidian** (`coddingtonbear/obsidian-local-rest-api`, MIT License, Copyright (c)
  2023 Adam Coddington), version 5.6.0: its OpenAPI document (`docs/openapi.yaml`), its error codes and its
  certificate scheme were read to write the requests; nothing copied. The integration talks to the plugin
  the user installed in their own Obsidian.
- **Local REST API - Periodic Notes** (`coddingtonbear/obsidian-local-rest-api-periodic-notes`, MIT
  License, Copyright (c) 2026 Adam Coddington), version 1.0.0: its routes (`/periodic/daily/`, the 307
  to `/vault/`) and error codes were read; nothing copied.

## Trademark and logo

Obsidian and its logo are trademarks of Dynalist Inc.; unofficial integration, not affiliated with nor
endorsed by Dynalist Inc. The logo in `assets/obsidian-logo.svg` is the official file of the Obsidian brand
page (https://obsidian.md/brand, `obsidian-logo-gradient.svg`), unmodified; `assets/obsidian-logo.png` is
that file rasterized at 240×240 without any other change, and `cover.png` shows it as is (no recoloring,
no distortion, as the brand page asks).

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), the Gladys Assistant SDK, installed by npm in the
  image with its own license file.

## Test helpers

- `test/kit/` is a copy of parts of `gladys-testkit` (Apache-2.0, same author as this repository): fake
  HTTPS servers, test clocks, certificates generated at run time (a CA and its leaf added here). Used by
  the tests only, not in the image.
