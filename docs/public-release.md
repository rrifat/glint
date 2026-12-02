# Preparing Glint 0.7.1 for public distribution

The 0.7.1 source includes a Mac setup app, standard browser registrations, actionable connection errors and automatic continuation of pending merges while the sync page is visible. The current artifacts are previews. They are not a signed/notarized public release and have not been uploaded to an extension store.

## Store identities and download destination

Set `config/release.json` before a public build:

- `chromiumPublicKey`: the actual Chrome Web Store listing's public key, as one base64 string. The build derives the extension ID and includes the same key in the Chromium manifest. Never generate a replacement release key on each build.
- `additionalChromiumIds`: only IDs for other actual Glint store listings, such as a separately published Edge listing. These are exact allowlisted IDs, not browser profile IDs.
- `macDownloadUrl`: the real HTTPS page or file from which users can obtain Glint for Mac. Public builds require it; preview builds omit the download button while it is unset. This validation checks configuration, not availability of the hosted download.
- `developmentChromiumIds`: explicit local preview identities. These are excluded from fresh public installers. The preview installer can accept a developer CLI override; the public installer cannot.

The Firefox ID remains `persistent-highlighter@local` to preserve existing installations. Submit the Firefox package for Mozilla signing and distribution. Store release IDs must be verified before publishing the companion app so its allowlist matches the distributed extensions.

**Existing preview users:** moving from a path-derived unpacked Chromium ID to a store identity can create a separate extension installation. Export a JSON backup and finish sharing in the old installation before installing the store extension. Connect the store version and verify its highlights before removing the old installation. Do not silently change an installed preview's identity or assume its browser storage migrates. The setup app preserves IDs previously authorized in matching Glint registrations so existing connections can remain active during that transition.

## Build and sign

Prerequisites: macOS Command Line Tools, an Apple Developer ID Application signing identity available to `codesign`, and a notarytool Keychain profile. Store notarization credentials in Keychain; do not put passwords or private keys in this repository.

With `GLINT_SIGNING_IDENTITY` and `GLINT_NOTARY_PROFILE` set in the build environment:

```sh
npm test
npm run check
npm run release:check
node scripts/build.js --public
node scripts/package.js
node scripts/build-native.js --public --universal
node scripts/package-native.js --public
```

The native build targets macOS 11+ and creates arm64 and x86_64 executables. Packaging checks both architectures, signs the helper and app with hardened runtime and secure timestamps, submits the app to Apple's notary service, staples the ticket, and verifies it using `stapler` and Gatekeeper. Failure prevents the final public archive from being written. The final public filename is `glint-0.7.1-macos-universal.zip`; unsigned preview packaging uses `-preview.zip`.

These commands do not publish a release, upload extensions to their stores or sign the Firefox XPI. Apple notarization uploads the Mac app to Apple when explicitly run with the configured signing environment. Validate the hosted download before publishing the extension that links to it.

Preview builds use `npm run package` and `npm run package:native`. The resulting app contains an ordinary native AppKit window. Users open the app and click **Set up browsers**; there is no shell script or dependency installation. The bundled short-lived helper is copied into the user's Glint support folder, so sharing does not depend on the app remaining open.

## Setup, repair and updates

The browser catalog is `native/browsers.json`. Setup writes per-user registrations for all listed standard locations, including browsers installed afterward. Firefox and Zen share the Mozilla registration. Additional browser channels/custom user-data directories require explicit future support; the app does not scan private browser preferences or guess extension identities.

Every setup run validates old registrations and configuration, atomically replaces the helper and registrations, preserves existing authorization entries and keeps the database/configuration intact. The wire protocol remains version 1. Glint 0.6.0 adds annotation schema 3; sharing document/conversation-scoped records advances the database compatibility marker to schema 2 and requires all connected browsers and the helper to be updated. Older helpers/clients refuse these records rather than discard their source. Existing schema-1 databases are accepted until this upgrade is needed. Opening a new Glint for Mac download and running setup updates the installed helper. There is no background app updater or daemon in this release.

`glint-local://setup` only opens the setup window. It carries no extension ID, filesystem path, database command or automatic installation action. Unknown URLs are ignored. The user initiates all setup writes from the app; each browser separately grants native messaging permission and connects. The app must have been opened once so macOS can register its URL handler. A missing app cannot be installed by the extension itself.

## Release acceptance

Test on clean Mac accounts with both processor architectures and the minimum supported macOS version before claiming that coverage. A universal binary check does not establish runtime acceptance on Intel or macOS 11. Test downloaded, quarantined, signed/notarized artifacts after moving the app to Applications, including first launch, the extension's open-app link, permission denial/retry, and helper updates.

For each browser advertised as supported, verify store installation, first connection, existing-highlight merge, reload restoration, independent notes/colours, deletion, conflict review, browser restart/background suspension, missing/corrupt registrations, repair, and source-browser closure after a confirmed exchange. Verify pause/hide/close stops merge continuation and that reopening resumes durable work. Test adding a browser after setup and preserving an existing 0.4.0 database during upgrade.

The automated installer tests cover all catalog paths in isolated directories; installed-browser coverage is separately recorded in `docs/local-sync.md`. Chrome, Chromium, Brave and Edge still require installed-browser acceptance on this machine before a public support claim. Signed-in provider pages, iPhone/Safari support and cross-device/cloud sync remain outside this release's verification.

## Platform references

- [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging): host registration and exact origin allowlists.
- [Chromium extension identity](https://developer.chrome.com/docs/extensions/reference/manifest/key): use the store public key to keep a consistent extension ID.
- [Edge native messaging](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging): platform-specific registration locations.
- [Mozilla distribution](https://extensionworkshop.com/documentation/publish/self-distribution/): Firefox signing and update distribution.
- [Apple Developer ID](https://developer.apple.com/developer-id/): signing and notarization for Mac distribution.

This release prepares same-Mac sync. Account-based cloud sync, Windows/Linux helpers, Safari and iPhone extensions require separate work.
