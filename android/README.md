# Linkpearl (Android)

The phone app for Aethernet: store numbers, alerts and work order lookup. Kotlin, Jetpack Compose, Material 3, single `app` module.
Version 1.1.0 (versionCode 3), Nov 13, 2026: all five areas are built and merged: device sign-in (Onboarding), Home, Work orders (with
unlock of encrypted customer details), Alerts (feed, per-phone settings, background check, notifications) and Settings. Built since, not yet released
and needing the tracker Worker at 7b4ed92 or later to be deployed: closed work orders with parts and changes, Auto-Waymark (tags and follow-ups) in Work
orders, and the Retrace tab (see "Closed work orders, Auto-Waymark and Retrace" below). The app talks to the
tracker Worker (`tracker-worker/MOBILE-API*.md`); there is no other server.

## Build, test, screenshots

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools   # also ANDROID_SDK_ROOT; android/local.properties (untracked) has sdk.dir

cd ~/Scripts/ubif-aethernet-dev/android
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
./gradlew test               # unit tests + the screenshot tests as plain tests (no PNGs written)
./gradlew screenshots        # same tests, writes PNGs to android/screenshots/<feature>/<device>-<name>-<dark|light>.png
./gradlew verifyRoborazziDebug   # compare fresh renders with the committed PNGs (fails on a pixel change)
```

Everything runs on the JVM (Robolectric native graphics + Roborazzi); no device or emulator. Robolectric runs at SDK 35 because SDK 36+
needs JDK 21 and this Mac has JDK 17 (`app/src/test/resources/robolectric.properties`); the app itself compiles against API 37.

Release (R8 on, keep rules in `app/proguard-rules.pro`): signing is read from `~/.gradle/gradle.properties` or environment variables,
four names: `LINKPEARL_KEYSTORE_FILE`, `LINKPEARL_KEYSTORE_PASSWORD`, `LINKPEARL_KEY_ALIAS`, `LINKPEARL_KEY_PASSWORD`.
`./gradlew assembleRelease` (or `bundleRelease`) without them stops at configuration with a message naming the missing ones. No keystore or
secret is in the project (`*.jks`, `*.keystore` are ignored). `./gradlew :app:minifyReleaseWithR8` runs R8 without needing signing.

## Versions (all confirmed Nov 13, 2026; stable releases only)

| Component | Version | Confirmed at |
|---|---|---|
| Android Gradle Plugin | 9.5.1 | Google Maven `com/android/tools/build/gradle/maven-metadata.xml` (latest stable; 9.6 is alpha); AGP 9.5 release notes (developer.android.com/build/releases/agp-9-5-0-release-notes): Gradle 9.6+, JDK 17, build tools 36.0.0, max API 37 |
| Gradle | 9.9.1 | `services.gradle.org/versions/current` (wrapper pinned with its SHA-256); AGP 9.5 needs 9.6 or newer |
| Kotlin (+ Compose compiler plugin, serialization plugin) | 2.4.21 | Maven Central `kotlin-gradle-plugin` (2.5.0 is beta); AGP 9 has built-in Kotlin, so no `kotlin-android` plugin |
| compileSdk / targetSdk / minSdk | 37 / 37 / 31 | AGP 9.5 notes (max API 37); SDK repository lists `platforms;android-37.0`; minSdk 31 for hardware-backed Keystore ECDH |
| Compose BOM | 2026.09.00 (ui/foundation 1.12.1, material3 1.4.0, navigation-suite 1.4.0) | Google Maven `compose-bom` and its POM |
| material3-adaptive (adaptive, layout, navigation) | 1.3.0 | Google Maven (stable; 1.4.0 is alpha) |
| androidx.window | 1.5.1 | Google Maven |
| Activity Compose / Lifecycle / Navigation Compose | 1.13.0 / 2.11.0 / 2.10.2 | Google Maven |
| core-ktx / core-splashscreen | 1.19.1 / 1.2.0 | Google Maven |
| DataStore (preferences) | 1.3.0 | Google Maven |
| WorkManager | 2.12.0 | Google Maven |
| Biometric | 1.1.0 | Google Maven (1.4.0 is beta) |
| security-crypto | 1.1.0 | Google Maven |
| kotlinx-serialization-json / coroutines | 1.13.0 / 1.11.0 | Maven Central |
| OkHttp (HTTP client) | 5.5.1 | Maven Central |
| Roborazzi (JVM screenshots) | 1.79.0 | Maven Central + project release notes (no AGP/Kotlin matrix published; verified working with the above) |
| Robolectric / JUnit | 4.18 / 4.13.2 | Maven Central; Robolectric needs JDK 21 for SDK 36+, hence SDK 35 in tests |
| CameraX (camera2, lifecycle, view, mlkit-vision) / ML Kit barcode-scanning | 1.6.2 / 17.3.0 | Google Maven `maven-metadata.xml` (Nov 16, 2026; CameraX 1.7.0 is rc); barcode-scanning is the bundled model, no Play services download |

Paparazzi was not used (2.0 is alpha). The material3-adaptive-navigation-suite 1.4 API differs from older docs: `NavigationSuiteScaffold(navigationItems = {...})`
with `NavigationSuiteItem(...)` and a `navigationSuiteType` parameter.

## Architecture

```
app/src/main/kotlin/dev/aethernet/linkpearl/
  LinkpearlApp.kt, MainActivity.kt   application (builds the container); singleTask edge-to-edge activity (new deep links arrive through onNewIntent)
  core/design   theme, colours (dark + light), typography, icons (every icon of every feature), Components.kt, Charts.kt, Format.kt
  core/nav      Routes/TopLevel, AdaptiveState + HingeTwoPane, LpNavScaffold (bar/rail), LpListDetail, NavBadges, AppNavHost (the one NavHost)
  core/data     ApiClient (OkHttp), RealAuth (register, approve, sign out), DeviceIdentity (Keystore P-256), SessionStore (encrypted), StoreZone,
                HomeRepository (the Fake* classes for tests and screenshots are under app/src/test, same packages)
  core/lock     RealAppLock (system prompt, in-memory store keys, 30-minute idle and 60-second background re-lock), SealedBox crypto
  core/prefs    app preferences (appearance, notification-ask flag) on DataStore
  core/di       AppContainer (service locator), FeatureModule, Modules.kt (the one list of modules)
  feature/home, onboarding, workorders, retrace, alerts, settings   one package each; each registers its destinations through `*Graph()` and its services in its `*Module`
