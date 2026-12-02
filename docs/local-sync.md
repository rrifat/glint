# Glint local sync on macOS

Glint 0.7.0 shares highlights, notes, colours, colour names and deletions between supported browsers in the same macOS user account. **Glint for Mac** sets up browser connections without Terminal commands or pasted extension IDs. Apple Notes text export and Markdown/JSON transfer remain available. No cloud service, network listener, login item or continuously running helper is installed.

## Set up

1. Export a Glint JSON backup from each browser before the first merge. Keep both backups until you have reviewed any preserved conflicting versions.
2. Install or update the Glint extension in each browser. Preserve the existing extension and its data when updating a preview; reload existing web pages afterward.
3. Download `glint-0.7.0-macos-universal-preview.zip`, extract it, move **Glint for Mac.app** to Applications, and open it. This preview has not been notarized and is not ready for unrestricted public distribution. It includes both Apple Silicon and Intel binaries; no Node.js, Python or Xcode is needed on the user's Mac.
4. Click **Set up browsers**. Setup installs the helper and registers all configured standard browser locations, including browsers installed later. It preserves the existing shared database and its configuration.
5. In each browser choose **Glint → Sync on this Mac → Connect this browser**. Firefox/Zen asks for native messaging access at this step; Chromium browsers grant it when Glint is installed or updated. Connection is explicit; setup does not connect browser profiles or merge their data on its own.
6. Keep the sync page visible until **Shared successfully** appears. It automatically continues the first merge across bounded exchanges. Closing or hiding it stops that continuation; subsequent browser activity or **Sync now** resumes saved work. Review **Preserved conflicting versions** before deleting your backups.

To repair a connection or update the helper, open the latest **Glint for Mac** and run setup again. The extension's **Open Glint for Mac** link opens the setup window after the app has been opened once; it does not silently install anything. Links cannot supply paths, authorize extension IDs or perform installation. If no app is installed, use the release download. Public builds show **Get Glint for Mac** using the configured HTTPS download URL.

Supported setup locations are Chrome, Chromium, Brave, Microsoft Edge, Vivaldi, Helium and Firefox/Zen. These refer to standard stable-channel installations. Safari, Windows/Linux, custom Chromium `--user-data-dir` locations and additional browser channels are outside this installer. Registration coverage does not imply installed-browser acceptance: see the verification notes below.

From this source checkout, the equivalent developer commands are:

```sh
npm run build
npm run build:native
node scripts/install-native.js --dry-run
node scripts/install-native.js
```

The preview authorizes the existing development Glint ID recorded in `config/release.json`. An unpacked extension loaded from a different path can have a different ID; developers can explicitly add it using `node scripts/install-native.js --chromium-id=YOUR_ID`. This override is unavailable in a public setup app. Public releases use the configured store identities, so users do not enter IDs. See [public release preparation](public-release.md).

The command-line Swift compiler is needed only to build the helper. Full Xcode is not required. The build handles an identical obsolete Swift module-map left by some Command Line Tools upgrades using a compiler-only virtual overlay; it does not modify Apple’s files.

`npm run build:native` also generates a local `compile_commands.json` for SourceKit. It lists both `SetupCore.swift` and `GlintSetup.swift` in the same compiler invocation so the editor can resolve `GlintInstaller`. Run the native build before opening the Swift files, then restart the editor's Swift language server. The generated database is ignored by Git because it contains machine-specific compiler and SDK paths. If the editor still checks files individually, set `"defaultWorkspaceType": "compilationDatabase"` in `.sourcekit-lsp/config.json` and restart the language server.

If SourceKit reports that CryptoKit's SDK is unsupported while `npm run build:native` succeeds, check the underlying diagnostics for a duplicate `SwiftBridging` module. The generated compilation database carries the build's overlay on affected installations. For files outside that database, a local `.sourcekit-lsp/config.json` can set `fallbackBuildSystem.swiftCompilerFlags` to `["-vfsoverlay", "/absolute/path/to/glint/build/swift-overlay.json", "-module-cache-path", "/absolute/path/to/glint/build/swift-cache"]`, replacing the paths with this checkout's paths. This machine-specific config is ignored by Git; regenerate the build files after cleaning `build/`, and remove the fallback overlay setting once the Command Line Tools installation is repaired.

## What is installed

