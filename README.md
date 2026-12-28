# Scratchpad

A persistent, interactive side-panel surface per Pi Roam session powered by `@arthurnw/scratchpad-core` and `@arthurnw/scratchpad-ui`.

## Features

- **Dedicated header button & side pane:** Click the Scratchpad icon in any session header (or open it from the pane `+` menu) to open the session's Scratchpad on the right side.
- **SQLite persistence via Node 26 `node:sqlite`:** Zero native addons, full hot-reload support, and automatic cleanup on permanent session deletion (`SessionRemoved`).
- **Live cross-device sync:** Chord's `SessionScratchpad` pushes updates live across all open tabs and devices.
- **Agent tools + passive annotations:** Code-mode tools under `anw__scratchpad__tools` (`read`, `set`, `upsert_block`, `remove_block`, `clear`, `comment`, `reply`) plus automatic prompt injection of pending user edits and annotations.

## Development

```sh
npm install --ignore-scripts
npm run check
```
