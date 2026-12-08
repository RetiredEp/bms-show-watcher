# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

One unpacked Chrome MV3 extension in `BMS-WATCHER/` (version 1.0.0). It polls BookMyShow cinema listings, one tracker per cinema and date, and pushes changes to ntfy.sh queues. Plain JavaScript, no build step, no package manager, no tests, no linter. It replaced the earlier two-folder 0.2.0 layout (`ALLU-WATCHER/`, `PRASADS-WATCHER/`), which is still in git history.

## Development workflow

- **Run:** `chrome://extensions` → Developer mode → Load unpacked → pick `BMS-WATCHER`. After any edit, click Reload on the extension. The popup's "Check all now" triggers an immediate pass.
- **Config:** there is no `config.js`. Trackers and queues live in `chrome.storage.local` under `config` and are edited on the options page. Export and Import there produce `bms-watcher-settings.json`, which holds private topic names and is git-ignored. Never commit it.
- **Debug:** open the service worker console and run `await chrome.storage.local.get(["tstate","delivery","outbox"])`.
- **Syntax check without Chrome:** `node --check BMS-WATCHER/lib.js` (and the other `.js` files). `lib.js` and `routing.js` use no Chrome APIs and can be exercised in Node directly.
- **Version:** bump `version` in `manifest.json` and the version line at the top of `BMS-WATCHER/README.txt` together.

## Architecture

The service worker (`background.js`) loads `importScripts("lib.js", "routing.js", "extract.js")`. The popup and options pages load `lib.js` and `routing.js` as plain scripts.

- **`background.js`**: orchestration. A one-minute alarm (`bms-tick`) runs `tick()`, which asks `HUB.dueTrackers` which trackers are due, opens each tracker's URL in a background tab, repeatedly injects `extractShows` via `chrome.scripting.executeScript` until the reads settle (36s deadline), closes the tab, then `record()` diffs and enqueues messages. Saving settings fires a `bms-soon` alarm so new trackers are read straight away. All storage read-modify-write work goes through `serialize()`. Runtime messages: `checkNow` and `test`.
- **`extract.js`**: `extractShows(targetUrl)` runs inside the page's isolated world, so it must be fully self-contained (no references to `BMS`, `HUB`, or anything outside the function body). It returns `{status, reason, url, shows?, source?}` and is deliberately conservative: any ambiguity returns `INCOMPLETE` rather than a partial list. Statuses seen by the rest of the code: `VERIFIED`, `INCOMPLETE`, `BLOCKED`, `NOT_OPEN`, `WRONG_PAGE`, plus `ERROR` (the check threw) and `CANCELLED` (the watch tab was closed mid-check) from the worker.
- **`lib.js`**: the `BMS` module. Pure snapshot comparison (`reconcile`) and ntfy message formatting. No Chrome APIs.
- **`routing.js`**: the `HUB` module (`root.HUB`). Trackers, queues, routing by category, expiry, due-time scheduling, config normalisation and health digests. Pure logic, no Chrome APIs. Queue categories: `new`, `changes`, `baseline`, `health`.
- **`options.html` / `options.js` / `ui.css`**: settings page (trackers, queues, invites, export and import).
- **`popup.html` / `popup.js`**: toolbar popup with status per tracker and "Check all now".

### State model (`chrome.storage.local`)

- `config`: trackers and queues, normalised by `HUB.normalizeConfig`.
- `tstate`: per-tracker snapshot `{schema:3, url, shows, bad, lastGood, sawClosed, alerted, nextDue, attempt}`. A change of tracker URL or schema resets it and produces a fresh baseline. Bump `schema` if the show identity or shape changes incompatibly.
- `qstate`: per-queue state (expiry and goodbye bookkeeping), managed by `HUB.housekeeping`.
- `outbox`: pending ntfy messages. `flushPhone()` sends at most 12 per invocation with exponential backoff (honouring `Retry-After`) tracked in `delivery` and a `bms-ntfy-retry` alarm.
- `beat`: time of the last health digest.

### Reconciliation rules (`BMS.reconcile`)

- Shows are matched first by session ID, then by `sameSlot` (event + time + tag + screen) for ID-less rows. Missing fields are inherited from the previous snapshot.
- Removals require two consecutive verified checks: the first absence keeps the show, the second reports "Removed".
- Non-verified reads never touch `shows`; they only increment `bad`.
- Urgent priority is only for Added, Reopened or Bookable shows with a bookable status whose start time (IST) is in the future. Tracker keywords filter reports, not tracking.