- Executable: `~/Library/Application Support/Glint/glint-sync`
- Configuration: `~/Library/Application Support/Glint/config.json`
- Shared SQLite database, created on first connection: `~/Library/Application Support/Glint/highlights.sqlite`
- Firefox/Zen registration: `~/Library/Application Support/Mozilla/NativeMessagingHosts/com.glint.sync.json`
- Chromium registrations: the same filename under `NativeMessagingHosts/` in `Google/Chrome`, `Chromium`, `BraveSoftware/Brave-Browser`, `Microsoft Edge`, `Vivaldi` and `net.imput.helium`, beneath `~/Library/Application Support/`.
- Setup version: `~/Library/Application Support/Glint/installation.json`.

Setup validates existing files before writing. It refuses unrelated or malformed registrations and symbolic links at its output files/directories, replaces its files atomically, preserves previously authorized Glint IDs, and leaves existing database/configuration bytes untouched. Filesystem failures can leave some registrations installed; rerunning setup safely finishes the repair. It does not open or alter the SQLite database during installation. The helper uses system Swift/Foundation and SQLite libraries. Library contents are plaintext local data restricted by filesystem permissions to your macOS account, not a separately encrypted vault.

## Behaviour and failure recovery

Glint saves a change and its outgoing record in the originating browser’s local storage. It attempts an exchange after a save, note/colour edit, deletion, JSON import or manual recovery. It also exchanges on browser startup, window focus, tab activation and opening Glint’s panel. Simultaneous triggers share one in-flight exchange per browser. There is no periodic polling and no network traffic for sync.

The browser starts a short-lived helper through native messaging. SQLite coordinates concurrent helper instances. Each request commits before acknowledgement; unique operation IDs make retries safe if the response is lost. Browser-local cursors and pending records survive background-worker and browser restarts. Incoming annotations update the existing local storage and restoration engine, never application text nodes.

**Shared successfully** appears only after the current exchange has completed without pending work or an error. If Zen closes before SQLite receives a change, Helium cannot retrieve it. Reopen Zen, fix the helper error if necessary, and use **Sync now**. If SQLite committed the change before Zen closed, Helium can retrieve it even while Zen remains closed.

**Pause sharing** stops further exchanges but keeps recording edits locally. A request already in flight may finish. Resume to send pending work. Do not uninstall the originating extension or clear its storage while changes are pending.

If Helium shows **Glint could not complete this request** after updating files, its old background worker may still be loaded. Open `chrome://extensions`, locate the existing Glint installation, and click its circular **Reload** button. Close the old sync tab and reopen **Sync on this Mac** from Glint. Replacing files alone does not reload an already installed extension. Do not remove/reinstall Glint to solve this, as removal can discard local data.

If Helium shows **`runtime.sendNativeMessage is not a function`**, update Glint from the rebuilt Chromium extension, accept the native messaging permission if Helium asks, and reload the existing extension at `chrome://extensions`. Close the old sync tab and reopen it from Glint. The Chromium build now declares this permission at install time so its background worker can use the API. Keep the same installed extension ID to retain browser-local highlights.

The service does not promise instant updates in an untouched background window. A visible sync page continues reported pending work automatically, without idle polling; errors or repeated lack of progress stop continuation. Otherwise a large exchange resumes on the next qualifying event or **Sync now**. Saved custom colours now merge across connected browsers, including colours with no remaining highlight, and explicit palette deletions propagate. Both extensions and Glint for Mac must be updated together; an older helper keeps palette work pending locally with an update message. Once palette data reaches the shared database, older helpers and extensions refuse it rather than silently omitting colours. Automatically refreshed page titles and URLs stay local to avoid unnecessary writes and navigation feedback loops.

## Merging and conflicts

- Existing records are identified by conversation plus highlight ID. Unique IDs merge; identical copies do not become duplicate highlights.
- Independent note and colour edits merge. If different browsers change the same field from an older revision, the current shared field remains and the incoming full version is archived for review. Changes from one browser retain their outgoing order. Wall-clock timestamps do not decide conflicts.
- Initial same-ID records with differing content are archived rather than silently discarded. The first shared record remains the active version.
- Deletion wins over stale edits or old backup imports. The incoming version remains available in conflict review; it is not silently restored to the page. Deletion concurrent with a newer shared version also archives that version.
- **Restore as a new highlight** explicitly creates an independent ID. Preserved versions remain in the archive, so its count is an archive count, not an unresolved-task count.
- Deletion markers and processed operation IDs are retained on disk so old browsers cannot resurrect deleted records. There is no automatic history compaction in this release.

