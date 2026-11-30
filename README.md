# Glint

**Keep what catches your eye.**

See [AGENTS.md](AGENTS.md) for the architecture decisions, memory requirements, known gaps and agent handoff. The sidebar uses plain JavaScript and CSS; do not add a UI framework without an explicit, documented need.

A Firefox 140+ and desktop Chromium 116+ extension with a selection palette, Alt+Shift+H, selection context menu, persistent semantic anchors, CSS highlights, and a native JavaScript sidebar with colours and notes. Highlights are stored locally in each browser profile. Export reading copies for Apple Notes or Markdown apps, or use a Glint JSON backup to transfer highlights between browsers. Optional same-Mac browser synchronization is available through the Glint for Mac setup app and an on-demand local helper; see [local sync setup](docs/local-sync.md).

## Develop and load

1. Run `npm install`, then `npm run build`.
2. Open Firefox `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on**, then select `dist/manifest.json`.
4. Open a normal web page, select text, and choose a colour. Click the extension toolbar button to open the temporary highlights popup. Choose **Open sidebar** only when you want a persistent panel; use **Close sidebar** to dismiss it.

For desktop Chromium browsers, open their extensions manager (for example, `chrome://extensions`), enable **Developer mode**, choose **Load unpacked**, and select `dist-chromium`. The build generates a Chromium service-worker manifest and a Firefox background-script manifest from the same source. The popup remains the default. Chromium's optional sidebar uses `sidePanel`; if programmatic close is unavailable (before Chromium 141), use the browser's panel close button. Sidebar support varies among Chromium derivatives; the popup and export page work independently of it.

Installing the Chromium build does not automatically copy Firefox's data. Keep the old installation until you have exported and verified your backup.

## Share highlights between browsers on this Mac

Open **Glint for Mac**, click **Set up browsers**, then choose **Glint → Sync on this Mac → Connect this browser** in each browser. Firefox/Zen requests native messaging permission when you connect; Chromium browsers grant it when Glint is installed or updated. Keep the sync page visible to finish the first merge automatically. The setup app also repairs connections and installs helper updates while preserving your shared database.

The installer configures standard Chrome, Chromium, Brave, Edge, Vivaldi, Helium and Firefox/Zen locations. It does not support Safari or other operating systems. Public distribution still requires the actual store identities, a download destination, Apple signing/notarization and browser acceptance. See [setup and compatibility](docs/local-sync.md) and [release preparation](docs/public-release.md).

## Read highlights on your iPhone