app/src/test/kotlin/dev/aethernet/linkpearl/
  testing/Screenshots.kt   shared harness (Device sizes, simulated vertical fold, tabletop posture, extra composition locals)
  core/..., feature/<x>/   unit tests next to the package; feature/<x>/screenshot/ the screenshot tests (output screenshots/<x>/)
  integration/             WholeAppIntegrationTest (opt-in, below)
tools/  local-server.mjs (the real Worker over HTTP on localhost), run-integration.sh, overview.py (contact sheet)
```

Navigation: one `NavHost` in `core/nav/AppNavHost.kt` with destinations `home`, `alerts`, `alerts/settings`, `workorders`, `workorders/{store}-{wo}`,
`retrace`, `retrace/item/{store}/{item}`, `retrace/label/{store}/{label}`, `trends/{store}`, `prices/{store}`, `alerts/digest/{id}` and `settings`; the bottom bar has five items (Home, Alerts, Work orders, Retrace, Settings). Alerts and Settings open each other's screens through that same NavController, so Back from a work order opened from Alerts returns to
Alerts, and Back from Alert settings returns to Alerts or Settings, whichever opened it. Detail destinations hide the bottom bar on phones (the rail stays on wide
screens). Notifications and `linkpearl://` links use the same routes (`linkpearl://workorders/914-7000001`); a link arriving while the app runs goes to the
running activity (launch mode singleTask, `onNewIntent`) and lands on top of the current back stack.

Portal links: `https://portal.ubreakifix.net/repair/workorder/<number>` (the shape `WoFmt.portalUrl` builds; a trailing slash, query or fragment is fine) opens in Linkpearl,
and so does sharing text that contains one (`ACTION_SEND` text/plain; a share without such a link just opens the app). `MainActivity` rewrites either intent to
`linkpearl://workorders/<number>` (`feature/workorders/PortalLink.kt`, in `onCreate` and `onNewIntent`), so it takes the same route as above: Work orders with that number searched, and
when the search finds exactly one work order its detail opens (slide-in panel on wide screens, full screen on phones). Onboarding and the lock are unchanged. The link filter has no
`autoVerify` (we do not control that domain): on the phone, turn it on by hand under Settings > Apps > Linkpearl > Open by default > Add link, then tick portal.ubreakifix.net.
"Open in Portal" (`openPortal`) always goes to a browser, never back to Linkpearl: it sends the link to the default browser found with an `http` probe (Linkpearl only claims `https`
Portal links), else a chooser with Linkpearl excluded.

