# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Two unpacked Chrome MV3 extensions (`ALLU-WATCHER/`, `PRASADS-WATCHER/`) that each poll one BookMyShow cinema listing for a single date and push changes to a phone via ntfy.sh. Plain JavaScript, no build step, no package manager, no tests, no linter.

## Development workflow

- **Run:** `chrome://extensions` → Developer mode → Load unpacked → pick a cinema folder. After any edit, click Reload on the extension. Clicking the toolbar icon triggers an immediate check.
- **Config:** copy `config.example.js` to `config.js` in each folder (gitignored). `config.js` defines a global `CONFIG` and must exist or the service worker fails at `importScripts`.
- **Debug:** open the extension's service worker console and run
  `const {debug, delivery, outbox = []} = await chrome.storage.local.get(["debug","delivery","outbox"]); console.log({debug, delivery, pendingPhone:outbox.length})`
- **Syntax check without Chrome:** `node --check ALLU-WATCHER/lib.js` (etc.). `lib.js` has no Chrome API usage and can be exercised in Node directly.

## The two folders must stay in sync

`background.js`, `extract.js`, `lib.js` and `README.txt` are byte-identical between the two folders. Only `config.example.js` (`CINEMA`, `TARGET_URL`) and `manifest.json` (`name`, `action.default_title`) differ. Apply every code change to both folders, and verify with `diff -r ALLU-WATCHER PRASADS-WATCHER`. Bump `version` in both manifests and the version line in both `README.txt` files together.

## Architecture

Three scripts loaded by the service worker via `importScripts("config.js", "lib.js", "extract.js")`:

- **`background.js`** — orchestration. A periodic alarm (`bms-watch`) opens `TARGET_URL` in a background tab, repeatedly injects `extractShows` via `chrome.scripting.executeScript` until two consecutive VERIFIED reads produce the same `BMS.signature` (settled page, 36s deadline), closes the tab, then `record()` diffs and enqueues messages. All work is funneled through `serialize()` so checks, alarm setup, and phone flushes never interleave.
- **`extract.js`** — `extractShows(targetUrl)` runs **inside the page's isolated world**, so it must be fully self-contained (no references to `BMS`, `CONFIG`, or anything outside the function body). Returns `{status, reason, url, shows?, source?}` where status is `VERIFIED | INCOMPLETE | BLOCKED | NOT_OPEN | WRONG_PAGE`. It is deliberately conservative: any ambiguity returns `INCOMPLETE` rather than a partial list. When `window.__INITIAL_STATE__` venue data is present (`venueShowtimesFunctionalApi.queries["getShowtimesByVenue-<VENUE>-<YYYYMMDD>"]`), every embedded session must match a rendered booking control (by event code + time + tag) and counts must agree; otherwise it falls back to parsing booking controls alone.
- **`lib.js`** — the `BMS` module: pure snapshot comparison (`reconcile`) and ntfy message formatting (`movieMessages`). No Chrome APIs.

### State model (`chrome.storage.local`)

- `st` — snapshot `{schema:2, url, shows, bad, beat, lastGood, attempt}`. A change of `TARGET_URL` or schema resets it and produces a fresh baseline ("Current" messages). Bump `schema` if the show identity/shape changes incompatibly.
- `outbox` — pending ntfy messages, written atomically with `st` so notifications survive worker restarts. `flushPhone()` sends at most 12 per invocation, with exponential backoff (honoring `Retry-After`) tracked in `delivery` and a `bms-ntfy-retry` alarm.
- `debug` — last attempt summary, for diagnostics.

### Reconciliation rules (`BMS.reconcile`)

- Shows are matched first by session ID (`sid`), then by `sameSlot` (event + time + tag + screen) for ID-less rows. Missing fields are inherited from the previous snapshot.
- Removals require two consecutive verified checks: first absence sets `missing:1` and keeps the show; second absence reports "Removed".
- Non-verified reads never touch `st.shows`; they only increment `bad` (health alerts on 1st, every 12th, or manual).
- Priority 5 ("urgent") is only for Added/Reopened/Bookable shows with a bookable status whose start time (IST) is in the future. `WATCH_KEYWORDS` filters reports, not tracking.
