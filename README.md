# 曹魏開國 - 遊戲追蹤器 (Reworked)

Modular, static-host-ready rework of `index.html` designed to make bugs much less likely—especially the troop auto-positioning drift bug.

## What Changed

- **Fixed troop auto-positioning (`js/layout.js` + `js/game.js`)**
  - Every move and drag-drop now **always snaps neatly into an auto-grid** inside the province (removed the manual-drop bypass that left stale `--offset-x`/`--offset-y` values).
  - Label avoidance in `getLabelRect()` now converts screen pixels back to **unscaled map coordinates**, so zooming never pushes troops into the wrong spot.
  - Troops are sorted **deterministically** (faction order, then troop ID), so moving a troop out and back or syncing over multiplayer always produces the exact same grid.
  - Both left/right and top/bottom edges are clamped cleanly.
- **Modular architecture**
  - `index.html` — minimal HTML shell
  - `css/base.css`, `css/map.css`, `css/ui.css` — separated stylesheets
  - `js/data.js` — pure static game tables (provinces, adjacency, bounds, troops)
  - `js/layout.js` — pure deterministic auto-grid layout engine
  - `js/state.js` — shared snapshot validation schema (`validateGameState`)
  - `js/timers.js` — centralized timer registry so rapid moves/resets cancel stale callbacks
  - `js/game.js` — game logic, rendering, AI, undo, and save/load
  - `js/net.js` — PeerJS online multiplayer with snapshot validation and error logging
  - `tests/run-tests.mjs` — automated self-checks for layout, ordering, validation, and timers
- **No silent failures**: Replaced empty `catch` blocks with `console.warn` diagnostics and added state validation on load and remote sync.

## Running Locally & Publishing Online

Because this project uses ES modules (`type="module"`), serve it over HTTP rather than double-clicking `index.html`:

- **Local test:** `npx serve .` or `python3 -m http.server 8000`, then open `http://localhost:8000`.
- **Publish online:** Push the folder to GitHub Pages, Netlify, or Cloudflare Pages as a static site (no build step required).

## Running Automated Self-Checks

```bash
node tests/run-tests.mjs
```