## Bounds and compatibility

The helper accepts at most 25 outgoing operations per request, at most 512 KiB of request data, and sends at most five records per response. Glint batches requests below 400 KiB. A highlight is limited to 96 KiB for sync; connecting an existing larger record reports an error without removing it. With sync enabled, edits exceeding that limit are rejected visibly. Normal manual backup import retains its existing separate limits.

One background run performs at most 40 exchanges and starts no additional exchange after eight seconds. A visible sync page can request further bounded runs while work remains, yielding between runs. Hiding/closing the page or pausing stops that continuation after the current run. One helper process has a 15-second watchdog; SQLite lock waits are limited to two seconds. There is no shutdown flush or indefinite retry loop. The helper’s SQLite page-cache budget is 1 MiB, which is **not** a total-process RAM guarantee.

Bootstrap reads existing conversations one at a time. Ordinary sync never reads the full library with `storage.local.get(null)`. Browser conversation arrays and the pending-ID index can still grow with library size; incoming/outgoing annotation batches are bounded, but total browser memory is not guaranteed constant. Existing content-script observer/index performance work is independent of this change.

Local sync requires `storage.getKeys`: Chromium 130+ or Firefox 131+ (Glint itself requires Firefox 140+). Older Chromium versions can use the existing local highlighting/export features. The setup app registers the browsers listed above. Browser-specific acceptance is recorded separately from installer tests.

The helper and extension use protocol version 1. Glint 0.6.0 additionally advertises annotation schema 3, preserving document source identity and explicit conversation scope. The first exchange containing these records atomically advances the database compatibility marker from schema 1 to at least 2 (the tables and existing records remain intact). Saved-colour exchange advances the marker to 3. Older helpers reject upgraded schemas; older extension clients are rejected by the new helper before reading or mutating a schema they cannot handle. Update all connected extensions and Glint for Mac before sharing these records. Unsupported helpers leave new outgoing work pending locally with an update instruction. Do not downgrade the helper or erase the database to bypass this check. Source relinking queues a replacement ID plus deletion of the old ID in one browser storage write; normal deletion markers protect against delayed edits resurrecting the old record. Unknown protocol/database schema versions fail visibly. A replaced database identity or a revision that goes backwards pauses progress with an error instead of automatically repopulating a possibly restored database. Preserve browser exports and review recovery before replacing the shared database. Old Glint releases do not queue new edits; keep all connected installations updated when sharing source-bound highlights and saved palettes.

## Backup, removal and verification

Ordinary Glint JSON exports contain active highlights, not sync cursors, pending operations, deletion history or the conflict archive. For a complete local-sync backup, pause sharing in both browsers, wait for in-flight exchanges to finish, and copy the Glint support folder. Do not replace a database while a helper is accessing it. Restoring an older database is not an automatic supported merge operation.

To stop using the helper, pause sharing in each browser, then remove the Glint `com.glint.sync.json` files from the browser locations listed above and the `glint-sync` executable. Keep the SQLite database until you have verified your backups. Existing browser highlights remain. Pending changes require this browser and its local queue to be retained if you plan to resume.

Verification commands:

```sh
npm test
npm run check
npm run package
npm run package:native
node scripts/browser-sync-smoke.js
node scripts/browser-sync-smoke.js /Applications/Vivaldi.app/Contents/MacOS/Vivaldi
node scripts/browser-smoke.js /Applications/Helium.app/Contents/MacOS/Helium
node scripts/measure-native.js
```

Browser smoke tests use disposable profiles and data. The two-browser test temporarily registers a uniquely named test helper for Zen, removes the registration in cleanup, and never reads personal highlights. Browser launches and macOS resource counters may require execution outside an agent sandbox.

0.5.0 preview verification on macOS 14.8.9 (Apple Silicon), 2026-09-24: all 45 automated tests passed after the universal build, along with syntax, extension packaging, native packaging and diff checks. Isolated Zen 1.22.2b and Helium / Chromium 153.0.8010.52 passed missing-host guidance, retry after registration, automatic merging of 170 existing highlights, source-browser closure, passage restoration, notes/colours, deletion and conflict UI. The Mac app's initial/completion layouts and the installed extension's setup screen were inspected using fixture screenshots.

