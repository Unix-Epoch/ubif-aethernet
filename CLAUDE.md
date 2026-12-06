# Aethernet (ubif-portal-tools)

Aethernet is a Tampermonkey userscript of "shards" (features named after FFXIV actions) for uBreakiFix's NextGen Portal, bundled from `src/*.js` by `build.py`. "Portal" is a proper noun: write "Portal", never "the portal". History and design decisions live in the vault: `~/Documents/Claude Vault/Work/Projects/` (index `Aethernet.md`, one note per shard in `Work/Projects/Aethernet/`). Read the relevant note before big changes.

## Map (src/, bundled in filename order)
- `00-core.js` shared core (see helpers below)
- `01-access.js` store access check (admin-panel Stores list); `01b-login.js` Glamour on the login page
- `02-status.js` live notices from status.json; `05-settings.js` Settings card + avatar-menu item; `06-feedback.js` feedback, usage, admin inbox
- `10-cleaning-rate.js` Divination (`cleaningRate`): live cleaning rate badge
- `15-wo-cleanings.js` Esuna (`woCleanings`): cleanings pill on a work order
- `17-text-notes.js` Recitation (`textNotes`): sent text becomes a WO note
- `20-auto-close.js` Swiftcast (`autoClose`): one-click cleaning auto-close
- `22-checkin-drafts.js` Return (`checkinDrafts`): intake notes sealed in the browser (key only on the label, AER + arrival + K + secret; Worker `/return`, deleted at check-in or after 3 days), the notes box/panel with Fill, and the Asurion Mobility cleanings question on the arrival's Check-in (dev-only)
- `23-price-sheet.js` Price sheet shared by Provoke/Reassemble (not a shard)
- `24-provoke.js` Provoke (`leadReplies`): lead replies
- `27-tracker.js` WO tracker collection (not a shard)
- `30-galaxy.js` Macrocosmos (`galaxy`): Galaxy Diagnostics exception
- `40-print-labels.js` Quick Synthesis (`printLabels`); `45-buybacks.js` Bountiful Yield (`buybacks`): add-all on buyback/RMA popouts, and Scan with phone over Linkshell (B- labels; `AE.buybacks.addAndScan`), and Import pullbacks in the RMA order's Add RMA parts popout (adds a finished Elusive Jump run's marked parts with their rows' +, then scans them, `AE.buybacks.scanRma`; `AE.pullbacks.lastRun`). Tests: `node test-client/buybacks.mjs`
- `50-glamour.js` Glamour (`glamour`): appearance; `55-waymark.js` Waymark (`waymark`); `57-row-colors.js` Rainbow Drip (`rowColors`)
- `58-fixes.js` Master's Mend (`fixes`): Portal fixes, bulletins
- `59-spread.js` Spread (`spread`): Board (Kanban) view of the Work orders list, read-only (dev-only: `DEV_ONLY_FILES` in `build.py`, `AE_DEV` guards in `00-core.js`/`05-settings.js`); `sandbox/seed_board.py` seeds fake open work orders for it
- `61-teams-schedule.js` Import from Teams (`AE.teamsSchedule`, mounted by Tactician): button next to Portal's "copy week before" on My Store's weekly schedule; sets Portal's schedule to a Teams Shifts schedule export (.xlsx, read with `AE.pullbacks.readXlsx(buf, sheet)`), people matched by name and kept per store in this browser by work email (dev-only: `DEV_ONLY_FILES`). Tests: `node test-client/teams-schedule.mjs`
- `60-count-check.js` Lay of the Land (`countCheck`), with Scan with phone over Linkshell (announces the phone's scans to Portal as its scanner detection does, the window "scanDetected" event via `AE.portal('scan')`; sends the phone Lay of the Land; each item's device is read from its name by `deviceOf` for sort by device on both apps, Linkpearl's lists in `feature/counts/LandView.kt`). Tests: `node test-client/count-scan.mjs`; `62-tactician.js` Tactician (`timeSheet`); `63-reassemble.js` Reassemble (`reassemble`): price estimates; `64-decipher.js` Decipher (`decipher`): IMEI to model; `66-pullbacks.js` Elusive Jump (`pullbacks`): pullback scanning, marks parts in Portal, results .xlsx (dev-only: `DEV_ONLY_FILES`; Linkpearl's `feature/pullbacks` scans on the phone and hands its results file here). Tests: `node test-client/pullbacks.mjs`
- `67-linkshell.js` Linkshell (`linkshell`): links this browser to one Linkpearl phone (QR pairing, link in GM storage, sealed messages over the tracker Worker's relay, `tracker-worker/src/linkshell.js`); `AE.linkshell.send/on` for other shards, used by Elusive Jump's "Scan with phone"; `send(kind, body, { wake: true })` also pushes the phone through FCM (`tracker-worker/src/push.js`) (dev-only: `DEV_ONLY_FILES`). Tests: `node test-client/linkshell.mjs`
- `68-morning-check.js` Morning check (`AE.morningCheck`, not a shard): reads a work order and changes its status, bin, device nickname, or adds a note, for Linkpearl's morning check; which calls are proven and which are guesses is listed at its top; dev tools → Morning check tests runs each on the open WO (dev-only: `DEV_ONLY_FILES`). Tests: `node test-client/morning-check.mjs`
- `src/dev/90-devtools.js` dev-channel tools tab
- `worker/` Aethernet API Worker (Cloudflare, D1; `--env dev` is the dev Worker); `tracker-worker/` WO tracker Worker (src, test, migrations); `admin-worker/` admin site (Stores, inbox, tracker UI); `mcp-worker/` the Aethernet connector at mcp.aethersp.here: a read-only MCP server for AI clients (OAuth with Cloudflare Access on `/authorize`, people from the admin site's access list, tools wrapping the phone API's routes, owner-only SQL over the `mcp_*` views; work order notes in `src/notes.js`: the connector is the tracker connected program "AI connector" (kind `ai`, key in the secret `AI_KEY` from `scripts/new-key.mjs`, approved per store on the admin site), IMEIs/serials/card numbers masked, for people with sealed-details access; tests in `tracker-worker/test/mcp.test.mjs`); `links-worker/` install/update links on aethersp.here (`/aen/install`, `/aen/early`, private `/oracle/dev/<key>`), passing through each channel's Gist. Custom domains: `api.` Waymark, `tracker.` tracker + Linkshell, `admin.` admin site; the workers.dev addresses stay live for older builds
- `sheets/` `sync_sheets.py` pushes the store's Price sheet to the Worker (launchd plist)
- `sandbox/` Portal's real app on fake data (`server.py`, `api.py`, `capture.py`, `shot.py`; see its README); `.cache/` is git-ignored
- `assets/icons/` one JPG per shard (`<id>.jpg`) plus settings/info/feedback; `assets/ui/` UI art
- `legacy/` the old standalone userscripts, kept for reference
- `build.py` bundler/publisher; `patch-notes.json` public patch notes; `status.json`, `status-dev.json`, `status-demo.json` live notices per channel (edit via `build.py --status ...`)

## Core helpers (`src/00-core.js`)
Find code with the grep patterns below; never rely on remembered line numbers.

Flags `AE_DEV` `grep -n 'const AE_DEV = __DEV__;' src/00-core.js`, `AE_DEMO` `grep -n '// AE_DEMO (used bare, never declared)' src/00-core.js` (bare, swapped by build.py), `AE_SANDBOX` `grep -n 'const AE_SANDBOX =' src/00-core.js`, `AE_ON_PORTAL` `grep -n 'const AE_ON_PORTAL =' src/00-core.js`. `settings` `grep -n 'const settings = merge(DEFAULTS, stored);' src/00-core.js` (persisted via GM storage; `AE.saveSettings`). `api(method, path, body, opts)` `grep -n 'async function api(method, path, body, opts' src/00-core.js` Portal fetch. `AE.portal(op, args)` `grep -n 'function portal(op, args)' src/00-core.js` reads Portal's React state. `AE.data` `grep -n 'const data = (() => {' src/00-core.js` work-order/arrival/device queries. `AE.track(feature)` `grep -n 'function track(feature)' src/00-core.js` usage counts. `AE.shard(def)` `grep -n 'function shard(def)' src/00-core.js` registers `{id, name, ...}`. `AE.onDom(fn)` `grep -n 'function onDom(fn)' src/00-core.js` re-run on DOM changes. `AE.ymd(date)` `grep -n 'const ymd = (d) =>' src/00-core.js` local YYYY-MM-DD (use it, don't rebuild it in a shard). `AE.every(ms, fn, opts)` `grep -n 'function every(ms, fn' src/00-core.js` a loop that skips hidden tabs and runs once when the tab shows again (`{ background: true }` keeps it running). Exported list `grep -n 'settings, saveSettings, DEFAULTS, merge' src/00-core.js`. `AE.bugLink`/`AE.bugLinkEl` are defined in `06-feedback.js` `grep -n 'AE.bugLink = (label, context)' src/06-feedback.js`.

## Commands
- `python3 build.py --dev` builds `dist-dev/` and publishes to the dev Gist. Plain `python3 build.py` builds `dist/` only.
- `--release` publishes the public build; `--status ...` posts/updates/clears the live banner and kill switch (`--status-update/-fixed/-clear/-show`, `--bulletin-*`); `--demo` publishes the cut-down demo from the `demo` branch. Usage text is at the top of `build.py`.
- Worker deploy (dev only): `cd worker && npx wrangler deploy --env dev`. The dev Worker shares the D1 database with the public one.
- Sandbox: `python3 sandbox/server.py` then http://localhost:8790 (dev build only).
- Screenshots/tests: `~/Scripts/ubif-daily-sales/.venv/bin/python sandbox/shot.py /arrivals out.png`, or import `sandbox/shot.py` (`portal_page`, `shot`, `open_menu`, `inject_html`). Needs the sandbox up and `dist-dev/` built. Output goes in `sandbox/shots/` (ignored). Use that venv python: it has Playwright, system python does not.
- Tests: `cd tracker-worker && npm test` (`node --test`, one named test per section).
- Checks on GitHub (`.github/workflows/checks.yml`): every pull request and every push to `dev`, `main` and `release-*` runs the client tests, the build guard tests (`python3 -m unittest test-build/test_build.py`), the Aethernet Worker test, the tracker Worker tests and Linkpearl's unit tests (`./gradlew testDebugUnitTest`). Nothing is published or deployed from there.
- Client tests (core `AE.api`/`AE.shape`/`AE.health` breaker, background-loop gates, Retrace collector, tracker, Waymark, Assize, the shards' Portal readers): `node test-client/run.mjs` (or `cd test-client && npm test`); the tests are in `test-client/suite/*.mjs` (one file per area, `common.mjs` holds `t()`, fixtures and stubs), loaded in order by `run.mjs`. Loads `src/*.js` in a Node vm with stubbed browser globals (`test-client/harness.mjs`: every request recorded as sent, `timers: 'fake'` virtual clock for loops; `runShard(env, id)` runs a shard's `run()` and returns the `_test` object it sets there, which is how a test reaches a function inside a shard: add to `_test`, never cut code out of the source text); fixtures come from `tracker-worker/test/fixtures/retrace/` and `test-client/fixtures/` (`wo-template.json`: `sandbox/capture.py`'s scrubbed work order with its ids renumbered, so the suite runs on any clone). Run it after touching `00-core.js` or any shard's Portal reads. `node test-client/mutate.mjs` (~10 min) breaks each guard in a scratch copy and requires the suite to fail; add a mutation with every new guard.
- Portal answers are never guessed: a guard may only assert keys proven by a captured fixture or by code already reading them in production (`AE.shape` in `00-core.js`).

## Rules
- New features go to `dev` plus `build.py --dev`. Never touch `main` or release branches, never deploy the public Worker, and never run `--release`, `--status` or `--demo` unless explicitly asked.
- D1 changes are additive only.
- Every "report a bug" link uses `AE.bugLink` / `AE.bugLinkEl`.
- Visible changes get a Portal-look mockup with fake data, approved before building.
- Patch notes are only written when asked.
- Never put real customer data in commits, logs or screenshots.
- Don't attribute decisions to Garrett or quote him in docs, comments or commits. State the decision plainly; his name only where needed (accounts, named lists, credit).
- Commits end with a `Co-Authored-By:` line for the model that made them.
- Token economy: grep and read line ranges, never whole large files, and never read `sandbox/.cache/`.
