# Glint local sync on macOS

Glint 0.4.0 can share highlights, notes, colours and deletions between Zen and Helium in the same macOS user account. Apple Notes text export and Markdown/JSON transfer remain available. No cloud service, network listener, login item or continuously running helper is installed.

## Set up

1. Export a Glint JSON backup from **each browser** before connecting. Keep both backups: different existing notes with the same ID need conflict review.
2. Update the existing Glint installation in each browser, preserving its extension ID and data. For development, reload `dist` in Zen and reload the existing unpacked `dist-chromium` installation in Helium. Do not remove the existing extension. Reload existing web pages afterward. The Firefox package is unsigned; normal permanent Firefox/Zen installation may require signing.
3. In Helium, open **Glint → Sync on this Mac** and copy its extension ID. It is also shown on `chrome://extensions` in Developer mode.
4. Extract `glint-0.4.0-macos-arm64.zip` on an Apple Silicon Mac. Run `install.command` and paste that ID. It copies the helper into Glint’s support folder and registers it with Zen/Mozilla and Helium. This is a local, unsigned build, not a signed/notarized public distribution. The installed helper needs neither Node.js, Python nor Xcode.
5. In each browser choose **Glint → Sync on this Mac → Connect this browser**, and allow the optional native-messaging permission. Existing local highlights are merged; connection is explicit and does not happen merely by installing the helper.
6. Wait for **Shared successfully**. A large first merge is deliberately bounded; use **Sync now** again if the page reports more work. Review **Preserved conflicting versions** before deleting your backups.

From this source checkout the equivalent build/install commands are:

```sh
npm run build
npm run build:native
node scripts/install-native.js --chromium-id=YOUR_HELIUM_EXTENSION_ID --dry-run
node scripts/install-native.js --chromium-id=YOUR_HELIUM_EXTENSION_ID
```

The command-line Swift compiler is needed only to build the helper. Full Xcode is not required. The build handles an identical obsolete Swift module-map left by some Command Line Tools upgrades using a compiler-only virtual overlay; it does not modify Apple’s files.

If SourceKit reports that CryptoKit's SDK is unsupported while `npm run build:native` succeeds, check the underlying diagnostics for a duplicate `SwiftBridging` module. SourceKit also needs the build's overlay on affected installations. In a local `.sourcekit-lsp/config.json`, set `fallbackBuildSystem.swiftCompilerFlags` to `["-vfsoverlay", "/absolute/path/to/glint/build/swift-overlay.json", "-module-cache-path", "/absolute/path/to/glint/build/swift-cache"]`, replacing the paths with this checkout's paths, then restart the editor's language server. Run the native build first to generate the overlay. This machine-specific config is ignored by Git; regenerate the build files after cleaning `build/`, and remove the overlay setting once the Command Line Tools installation is repaired.

## What is installed

- Executable: `~/Library/Application Support/Glint/glint-sync`
- Configuration: `~/Library/Application Support/Glint/config.json`
- Shared SQLite database, created on first connection: `~/Library/Application Support/Glint/highlights.sqlite`
- Zen host registration: `~/Library/Application Support/Mozilla/NativeMessagingHosts/com.glint.sync.json`
- Helium host registration: `~/Library/Application Support/net.imput.helium/NativeMessagingHosts/com.glint.sync.json`

Installation preserves an existing database. Adding another Helium extension ID preserves previous authorized IDs. The helper uses system Swift/Foundation and SQLite libraries. Library contents are plaintext local data restricted by filesystem permissions to your macOS account, not a separately encrypted vault. Protect the account and its backups accordingly.

## Behaviour and failure recovery

Glint saves a change and its outgoing record in the originating browser’s local storage. It attempts an exchange after a save, note/colour edit, deletion, JSON import or manual recovery. It also exchanges on browser startup, window focus, tab activation and opening Glint’s panel. Simultaneous triggers share one in-flight exchange per browser. There is no periodic polling and no network traffic for sync.

The browser starts a short-lived helper through native messaging. SQLite coordinates concurrent helper instances. Each request commits before acknowledgement; unique operation IDs make retries safe if the response is lost. Browser-local cursors and pending records survive background-worker and browser restarts. Incoming annotations update the existing local storage and restoration engine, never application text nodes.

**Saved locally** is different from **Shared successfully**. If Zen closes before SQLite receives a change, Helium cannot retrieve it. Reopen Zen, fix the helper error if necessary, and use **Sync now**. If SQLite committed the change before Zen closed, Helium can retrieve it even while Zen remains closed.