Sign-in: Onboarding registers the phone (`POST /v1/agents/register`); the owner approves it on the admin site; the app polls `/v1/agents/me` and then holds
the store ids and the wrapped store keys. "Forget this phone" calls `POST /v1/agents/m/prefs/forget` first (best effort: offline or refused still
forgets locally), then wipes the token, state, device key, saved Home answers, alerts cursor and work, and locks. Every request carries `x-aethernet-key` and,
once registered, the Bearer token; the app also sends `x-linkpearl-version: 1.0.0+1` (name and code) so the server can read it later. The server's `MIN_APP`
(`tracker-worker/src/mobile-prefs.js`, answered by `GET /v1/agents/m/prefs` and `GET /v1/agents/m/update`) is code 1 / name 1.0.0; raise it only together with a breaking server change.
Below it, the app shows the blocking "Update needed" screen (`feature/update/UpdateGate`).

Times: Home reports the stores' time zone (`tz`); `StoreZone` keeps it with the session, and Work orders, Alerts and Settings format times in it (default
America/New_York until Home has answered once).

Lock: Settings' Lock/Unlock control, the Work orders header and the unlock overlay all drive the one `AppLock` (`RealAppLock`, platform BiometricPrompt with the
phone's screen lock as fallback), so they stay in step; forgetting the phone, a revoked registration or a change of approved stores locks it.

## Closed work orders, Auto-Waymark and Retrace

Server side: `tracker-worker/MOBILE-API-wo.md` (closed list, `parts`, `changes`, `tags`, `followUp`, `followups=1`, `followUps`) and `tracker-worker/MOBILE-API-retrace.md`
(tracker at 7b4ed92). The app was built and tested against those docs and the local copy of the real Worker; **the deployed tracker does not have them yet** (deploy
the Worker and apply `2026-11-13-mobile-wo-index.sql` first). Against an older tracker the app still works: rows get no tags or follow-ups, the Follow-ups chip is not
drawn (the list has no `followUps`), a closed work order's Parts and Changes cards show a dash, and a 400 for `state=closed` or a 404 from `/m/retrace/*` is the
generic "Couldn't load" with Retry (never a crash).