2026-09-25 follow-up: all 47 automated tests, syntax/build/package checks and diff checks passed after the Chromium native messaging permission fix. Isolated Zen 1.22.3b and Helium / Chromium 154.0.8037.57 repeated the two-browser sync smoke with the shipped Chromium manifest permissions. The user's separate Helium workspace was not accessed, so its installed extension still needs an update and reload.

Vivaldi 8.2.4133.76 loaded the fixture extension but its debugging connection timed out at `Runtime.evaluate` before page assertions, in both headless and visible-window attempts. This is unresolved automated acceptance, not a demonstrated sync failure or a passing 0.5.0 Vivaldi test. The user's earlier 0.4.0 Vivaldi connection was confirmed after registration repair. Chrome, Chromium, Brave and Edge have installer-path tests but no installed-browser acceptance here. Intel/minimum-macOS runtime tests, downloaded-app URL handoff and signed/notarized installation remain pending. The current Mac has no valid code-signing identities; the public release check intentionally fails until the store public key, HTTPS download URL and signing environment are configured. No public upload or notarization was performed.

See [local-sync measurements](local-sync-measurements.md) for results and their limits. These checks do not replace signed-in provider acceptance or full Firefox `about:memory` profiling.

0.6.0 verification on macOS 14.8.9 (Apple Silicon), 2026-09-27: native tests passed source-identity retention through edits/deletion, annotation-schema rejection of older clients and preservation of pending work with an older helper. Installed Zen 1.22.3b / Helium Chromium 154.0.8037.57 exchanged a source-bound record and note update, retained its exact file key and propagated deletion, alongside the previous bootstrap/restoration/conflict scenarios. The universal preview archive was built and verified. This did not upgrade the user’s installed helper or personal shared database; all sync tests used disposable databases and temporary host registrations.

## R1 development compatibility

The organisation-capable development helper keeps protocol 1 and adds capability `organisationSchema: 1`. Context/archive annotation edits retain independent field revisions. Collections and memberships are separate entities; memberships have stable IDs derived from conversation/highlight/collection IDs. Concurrent entity conflicts are preserved, and stale bootstrap seeds cannot restore removed memberships. Collection deletion retains its tombstone and queues membership removals without deleting highlights.

The first organisation write creates a consistent SQLite backup at `<database>.before-organisation.sqlite`, then advances the compatibility marker to 4. Existing tables/data remain intact. All connected extensions and the helper must be updated together. Earlier clients/helpers reject marker 4; an old helper keeps organisation work pending in the browser with update instructions. Never lower the marker or erase the database to resume sharing.

Browser storage separately keeps a pre-upgrade snapshot, downloadable from Export & transfer. Its ordinary JSON import is additive and cannot roll back current edits or the shared database. Restoring a SQLite snapshot is a separately reviewed recovery operation: pause every browser first, retain the current database and outgoing queues, and account for clients whose cursors are newer than the snapshot. The existing backward-revision/database-identity checks intentionally stop automatic merging after such a restore.

## Study sheet compatibility

Study-sheet editing was removed from Glint on 2026-11-30, but existing sheets remain in saved highlights and still sync, so these compatibility rules continue to apply.

Combined study sheets and per-expression review events require `learningSchema: 1` and advance the SQLite compatibility marker to 6. The wire protocol remains 1. Update Glint for Mac using **Set up browsers**, then update every connected extension. Old helpers are checked before sheet-bearing data is sent, and older clients refuse an upgraded database. Pending changes stay in browser storage; do not downgrade or wipe the database to bypass this check. A pre-learning SQLite backup is created before advancement, and later review/palette operations cannot lower the marker. JSON sheets/card history use backup format 6. Existing formats 1–5 remain importable.

## Colour names (schema 7)

Colour names use capability `labelSchema: 1` (wire protocol 1 unchanged). The first exchange that carries a colour name advances the shared database marker to **schema 7**, after saving `<database>.before-labels.sqlite`. Names are one last-writer-wins row per colour; a browser joining later adopts names already shared rather than overwriting them, and an empty name clears one everywhere. Update Glint for Mac and every connected extension together: an older helper leaves name changes pending locally with an update instruction, and older extensions/helpers refuse a schema 7 database rather than silently skip names.