1. In Glint's popup or sidebar, choose **Export & transfer**. It opens a full browser tab so file selection does not dismiss the controls.
2. Choose **All saved highlights** or **Current conversation**, then **Export for Apple Notes (.txt)**. Save unfinished note edits before exporting.
3. On your Mac, open Notes, select a folder under **iCloud**, and use **File → Import to Notes** to import the downloaded text file.
4. Enable Notes in iCloud on your Mac and iPhone using the same Apple Account. See [Apple's import instructions](https://support.apple.com/en-gb/102223) and [iCloud Notes setup](https://support.apple.com/guide/icloud/set-up-notes-mm8685520792/icloud).

Exports contain full quotes, saved notes, source URLs, colours as labels and saved dates, grouped by conversation. Text export works with older macOS versions; Apple documents formatted Markdown import for macOS/iOS 26 and later. Markdown export is also available for other reading apps. No connection to your Apple account is made by Glint.

These are snapshots: new highlights require another export, repeated Notes imports create another note, and edits in Notes do not return to Glint. iCloud syncs the imported note, not Glint's browser storage. Glint currently has no iPhone extension; restoring website highlights in iPhone Safari would require a Safari port as well as a shared sync mechanism. Apple supports [Safari extensions on iPhone, iPad and Mac](https://developer.apple.com/safari/extensions/).

## Transfer existing highlights between browsers

1. In the Firefox version, open **Export & transfer**, choose **All saved highlights**, and **Download Glint backup (.json)**.
2. Load Glint in the destination browser, open **Export & transfer**, select that JSON file, review the highlight count and choose **Import missing highlights**.
3. Open the original pages in the destination browser. Glint attempts restoration as the matching passages load; changed or unavailable text remains unresolved.

JSON preserves quote/context/offset anchors, conversation and message identity, colours, notes, URLs and IDs. Imports validate the complete file before writing, accept up to 10 MB and 20,000 highlights, and add missing IDs within each conversation. Existing local entries win, including their notes and colours. Imports do not propagate edits or deletions; importing an old backup may restore deleted entries. A library that exceeds the limit can be exported by individual conversation. Large-library export memory has not been profiled.

Export/import is manual transfer, not ongoing synchronization. Browser-managed `storage.sync` is not a shared Firefox–Chromium store, and [Chrome limits it to about 100 KB total / 8 KB per item](https://developer.chrome.com/docs/extensions/reference/api/storage). Optional local sync uses a shared SQLite database on your Mac and an on-demand native helper, with durable queues and conflict/deletion handling. No server, cloud SDK, analytics or background polling has been added. See [setup and failure behaviour](docs/local-sync.md).

## Save and use any highlight

Glint supports research, technical explanations, ideas, writing and language learning. Saving a highlight does not require a category, review question or AI setup. Open **Source and context** to inspect the original page and captured snapshot. In **Edit highlight**, use the **Note & colour**, **Topics**, **Review**, and **Learn English** tabs to work on one section at a time. Add **Your note or takeaway**, organise it under **Topics**, or write an optional **Review question** about any fact, idea or explanation. Leave the answer blank to reveal the original passage. **Save changes** saves the note, topics and review question together.

**Note & colour** opens first. Switching tabs keeps drafts, and automatic refresh preserves the active tab and focused field. **Learn English** keeps its own **Save study sheet** and **Discard study sheet changes** controls. **Save changes** and **Discard changes** apply to notes, topics and the general review question. Existing sheets and review schedules remain available. Glint does not generate general summaries, automatic takeaways or semantic library search.

Select saved passages for reuse in writing or research using the existing source-linked copy/export controls. English expression sheets are one additional workflow within Glint.

## Find highlights by colour

Choose **Colour** below Sources / Topics / Review to filter the current conversation, saved websites, topic lists and search results. Combine it with **Show → Active / Archived / All highlights** and a selected topic. Filtering happens before the 25-card batches; counts reflect the filter. Review keeps its existing due-card workflow and hides these browsing filters.

Preset colours and their identical custom hex values match together. The menu includes custom colours found in the current conversation; focusing it also reads the saved-library colour index on demand. **Clear colour filter** restores All colours. Selected highlights remain selected across filter changes, with the existing outside-view count and explicit bulk-deletion confirmation.

Open **Give colours a purpose** to add optional labels such as Ideas, To try or Vocabulary. Labels appear in the filter and editor colour menus. Nothing is assigned automatically, and labels do not recolour or rewrite existing highlights. These preferences stay in the current browser profile and are excluded from highlight backups and Mac sync. Library colour counts are derived metadata, upgraded on demand without changing annotation records.

## Optional English expression sheets and recall cards

Open a highlight’s **Edit highlight → Learn English → Build study sheet**. Explicit English = meaning entries are collected into one sheet, including English/Bangla pairs flattened by the page. Each expression keeps its own meaning, usage example, notes and source occurrence. Missing details stay unfilled; you can add, split, edit or remove entries. The original highlight and captured context stay available under **Saved source and context**.

Choose **Enable selected cards for review**, then **Save study sheet**, to schedule individual expressions. Each card has an editable English or Bangla cue and the full English expression as its answer. Existing single-question reviews appear as **Review question** with their original schedules. In **Review**, reveal a card’s answer and its combined sheet or open the original passage.

Rebuilds show field proposals for approval and preserve manual edits/card IDs. Local drafts survive reopening; stale saves and failed writes keep them. **Save study sheet** is separate from **Save changes**. If the saved source or note changes, rebuild and approve the sheet against the current snapshot before saving; existing local edits are preserved. **Copy study sheet** and **Download study sheet** produce one combined Markdown sheet. Limits are 32 entries, 64 KiB per sheet and 96 KiB per annotation; oversized sources are rejected visibly.

Local batch meanings/examples, native language discovery and experimental recall-generation controls have been removed from the highlight editor after failing usefulness checks. Manual review, source-based sheets and accepted material remain available. **Use your AI assistant** is the single optional suggestion workflow: inspect and copy a request, bring back proposals, approve individual fields, then save. No assistant has yet passed Glint's teaching-quality evaluation. [Trials and assessment](docs/evaluations/ai-quality-2026-10-08/assessment.md).

### Use your AI assistant for the whole sheet

Open **Edit highlight → Learn English → Use your AI assistant**. This is a user-mediated workflow with no API connection, automatic upload, native setup or model download.

1. **Copy request**, then paste it into a new chat with your chosen assistant. The request asks for useful expressions, contextual English/Bangla meanings and natural examples. Optional **Request preferences** let you choose a style or record the assistant's name. If copying is unavailable, copy the selected request manually and choose **I've copied the request**.
2. Copy the reply generated by your assistant after receiving Glint's request and paste it into **Reply from your assistant**. It may look like code (JSON); you do not need to understand or edit it. Choose **Review suggestions**. Surrounding explanation, code-copy labels and Markdown code blocks are accepted. Separate complete result blocks combine only when all match the same request; conflicts or duplicate entries are rejected together. Pasting Glint's request instead gives a specific instruction to send it to your assistant first.
3. Glint displays readable expression cards in the **Review** step. Tick the meanings and examples you want to keep; for new entries also tick **Add this expression**. Choose **Add approved suggestions to sheet**. Glint returns to the sheet and focuses **Save study sheet**; save to keep the approved draft. Review remains opt-in.

One step is visible at a time. **Back to request** lets you copy again; **Back to reply** lets you replace the reply without changing your sheet. The request/reply draft survives reopening the popup and stays local to this device, outside backups/sync. Use **Discard assistant draft** to remove it and its unaccepted proposals. Existing sheet edits, IDs, source meanings and review schedules remain intact. Changed/deleted source material, a changed sheet or an edited reply invalidates old proposals; review a fresh reply before applying. Invalid or truncated JSON, wrong or missing request IDs, invented phrases and duplicate occurrences are rejected before applying anything. Glint does not invent missing metadata or repair generated fields. New source occurrences are available under **See in saved passage**.

The copied request includes this saved passage, heading, before/after context and existing expressions, meanings and examples. Page URLs, general notes and other highlights are excluded. Inspect before sharing; the chosen service's privacy/usage terms apply. Glint makes no network call. A provider label is recorded as **External AI (unverified)**; source validation does not establish teaching accuracy. No external model has yet passed the quality evaluation. Direct hosted generation remains future work.

Bounds: 32,000 source characters, 256 KiB request, 128 KiB response, 32 proposals and six new distinct literal chunks (eight words/120 characters each). Existing sheet size/card limits remain. Oversized data is refused visibly, not silently dropped.

Sheets/card history use JSON backup format 6; formats 1–5 remain readable. For Mac sharing, update **Glint for Mac → Set up browsers** and all connected Glint extensions before syncing sheets. Older helpers refuse them while pending changes stay local. Model weights need no new download. See [implementation plan](docs/study-sheet-implementation-plan.md).

## Highlight controls

The floating toolbox is a compact dark toolbar: yellow first, then three of your own saved colours. Until you have saved three, blue, green and pink fill the empty slots. The selected colour has a ring and check mark. **More colours** (…) opens a row of the other presets and a **Your colours** grid of saved colours. The dashed **+** at the end of that grid opens the custom picker and hex field. The panel keeps the toolbar's width; saved colours wrap onto new rows and scroll after about three rows.

To choose which of your colours sit on the toolbar, open **More colours → Edit**. Your colours currently on the toolbar show a pin; select a colour to pin or unpin it (up to three). Before you change anything, your first three saved colours are on the toolbar. Choose **Done** to finish. Toolbar pins are stored only in this browser profile; they are not synchronised and are not included in JSON transfers.

Drag the floating toolbox by its dotted **Move highlight toolbox** grip to uncover website controls. You can also Tab to the grip and use arrow keys (Shift moves farther). The toolbox stays within the window and keeps its position while you choose colours; after dismissal, the next toolbox opens beside the selection. This works across supported websites. Reload the extension and existing pages after updating.

Choose from eight colours: yellow, orange, pink, purple, blue, teal, green and peach. Open **More colours** and choose **+** for the native custom picker and six-digit hex field; choose **Apply** to apply and remember it. Saved custom colours appear in the page palette and sidebar colour menu across conversations, even after their highlights are deleted. Previously used custom colours are collected once from existing highlights when this feature is first used. With **Sync on this Mac** connected in both browsers and the updated Glint for Mac helper installed, saved custom colours merge across browsers and deletions propagate. JSON transfers still contain highlights only, not the reusable saved-colour list.

Ordinary text uses solid highlight backgrounds so light and dark page backgrounds do not dilute the selected colour. Highlighted text uses contrasting black or white lettering based on the chosen colour; typography remains unchanged. Recognised PDF.js/React-PDF text layers retain transparent lettering and 40% background opacity to preserve underlying canvas artwork. Active canvas-backed layers also retain multiply blending for dark PDF lettering. Actual ChatGPT PDF preview and dark/recoloured PDF acceptance remain pending.

Delete a saved custom colour in the page palette through **More colours → Edit** and its × badge, or under **Manage saved colours** in a sidebar editor. This removes only the reusable swatch; existing highlights keep their colour. Applying that custom colour again saves it again.

Click coloured text (or select it again) to change its colour or use the **Remove highlight** trash button. Its name is available to assistive technology and as a tooltip. If several highlights overlap, the action applies to all of them. This removes highlights; there is no undo history.

The popup and sidebar keep the current conversation first, with its website clearly visible. **Search saved highlights** finds words in saved quotes, notes, page titles, URLs and document names across the local library. Words can appear in a different order, minor spelling mistakes are tolerated, and common connecting words such as “of” are ignored in longer queries. Search is local text matching, not a semantic or AI search for related ideas. Results show their source and appear in batches of 25; clearing search returns to the browsing view. Search results use the same highlight cards as browsing: expand **Source and context** or **Edit highlight** to manage notes, topics, review settings, colour and **Remove**. Open editors and drafts survive result refreshes. **Select shown results** selects the loaded results; **Delete selected highlights** deletes the selected records after confirmation, including selections outside the current search or view. If a write fails, deletion stops and the remaining selections stay available for retry. Expand **Saved websites**, then a website and conversation to browse other highlights. Cards show a compact quote; expand **Edit highlight** for colour, custom colour, Remove, notes, topics and review settings. Choose **Save changes** to save notes, topic selections and review settings together. Topic counts include saved memberships; checked topics remain drafts until saved. Unsaved drafts and focus survive automatic refreshes. Drafts stay on this device across panel closure and extension reload, and are cleared by saving or discarding changes; they are excluded from normal backups and sync. Current-conversation quotes jump to the passage. Opening a result from another conversation opens its saved page and asks the loaded content script to jump; the opened page shows an unresolved message if its text is missing, changed or unloaded.

If Glint says its background needs an update, reload the installed extension from your browser’s Extensions page, close and reopen Glint, and refresh existing web pages. Updating files on disk alone can leave an older background script running. Glint checks feature support before saving topic/review changes and keeps drafts when the running background needs reloading.

Use **Sources**, **Topics**, and **Review** to switch between source browsing, topic organisation, and recall practice. Each section has its own accent color in light and dark themes. To delete a topic, open **Topics**, choose a named topic, and select **Delete topic → Confirm topic deletion**. Its highlights remain saved in Sources and any other topics; **Cancel deletion** makes no changes. **All** and **Unsorted** are browse filters and cannot be deleted.

The default view reads only the current conversation and initially renders up to 25 cards. **Show 25 more** reveals another batch. Other conversations load when expanded and release their rows when collapsed. Search runs in the sidebar only when used, scans one saved conversation at a time, and returns up to 25 results per batch without retaining a full-library text index. The first search or opening of Saved websites builds a local summary index from existing records without changing them; later writes maintain it. Website labels use local text badges and make no favicon requests. The sidebar follows the system light/dark theme.

After updating the extension, run `npm run build`, reload the extension in `about:debugging`, then reload any pages that were already open. Close an already-open sidebar once; the toolbar now uses a popup and installation no longer opens the sidebar automatically. This controls the extension's panel, not Zen's own tab/sidebar toolbar.

On macOS, `npm test` first builds the Swift helper using Command Line Tools. Run `npm test` for anchor, editing, colour, storage migration and sidebar tests and `npm run check` for JavaScript syntax checks. Rebuild and reload the temporary extension after changes. Temporary add-ons must be loaded again after restarting Firefox; use a signed package for permanent installation.

Version 0.6.0 preview packages are `glint-0.6.0-firefox.xpi` (unsigned), `glint-0.6.0-chromium.zip` (extract before loading unpacked), and `glint-0.6.0-macos-universal-preview.zip` (Glint for Mac, not notarized). Update the existing extension in every connected browser and run the new Mac app’s setup before sharing file-bound highlights. Do not uninstall extensions or clear browser data. Older helpers cannot sync the new source scopes; pending work remains local with an update instruction. No upload or signing has been performed.

Glint was previously named Persistent Highlighter. Its Firefox extension ID and storage format remain unchanged so the rename preserves existing highlights when updating the same installation.

## How it works

### ChatGPT file previews and older highlights

Glint 0.6.0 binds new highlights in supported ChatGPT Markdown and PDF file previews to their exact file key (conversation, originating message, numeric file component and filename). It searches only that file’s preview, requires the exact quote and complete saved context (allowing context whitespace differences), and leaves missing, changed or ambiguous passages unresolved. Closing the preview, switching files, or copying its text into a message cannot transfer the highlight to that message. Reopening the same file restores it. The file key must remain available; Glint does not guess from a filename, panel position or matching words. Editable writing blocks remain excluded. This supports the inspected ChatGPT attachment viewer, not every embedded editor or iframe.

Older **ChatGPT page-level** highlights did not record whether their source was a document or conversation. They remain saved with their notes and colours but now show **Unresolved · source not recorded**. Open the original file, then expand **Edit highlight → Link to open document** in Glint’s popup/sidebar, review the named source and choose **Confirm source**. For a highlight originally taken from the conversation, choose **Use in conversation** instead. Save any note draft first. Linking requires one unique exact quote in the chosen source; repeated or changed text cannot be linked automatically. Preview alone writes nothing; cancellation changes nothing. Confirmation rechecks the source, page and saved record, then replaces that record with a new ID while retaining its saved note, colour and provenance. Local sync queues the old ID’s deletion and the new record together. Existing message-scoped highlights retain their behavior, with file previews excluded from message fallback searches.

Backups containing document or explicit conversation scopes use **format version 3**; earlier Glint releases reject them. Versions 1 and 2 remain importable, with old ChatGPT page records awaiting source selection. Same-Mac sync needs Glint 0.6.0 and its helper in all participating browsers once source-bound data is shared. The helper upgrades its database compatibility marker to schema 2 on the first such exchange; old helpers/clients refuse it instead of dropping source identity. This is not a downgrade-compatible database change. See [local sync](docs/local-sync.md).

### Recover highlights when a URL changes

Open the destination page, open Glint's popup or sidebar, and expand **Link saved highlights to this page**. Choose the old saved conversation, select **Preview matches**, review the matched/missing/ambiguous passages, then choose **Confirm link to this page**. Closing the controls before confirmation makes no recovery copies. Preview rows appear in batches of 25. Load any lazy-loaded text before previewing for the most useful result.

This works on regular supported HTTP(S) pages, including unlisted providers and moves between providers. Confirmation copies all selected-conversation records onto the destination with new IDs, preserving the originals, quotes, notes, colours and original capture URLs. Missing and ambiguous passages remain unresolved and are checked again as text loads. Recovery uses exact text and uniquely ranked surrounding context across the page, never old offsets or source message IDs to break a tie. The current list displays the recovery status; jumping to an unresolved copy reports that the passage is unavailable. Source records and the destination page are rechecked on confirmation; a changed preview must be regenerated.

Copies are independently editable and removable using the ordinary highlight controls. Repeating a link skips copies already linked from that source conversation/highlight ID and keeps local edits; deleting a copy and explicitly linking again recreates it. This is a snapshot of the selected records, not a permanent URL alias or synchronization rule, so new source highlights require another link. No external requests or provider APIs are used for recovery.

JSON backups with recovered highlights use format version 2 unless a source-bound record requires version 3. Glint 0.6.0 accepts versions 1, 2 and 3. Plain page/message backups without recovery remain version 1. Recovery explicitly copies into the destination page or conversation; it does not carry the old document identity into another source. On ChatGPT, file previews are excluded from this page-recovery workflow; use source linking for older highlights in the same conversation.

Annotations contain exact text, surrounding context, text offsets, conversation URL, provider, message identity when exposed, colour, and note. Storage is partitioned by conversation; writes are serialized in the background. A per-message index limits restoration work for inserted provider messages. Text-node ranges are rendered through CSS Custom Highlights; application text is never wrapped or rewritten. A MutationObserver restores after message replacement, and history navigation triggers a conversation reload.

The generic adapter uses the full URL without its fragment. Recognized ChatGPT (`/c/{id}`), Claude (`/chat/{id}`), Gemini (`/app/{id}`) and DeepSeek (`/a/chat/s/{id}`) routes use the provider plus stable conversation ID. Project names, surrounding path segments, query parameters and ChatGPT's old hostname therefore do not split one conversation. Provider pages without a recognized conversation route retain their pathname identity, and unknown websites retain the generic URL identity.

The first background operation after upgrading performs a one-time identity migration. It merges old provider URL keys into canonical conversation keys, deduplicates by highlight ID, rebuilds the library summary, writes canonical data before removing obsolete keys, and records the migration version. Records already under the canonical key take precedence if the same ID differs. The original capture URL remains in `originalUrl`; opening the conversation refreshes `url` to the latest working address for navigation. Imported JSON backups use the same normalization. Passage restoration still requires text matching within that conversation; a shared conversation ID alone never authorizes an unrelated text match.

Provider selectors are optional restoration aids. When the original message ID is present, Glint searches that message. When the ID is missing or was never available, Glint searches the loaded page within the current conversation using the exact quotation and all non-whitespace characters of its saved prefix/suffix. Context whitespace may differ because paragraph markup can add or remove newlines; quotation text itself must still match exactly. Old offsets never choose between fallback matches. Multiple matching occurrences remain unresolved, including when a duplicate arrives later. If the original message returns, its identity takes precedence, even if its text has changed. This shared fallback works across providers and applies to existing records without changing saved anchors, IDs or sync data. Cross-message and newly captured selections without a recognized message root use page scope as before. Unloaded indistinguishable duplicates cannot be detected, and genuine quotation/context changes can still prevent restoration.

Version 0.3.4 fixes ID-less message matches overwriting one another during restoration. Changes to a captured selection now produce a visible retry message, and stale ranges cannot be used to recolour or remove a passage. Mutation processing runs 150 ms after the first queued change even during continuous streaming; this bounds the scheduling delay, not the duration of a large restoration batch. Version 0.5.1 replaces selector-dependent anonymous-message resolution with one temporary page text index shared by all missing-ID and anonymous message anchors per batch. No page text index is retained between batches. Sidebar jump errors now distinguish multiple matching passages, changed surrounding context, and no match in loaded content. Gemini-shaped DOM regression tests cover repeated quotations, adding/deleting highlights, removal/reinsertion, ambiguous passages, stale selections and streaming. Live signed-in Gemini/Zen verification remains outstanding. Reload the extension and existing pages after updating.

## Transfer and Chromium verification

Version 0.5.1 passed all 51 automated tests plus isolated installed-extension checks in Zen 1.22.3b and Helium / Chromium 154.0.8037.57 on macOS 14.8.9. These checked missing message IDs, paragraph-whitespace context changes, restoration after reload, duplicate rejection, styling and deletion. The new matcher also found the exact affected quotation on a signed-in ChatGPT page through a read-only diagnostic; the user's installed extension still needs updating/reloading. These checks do not establish compatibility with every future provider layout or a RAM budget.

On macOS, `npm test` first builds the Swift helper using Command Line Tools. Run `npm test`, `npm run check` and `npm run build`. `npm run package` also builds and produces versioned Firefox XPI and Chromium ZIP files, checking their contents against the build.

An installed-extension smoke test is available as `node scripts/browser-smoke.js /path/to/chromium`. It needs permission to launch a headless browser and a loopback HTTP fixture. It creates a fresh temporary profile, uses generated test passages only, and leaves its profile/downloads in the printed temporary directory for inspection. Use a Chromium executable that accepts `--load-extension` (some branded Chrome releases restrict this flag).

Verified on macOS 14.8.9 with Helium 0.16.6.1 / Chromium 152.0.7977.82: installed-extension creation, custom recolour and note writes, restoration after reload, text download, JSON file import, duplicate skipping and deletion. Interactive toolbar/sidebar gestures, Firefox installation/update acceptance, signed-in providers, Apple Notes import and actual iCloud delivery, background suspension/restart and RAM profiling still require verification.

## Manual acceptance checks

- Highlight a selection crossing bold/inline text; reload and check restoration.
- Try the keyboard shortcut and selection context menu.
- Try all eight colours and custom hex values; reload and check appearance. Check passages containing bold, italics, links and inline code: text formatting, spacing and line breaks should remain unchanged. Choose backgrounds that are readable with the page’s existing text colour.
- Check palette placement near viewport edges and keyboard focus, including the native colour picker.
- Expand a card, switch editor tabs, change colour, add a note and choose **Save changes**; verify after reload. Check removal separately.
- Edit a note while another highlight changes; confirm focus and the unsaved draft survive.
- Expand Saved websites and multiple conversations; confirm counts, grouping and Show 25 more.
- Navigate between conversations without a full page reload; verify sidebar and page highlights switch.
- Replace a highlighted message DOM node, and remove/reinsert it; verify automatic restoration.
- Test ChatGPT, Claude, Gemini and DeepSeek against current signed-in pages, including long lazy-loaded conversations and provider/project URL changes.

Only top-level HTTP(S) documents are supported. Browser-protected pages, form controls, editable areas, shadow DOM and iframe text are excluded. The extension requests access to web pages to restore highlights automatically, and tabs access to follow the active conversation. No analytics or remote services are included. Optional local synchronization requires the separately installed helper and explicit connection in each browser.

Sidebar and palette layouts were checked using sample data in headless Zen 1.22b on macOS 14.8.9. Automated DOM tests do not verify the installed extension, native colour-picker interaction, current signed-in provider pages, or RAM use; those live checks remain outstanding.

### 0.6.0 verification

All 62 automated tests passed after the universal native build, with JavaScript syntax, extension/native packaging and diff checks. Installed-extension fixtures passed on macOS 14.8.9 in Zen 1.22.3b and Helium / Chromium 154.0.8037.57 for Markdown/PDF source separation, close/switch/reload, copied quotes, distinct same-name files and PDF text transparency. Chromium also exercised and visually checked the source-preview/confirmation UI. Disposable two-browser sync verified source identity and notes round trips, deletion, ordinary restoration, conflict UI and the existing 170-highlight bootstrap. Commands: `node scripts/browser-smoke.js /Applications/Helium.app/Contents/MacOS/Helium`, `node scripts/firefox-smoke.js /Applications/Zen.app/Contents/MacOS/zen`, and `node scripts/browser-sync-smoke.js /Applications/Helium.app/Contents/MacOS/Helium`.

The live signed-in investigation established the original mismatch and attachment identifiers; acceptance of the new implementation used isolated provider-shaped fixtures, not installation into the user’s personal profile. Future ChatGPT layouts, arbitrary embedded editors, Intel runtime acceptance and large-document latency/RAM remain unverified. The artifacts have not been uploaded or installed into the user’s browsers.

## R1 development: organisation data protection

The current development branch adds data protection for context snapshots, archive state, collections and independent memberships. The Topics/editor/context-capture interfaces are not implemented yet. Existing highlighting controls remain available.

Backups containing this metadata use **format 4**. Formats 1–3 remain readable; older Glint releases reject format 4. Imports keep existing highlight edits. Conflicting collection IDs receive deterministic replacement IDs and membership references are remapped; repeating the same import adds no further copies. Removing a membership or collection retains a deletion marker rather than deleting highlighted text.

Before the first organisation-data change or incoming organisation exchange, Glint saves a local pre-upgrade snapshot without rewriting old highlights. **Export & transfer → Download pre-upgrade backup** downloads its saved highlights as an ordinary JSON backup. Import restores missing records and preserves existing edits; it is not a destructive rollback. A snapshot/storage-quota failure stops the new write and remains visible. The one-time snapshot temporarily requires additional local storage; large-library costs have not been profiled.

The development helper advertises `organisationSchema: 1` while retaining wire protocol 1, annotation schema 3 and palette schema 1. The first organisation exchange advances the shared database marker to **schema 4**. Update every connected Glint extension and Glint for Mac together before sharing new metadata. Old helpers leave new operations pending locally; old clients/helpers refuse an upgraded database. A SQLite backup named `<database>.before-organisation.sqlite` is created before the marker advances. Do not downgrade, wipe or replace the shared database to bypass a compatibility error. Database rollback requires separately reviewed recovery with sharing paused; automatic rollback is not implemented.

Collection/membership conflicts are preserved and displayed in Sync’s version review. They are not restored as highlight records. The user-facing collection editor and a richer conflict-resolution flow remain later R1 work. No model, network service or polling was introduced. See [implementation progress](docs/implementation-progress.md) for current verification and remaining tasks.

### Toolbox unavailable after reloading Glint

If Helium reports **Extension context invalidated**, an already-open page still has Glint’s old content script. Save any unfinished message, reload Glint in the browser’s extension manager after updating, then refresh the affected page. Saved highlights remain in storage. The updated script stops stale retries and shows a persistent refresh instruction when it detects this error.

### Saved context (R1 development)

New highlights also save an available nearby heading and neighbouring paragraphs, bounded to 1,000 Unicode characters each. Open **Source and context** on a popup/sidebar card to read the snapshot and its captured time, availability and shortening status. Existing highlights are retained without inventing context. Supported file snapshots include the file name; related questions and PDF page numbers are not guessed. Anonymous/page-wide provider highlights currently report unavailable context. Reload Glint and existing pages after rebuilding to see these changes. Explicit enrichment/replacement of older snapshots is still pending.

### Local AI prototypes and quality status

The editor no longer exposes **Experimental local drafts**, **Find useful language**, local model settings, or **Suggest meanings and examples for all entries**. Tiny Qwen models and larger-model trials failed the contextual usefulness gates. Existing generated review questions, approved sheet fields, their provenance and review history remain editable, exportable and reviewable. Installed model files and native helper compatibility remain intact; the core highlighting and Mac-sharing setup does not require AI.

Standalone prototype/native tests and evaluation tools remain in the repository for research. `tests/recall-ui.test.js` exercises the retired recall-control module directly; it does not claim those controls are available in the production editor. `scripts/browser-recall-smoke.js` describes the previous UI and is retired. Verify the supported UI with:

```sh
node scripts/browser-smoke.js /Applications/Helium.app/Contents/MacOS/Helium --editor
node scripts/firefox-smoke.js /Applications/Zen.app/Contents/MacOS/zen --study-sheets --external --editor
```

Both use disposable profiles and authored assistant responses. They verify transport, explicit approval and data preservation; they do not establish AI teaching quality. Native inference research remains available through `scripts/evaluate-learning-quality.js`, `scripts/evaluate-expression-recall.js` and the recorded fixtures. See the [0.7.0 quality plan](docs/0.7-ai-quality-plan.md), [study-sheet trials](docs/evaluations/study-sheet-model-results.json) and [larger-model assessment](docs/evaluations/ai-quality-2026-10-08/assessment.md). Production stays at 0.6.0 until the agreed release gates pass.