Screens (all stateless composables on plain UI data; screenshots in `screenshots/workorders` and `screenshots/retrace`):
- **Work orders** header: Open / Closed switch (`LpSegmented`) under the search. Open: lane chips plus **Follow-ups N** (right after All; filter `followups=1`; count and the
  server's "today" from `followUps`). Cards carry tag chips (`tags`: the list colour as a dot with the name; `color: null` is the outlined one-off style) and a follow-up marker
  (`followUp`: Ready for pickup / Callback, then Overdue / Today / the date, computed against `followUps.today`, else the detail's server time). Closed (`state=closed`, paged with
  `after`): number, closed date, device, program, outcome (`outcome`, else `closedReason`), sold value (`lastCartValue`), customer after unlock. Closed detail: Closed chip, Sold value,
  Status history, **Parts** (`parts.rows`: name, quantity, price, label; a dash when none; tapping a label opens its Retrace page), **Changes** (`changes`: status and next update only,
  old to new, status names and times; a dash when none). An open detail shows tags and a Follow-up line in the device card. The name search index still uses `state=recent` (7 days),
  never `state=closed`.
- **Retrace** (fifth tab): search (`q`: item number start, name, or a label), Items / Purchase orders, store pill (one store: the one chosen on Work orders if approved, else the
  first), "As of" (`asOf`, the last sweep), items (name, item number, last movement, Available, On hand), a label search shows the label jump results first. Item: count tiles per
  now-group (the API's `counts` added up by `group`), labels (`labels`, `labelsTotal`), recent movements. Label: item, status now, linked WO and PO, timeline (API order oldest first,
  shown newest first). Purchase orders: number, date, counterpart, status as given, `total` as money, "received of labels" (just "received" if `labels` were null). No staff names and no
  customer or device identifiers exist in these routes, so Retrace needs no FLAG_SECURE. Pages with the server's cursor.
- On unfolded widths the lists are two columns split on the fold and a detail is the shared slide-in panel (`core/nav/DetailPanel.kt`, also used by Work orders); on phones a detail is a
  full screen with Back.

Deep links (scheme only, no host): `linkpearl://retrace`, `linkpearl://retrace/item/{store}/{item}`, `linkpearl://retrace/label/{store}/{label}`. A work order reference inside Retrace (a label's
linked WO, a movement's WO) opens `workorders/{store}-{wo}`; a part's label in a closed work order opens `retrace/label/{store}/{label}`. Each of these is its own back-stack entry, so Back returns.

Routes used: `GET /v1/agents/m/wo` (`state=open|recent|closed`, `lane`, `followups=1`, `sort`, `limit`, `after`, `cards`), `/wo/find`, `/wo/<store>/<wo>`, `/retrace/items`,
`/retrace/item/<store>/<item>`, `/retrace/label/<store>/<label>`, `/retrace/pos`. Notes: the server sends tag colours as stored by Waymark (a name such as `orange`, or a CSS hex; the app
accepts both, unknown = grey), though the doc's examples show hex.

The integration test (`./tools/run-integration.sh`) seeds closed work orders, parts, changes, Waymark marks and Retrace rows straight into the local Worker's tables (`/__ctl/seed-more`) and walks the
closed list with paging, the closed detail, tags and follow-ups with the chip count and the filter, and all four Retrace routes (items, label jump, item, label, purchase orders, a 403 for another store, the
404 as the generic failure) through the real repositories and the Retrace view model. Not covered there: an older tracker (the local Worker is the new code; that case is unit-tested with canned 400 / 404
answers), item search paging beyond one page, and the UI itself.

## Trends and Prices

Two detail screens opened from Home with Home's store (`store` = an id or `all`; Prices takes the first approved store for All stores). **Trends**
(`feature/trends`, `GET /v1/agents/m/trends`, `tracker-worker/MOBILE-API-trends.md`): the "Trends ›" link on Home's sales card (the whole card is the button);
Week / Month / Year, store, a period pager (calendar periods, week = Sunday to Saturday; back sends the day before `from`, next stops at the current period),
Sales (running totals, current against the previous period, drag to read), By store (All stores), Sales per labor hour (Home's target rule), Cleaning rate and RFP total.
**Prices** (`feature/prices`, `GET /v1/agents/m/prices`, `tracker-worker/MOBILE-API-prices.md`): the tag button next to refresh; the device list is filtered on the
phone as you type, the chosen device is asked with its `key` (debounced), a Fold's two rows become two chips, the row text is the sheet column (`label`), a null price
shows the cell's own words when they say something, else a dash; Share sends plain text. Parsing is by hand in `PricesModels.kt` (every field optional).
Screenshots in `screenshots/trends` and `screenshots/prices`.

## Updates, widgets, Waymark edits, aging and the new alerts (1.2.0)

- **In-app updates** (`feature/update`, `GET /v1/agents/m/update` + `/update/apk`, `tracker-worker/MOBILE-API-update.md`): checked at most every 3 hours on resume and in the
  background alert check. Settings > About shows the new version with Update; the Settings tab gets a dot. Download to `cacheDir/update`, size and sha256 checked, then a
  PackageInstaller session (`REQUEST_INSTALL_PACKAGES`; the first time Android asks to allow installs from Linkpearl). Below the server's minimum: the blocking "Update needed" screen.
  Releases live in the R2 bucket `linkpearl-releases`; publish with `android/publish-release.sh <apk>` (`DRY_RUN=1` to print only) after `assembleRelease`.
- **Widgets** (`feature/widget`, Glance): "Linkpearl" (responsive: 2×2 grid down to the cover screen, full card from 320×200) and "Today's sales". They read the saved Home
  answer (encrypted), refresh every 30 minutes and on each Home fetch; reconfigure to pick a store or All stores; tap opens Home. Signing out clears them.
- **Waymark from the phone** (`feature/workorders/WoWaymarkEdit.kt`, `WoWaymarkSheets.kt`; `tracker-worker/MOBILE-API-waymark.md`): "+ Tag" and "Change" on an open work order's
  detail. Tags save on tap; follow-ups move later only (+1 / +3 / +7 days or a date) or are removed. Portal's device nickname follows at the next Aethernet scan.
- **Aging** (`feature/workorders/WoAging.kt`): Spread's limits (Waiting and Ready for pickup 7 days, every other status 3 days); "Old N" filter, an amber edge and "Old · 9d 3h".
- **Alerts** (`tracker-worker/MOBILE-API-alerts.md`): Morning digest (one per phone, its own screen `alerts/digest/{id}`), sales orders without a work order, Retrace coverage check.

## Pullbacks

`feature/pullbacks`, route `pullbacks` (`linkpearl://pullbacks`), opened from the barcode button in Retrace's header. The phone version of Aethernet's Elusive Jump
(`src/66-pullbacks.js`) and the scan_serials.py tool: open the PowerBI "Pullback Serials" export (.xlsx or .csv, through the system file picker), pick the store (the
phone's own stores first, the first one picked), then scan item by item, sorted by part type, then item and SKU. Camera scanning (CameraX + ML Kit; asks for the camera the first time;
a code equal to the expected serial wins, the same code is taken once per 1.5 s), or the keyboard button for typing or a keyboard-style Bluetooth scanner. Mismatch →
Accept anyway or Skip; Undo puts the last item back. Share results sends the script's "Scan Results" .xlsx (`Pullbacks.results`, same columns, fills and widths) through
a FileProvider (`cache/pullbacks/`). The phone has no Portal session, so nothing is marked from here: uploading that file on Aethernet's Pullbacks page marks every scanned
item in Portal. The run is kept in `files/pullbacks/` (the results file + where scanning was) and resumes from Start. The .xlsx reader/writer is our own
(`PullbackList.kt`, java.util.zip + regex XML; PowerBI's `x:` prefixed sheets included). Screenshots in `screenshots/pullbacks`.

## Morning check

`feature/morningcheck`, route `morningcheck` (`linkpearl://morningcheck`), opened from the sunrise button in Work orders' header. Walks the store's open work
orders one at a time over Linkshell (the browser's half is `src/68-morning-check.js`, which lists the `check.*` messages): pick the order (location, status, oldest),
Start asks the linked PC (it shows Allow there; a host link starts by itself), then Looks right, Skip or Edit per work order. Edit changes the location, status,
nickname or adds a note; the browser makes the Portal calls and answers per field, so a refused field shows Portal's own message. The statuses offered come from the
browser (proven moves only, never past Work in progress) and Location only shows once the browser turns bin changes on. Scanning a work order label (Code 128 only)
brings that order forward, marked Moved up; skipped ones are counted and can be checked at the end. `McSession` (MorningCheck.kt) is the pure walk;
`MorningCheckLink` keeps the check in progress across leaving the screen. Each work order's notes are asked of the browser when it comes up
(`check.notes`, the newest 20, newest two shown then All N notes). A Ready for pickup order whose service outcome is Incomplete shows a red
Incomplete chip here and in Work orders (`isIncomplete`, `Tone.Bad`). Screenshots in `screenshots/morningcheck`.

## Fold, hinge, posture

`AdaptiveProvider` (core/nav) turns material3-adaptive's `WindowAdaptiveInfo` (which reads Jetpack WindowManager's `FoldingFeature`) into
`AdaptiveState`: compact (< 600dp: bottom bar, one column) or two-pane with rail; the first vertical fold's bounds (any state, so a flat
unfolded Z Fold counts); and `isTabletop` / `tabletopFold` for half-opened with a horizontal fold (exposed for later; Home has no tabletop layout).
`HingeTwoPane` puts the pane boundary on the fold (first pane ends at the fold's left edge, second starts at its right edge, at least a 32dp gutter,
the fold's own width when larger; it measures its offset in the window so the rail does not skew it). `LpListDetail` uses
`calculatePaneScaffoldDirective(info, HingePolicy.AlwaysAvoid)` for the same effect in list-detail screens. No device numbers anywhere.

## Look and motion (Nov 2026 refresh)

All in `core/design` and `core/nav`; screens use these instead of their own surfaces.

- **Colours** (`Color.kt`): the old tokens plus `cardTop/cardBottom` (card gradient), `edge` (top-edge light), `shadow`, `heroA/B/C` and `glowWarm/Cool/Teal` (hero card), `peach` (top of the highlighted bar, end of chart lines), `washA/B` (page), `navGlass`, `navPillA/B`, `glass`, `bad/badBg` (red, `Tone.Bad`: Incomplete). Dark and light both defined.
- **Type** (`Type.kt`): Space Grotesk (`LpDisplay`, bundled in `res/font`, SIL OFL in `android/third-party-SpaceGrotesk-OFL.txt`) for figures and screen titles: `LpType.Hero` (56), `Big`, `Value`, `ValueMedium`, `Screen` (screen titles), `Title`, `Number` (work order numbers). Body text stays Roboto.
- **Surfaces**: `LpCard` (gradient, top edge, shadow; `onClick` adds a press scale), `Modifier.lpSurface(shape)` for custom cards, `LpHeroCard(shineKey = …)` (one per screen: drifting glows, a light sweep when `shineKey` changes), `Modifier.glass()` (search, store pill, filters), `Modifier.pageWash` (drawn by the scaffold), `StoreAvatar` + `storeColor(index)` (index in the approved store list), `Pearl`.
- **Figures**: `RollingFigure(text, style = LpType.Hero)` rolls each digit into place (from 0 when first shown, from the old digit on a refresh), "$"/"%" small and soft, fits its width; `BigValue` uses it.
- **Motion** (`Motion.kt`): `Modifier.enter(index)` (rise in, staggered), `Modifier.pressScale(interaction)`, `LpMotion` springs, `motionOn()` (false when the system animations are off, so everything is drawn at rest), `rememberHaptics()` (`tick`, `threshold`, `confirm`, `toggle`).
- **Charts** (`Charts.kt`): `BarChart` (grows in, today's bar gradient and glow), `LineChart` (draws in, fill, pulsing latest point), `TrendChart` (current vs previous period, drag to read a point), `Sparkline`, `ArcGauge`, `ProgressBar`, `SegmentBar`, `MarkerBar`; `rememberGrow(key)` for your own.
- **Controls**: `LpSegmented` (sliding thumb), `LpPullToRefresh` (the pearl; buzzes at the threshold and when the refresh lands), `PillButton` (gradient, press scale), `SwitchRow` (buzz on toggle).
- **Chrome** (`core/nav`): the floating pill nav (`LpNavScaffold`); scrolling screens add `LocalNavInset.current` to their bottom padding. Tabs slide toward the picked tab, details push from the right (`Transitions.kt`). `Modifier.sharedCard(key)` on a list card and on its detail's header (same key) grows the card into the detail inside `LpListDetail`.

## Rules for screens

No unnecessary text on screens (labels, values, units only); colour is never the only signal; "RFP total" for the dollar figure and "Ready for pickup" for counts;
"Portal" is a proper noun; null data is a dash, never 0; 48dp touch targets; TalkBack labels on icon buttons (`LpIconButton` requires one); every chart has a
content description; check font scale 1.3 (`shoot(fontScale = 1.3f)`). Shared components live in `core/design`; do not draw a second version of a chip or button.

## Writing a screenshot test (per feature)

```kotlin
@RunWith(RobolectricTestRunner::class)
class AlertsScreenshotTest {
    @get:Rule val rule = createComposeRule()
    @Test fun phoneDark() = rule.shoot("alerts", "list", Device.Phone, dark = true) { AlertsScreen() }
}
```
Options: `fontScale`, `tabletop` (half-opened Fold held like a laptop, horizontal fold; adds `-tabletop` to the file name), `providers` (extra composition locals). `Device` = Phone 412x915, PhoneTall, Cover 412x960, Inner 859x954 (flat vertical fold in the middle), InnerNoFold. Use `ParameterizedRobolectricTestRunner`
for device/theme matrices (see `HomeScreenshotTest`). Unit tests go beside the package under `app/src/test/kotlin/.../feature/<x>/`.

## Local server and the integration test

`tools/local-server.mjs` runs the REAL tracker Worker code (`tracker-worker/src`) over HTTP on localhost with a seeded local database (a throwaway directory
under `tracker-worker/`; nothing remote is touched, wrangler only runs its local proxy). `tools/run-integration.sh` starts it, runs the two opt-in JVM tests
(`LocalServerIntegrationTest`, `WholeAppIntegrationTest`) against it and stops it:

```sh
cd tracker-worker && npm ci          # once
cd ../android && ./tools/run-integration.sh      # needs JAVA_HOME / ANDROID_HOME as above
```
Both tests are skipped (pass) unless `LINKPEARL_LOCAL_SERVER` is set, so `./gradlew test` stays offline. The whole-app test walks register, approve, Home, the
work order list, a sealed detail whose card and snapshot are opened through the real `RealAppLock` and `SealedBox` with keys unwrapped by a software device key,
the server's alerts tick (one alert of each type), the background check with a recording notifier, the feed and read marks, quiet hours and a threshold change,
the prefs route, forget, and the 401 afterwards. The server's clock is moved (control route `/__ctl/clock`) so every rule can fire.

## Push (feature/push)

Linkshell requests from the PC (a message sent with `wake: true`, today "Scan with phone" in Pullbacks) reach the phone through Firebase Cloud Messaging:
the tracker Worker sends a data-only, high-priority ping `{ t: 'linkshell', link, kind, id }` (`tracker-worker/src/push.js`; no job data). With the app in the
background or closed, `LinkpearlMessagingService` posts a notification on the "Linkshell" channel that opens Linkshell; with it open, `PushBannerHost` shows a
banner at the top for 2.5 seconds and the Linkshell connection wakes. The FCM token goes to `POST /v1/agents/m/push` once per device and token.
Setup: the four `linkpearl.firebase.*` values in `gradle.properties` come from the Firebase project's `google-services.json` (`mobilesdk_app_id`, `current_key`,
`project_id`, `project_number`); `app/build.gradle.kts` turns them into Firebase's start-up resources (no google-services plugin). Empty values build an app without
push. The Worker needs the secret `FCM_SERVICE_ACCOUNT` (the service-account key JSON). iOS later: the same token route with `platform: 'ios'`; FCM forwards to APNs.

## Developer menu (feature/settings/DeveloperScreen.kt)

Tapping Settings > About > Version seven times adds a Developer row under About on that phone only (`AppPrefs.developer`, local DataStore; nothing
reaches the server or other phones). Settings > Developer holds per-phone switches: today "Allow screen capture", which stops `SecureWindow` from setting
FLAG_SECURE on the work order screens (`AppPrefs.allowCapture`, mirrored into `CapturePolicy` at start-up). "Hide developer menu" removes the row and turns
every switch back off. Add a setting as one more `AppPrefs` flow, one field in `DeveloperUi` and one row.

## Build and release

Debug: `./gradlew assembleDebug` (`app/build/outputs/apk/debug/app-debug.apk`). Release: R8 on, signed from `LINKPEARL_KEYSTORE_FILE`, `LINKPEARL_KEYSTORE_PASSWORD`,
`LINKPEARL_KEY_ALIAS`, `LINKPEARL_KEY_PASSWORD` (environment or `~/.gradle/gradle.properties`); create the keystore yourself once (`keytool -genkeypair ...`), keep it and its
passwords outside the repo, and use the same one for every update, otherwise Android refuses to install an update over the old app. `./gradlew assembleRelease`
without those properties stops with a message naming the missing ones. The server URL and public app key are Gradle properties `linkpearl.baseUrl` and `linkpearl.appKey`
(defaults in `app/build.gradle.kts`). Before the app works for real, the server side must be deployed (migrations `2026-11-13-mobile-devices.sql`, `2026-11-13-mobile-alerts.sql`,
`2026-11-13-mobile-wo-index.sql`, `2026-11-16-mobile-alerts-items.sql`, then the tracker Worker; see `tracker-worker/MOBILE-API.md` "Deploy order").

## Alert timing

How soon a new alert reaches the phone is set by Android, not by the app. The app polls `GET /v1/agents/m/alerts/new` from a unique 15-minute `PeriodicWorkRequest`
(network required, exponential backoff on transient failures, one cursor so a late run still gets everything since the last one). Verified against the official
Android documentation (Nov 13, 2026; nothing for Android 17 was found):

- 15 minutes is the minimum period and a floor, not a promise: periodic work is inexact, and it does not run until its constraints are met
  ([define work](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work),
  [PeriodicWorkRequest](https://developer.android.com/reference/androidx/work/PeriodicWorkRequest)).
- Doze (screen off, unplugged, still) suspends network and defers jobs to maintenance windows that become less frequent; the docs give no spacing
  ([Doze and App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby)).
- On battery, regular job time per standby bucket: Active 20 min per rolling hour (a limit new in Android 16; before it Active had none), Working set 10 min per 4 h, Frequent 10 min per
  12 h, Rare 10 min per 24 h with network disabled, Restricted once a day; the numbers are not guarantees and can change
  ([power details](https://developer.android.com/topic/performance/power/power-details), [App Standby Buckets](https://developer.android.com/topic/performance/appstandby)).
  Android 16 also tightens runtime quotas by bucket ([behavior changes](https://developer.android.com/about/versions/16/behavior-changes-all)). A 15-minute poll needs seconds, so quota is not the limit; the bucket and Doze are.
- Supportable improvements: use the app regularly (opening it or tapping its notification keeps it in Active or Working set; the docs say not to try to game the bucket); the owner
  setting Battery to Unrestricted (exempts it from Doze and Standby network limits and gives it generous job quota and no alarm limits; the in-app prompt `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`
  is restricted by Google Play policy for this kind of app, the docs say nothing about sideloaded apps, and the app does not use it). The user setting Restricted stops jobs entirely and, on Android 13+,
  boot completion is not delivered until the app is opened ([background optimization](https://developer.android.com/topic/performance/background-optimization)).
- Not suitable: expedited work (one-time work only, short tasks, quota-limited), exact alarms and foreground services for recurring background work
  ([persistent work](https://developer.android.com/develop/background-work/background-tasks/persistent),
  [alarms](https://developer.android.com/develop/background-work/services/alarms),
  [battery optimisation](https://developer.android.com/develop/background-work/background-tasks/optimize-battery)). The documented route to timely delivery is high-priority FCM, which alerts do not use (Linkshell requests do: see Push below).
- The docs do not cover manufacturer (for example Samsung) background limits beyond saying makers set their own criteria. WorkManager reschedules its work after reboot itself.
- Gaps in the docs: Doze window spacing, the flex-interval minimum value (docs say 15 minutes in one place), and the maximum backoff value.

What the app does is consistent with this (15-minute period, connected-network constraint, backoff on transient errors, scheduled on sign-in with `UPDATE` so
timing survives app updates, no foreground service or exact alarms), so no behaviour was changed. Expect alerts to arrive within roughly 15 to 60 minutes when the phone is in use and
later after long idle spells in Doze; the server keeps alerts in the feed and the poll hands over everything newer than the cursor, so a late run loses nothing, and a notification for an entry older
than 12 hours is skipped by design (it stays in the feed).

## Not verified without the owner's phone

Pullbacks: the camera scanning a real label (format, focus, light), the permission prompt, opening the export from Files/Drive/email, and the share sheet.

Added with closed work orders, Auto-Waymark and Retrace (also not verified on a phone): the five-item bottom bar at 412dp with TalkBack, a real tracker answering `state=closed`, `followups=1` and
`/m/retrace/*` (after the Worker deploy), Retrace deep links from outside the app, Back from a label opened from a part (Work orders detail to Retrace label and back), the Retrace store pill following the
store chosen on Work orders, long item names and 100-label items on the real fold, the Follow-ups chip and tag chips with the real Waymark colours, and the Open / Closed switch with the lock open (names on
closed cards come from the same sealed cards, `cards=1` on the closed list).

Real fold bounds and state reporting on a Galaxy Z Fold (including tabletop posture), window insets and system bars, the system splash and themed icon, the window
background colour at cold start, predictive back, TalkBack, the real font-scale setting, install and launch (no emulator or device was available), the notification
permission flow and the "Mark read" action, a notification tap and a Portal link or share opening the work order (cold start and while running; the "Open by default" step; "Open in Portal" going to the browser) with Back landing sensibly, the system biometric prompt and the
real Keystore-backed device key (ECDH with a hardware key, key invalidation on a new fingerprint), FLAG_SECURE hiding customer names in Recents, how often the 15-minute job really runs
on that phone with the screen off, and signing and installing the release APK.