**Pause sharing** stops further exchanges but keeps recording edits locally. A request already in flight may finish. Resume to send pending work. Do not uninstall the originating extension or clear its storage while changes are pending.

If Helium shows **Glint could not complete this request** after updating files, its old background worker may still be loaded. Open `chrome://extensions`, locate the existing Glint installation, and click its circular **Reload** button. Close the old sync tab and reopen **Sync on this Mac** from Glint. Replacing files alone does not reload an already installed extension. Do not remove/reinstall Glint to solve this, as removal can discard local data.

The service intentionally does not promise instant updates in an untouched background window. A large exchange resumes on the next qualifying event or **Sync now**. Saved custom-colour palette preferences stay local; each annotation’s preset/custom colour is shared. Automatically refreshed page titles and URLs stay local to avoid unnecessary writes and navigation feedback loops.

## Merging and conflicts

- Existing records are identified by conversation plus highlight ID. Unique IDs merge; identical copies do not become duplicate highlights.
- Independent note and colour edits merge. If different browsers change the same field from an older revision, the current shared field remains and the incoming full version is archived for review. Changes from one browser retain their outgoing order. Wall-clock timestamps do not decide conflicts.
- Initial same-ID records with differing content are archived rather than silently discarded. The first shared record remains the active version.
- Deletion wins over stale edits or old backup imports. The incoming version remains available in conflict review; it is not silently restored to the page. Deletion concurrent with a newer shared version also archives that version.
- **Restore as a new highlight** explicitly creates an independent ID. Preserved versions remain in the archive, so its count is an archive count, not an unresolved-task count.
- Deletion markers and processed operation IDs are retained on disk so old browsers cannot resurrect deleted records. There is no automatic history compaction in this release.

## Bounds and compatibility

The helper accepts at most 25 outgoing operations per request, at most 512 KiB of request data, and sends at most five records per response. Glint batches requests below 400 KiB. A highlight is limited to 96 KiB for sync; connecting an existing larger record reports an error without removing it. With sync enabled, edits exceeding that limit are rejected visibly. Normal manual backup import retains its existing separate limits.

An event performs at most 40 exchanges and starts no additional exchange after eight seconds. One helper process has a 15-second watchdog; SQLite lock waits are limited to two seconds. There is no shutdown flush or indefinite retry loop. The helper’s SQLite page-cache budget is 1 MiB, which is **not** a total-process RAM guarantee.

Bootstrap reads existing conversations one at a time. Ordinary sync never reads the full library with `storage.local.get(null)`. Browser conversation arrays and the pending-ID index can still grow with library size; incoming/outgoing annotation batches are bounded, but total browser memory is not guaranteed constant. Existing content-script observer/index performance work is independent of this change.

Local sync requires `storage.getKeys`: Chromium 130+ or Firefox 131+ (Glint itself requires Firefox 140+). Older Chromium versions can use the existing local highlighting/export features. Current Zen and Helium installations were tested; other derivatives are not automatically registered.

The helper and extension use protocol version 1. Unknown protocol/database schema versions fail visibly. A replaced database identity or a revision that goes backwards pauses progress with an error instead of automatically repopulating a possibly restored database. Preserve browser exports and review recovery before replacing the shared database. Old Glint releases do not queue new edits; keep all connected installations on 0.4.0 or newer.

## Backup, removal and verification

Ordinary Glint JSON exports contain active highlights, not sync cursors, pending operations, deletion history or the conflict archive. For a complete local-sync backup, pause sharing in both browsers, wait for in-flight exchanges to finish, and copy the Glint support folder. Do not replace a database while a helper is accessing it. Restoring an older database is not an automatic supported merge operation.

To stop using the helper, pause sharing in each browser, then remove only the two `com.glint.sync.json` registration files and the `glint-sync` executable. Keep the SQLite database until you have verified your backups. Existing browser highlights remain. Pending changes require this browser and its local queue to be retained if you plan to resume.

Verification commands:

```sh
npm test
npm run check
npm run package
npm run package:native
node scripts/browser-sync-smoke.js
node scripts/browser-smoke.js /Applications/Helium.app/Contents/MacOS/Helium
node scripts/measure-native.js
```

Browser smoke tests use disposable profiles and data. The two-browser test temporarily registers a uniquely named test helper for Zen, removes the registration in cleanup, and never reads personal highlights. Browser launches and macOS resource counters may require execution outside an agent sandbox.

See [local-sync measurements](local-sync-measurements.md) for results and their limits. These checks do not replace signed-in provider acceptance or full Firefox `about:memory` profiling.
