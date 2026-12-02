# Glint 0.7.0

Glint 0.7.0 is a cleaner, lighter Glint. It drops features that were not earning their place, gives each colour a meaning of your choosing, and redesigns the panel around your highlights.

## New

- **A redesigned panel.** The sidebar and popup now put your highlights first: a search box and a ⋯ menu in the header, **This page** and **Library** tabs, colour chips with counts, and cards that show the colour's name, the quote, your note and when or where you saved it. Each card's ⋯ menu holds the rest: edit note and colour, select, source and context, open original page, archive and remove.
- **Library.** Every saved highlight from every page in one list, newest pages first, filtered by colour or archive.
- **Colour names that sync.** Name a colour once (for example yellow = "Ideas") and the name shows on cards, chips and the page toolbox, and follows you to your other browsers on this Mac.
- **Notes from the page.** Click a saved highlight and use the note button (**Add a note**) to write it in a box right inside the toolbox. ⌘/Ctrl+Enter saves, Escape closes.
- **A redesigned toolbox.** Yellow plus three colours you pin, your saved colours in their own grid, colour names on hover, and a handle to drag it out of the way.
- **Source and context.** New highlights keep the nearby heading and paragraphs, shown under **Source and context** on each card.
- **Search and saved colours.** Search across quotes, notes, page titles and addresses, with tolerance for typos. Custom colours you save are shared between browsers on this Mac.

## Fixed

- **Highlights on one listing appearing on another.** On pages that show different content at the same address (such as a list of projects), a highlight could appear in another item with the same words. Page highlights now need their surrounding text, or one side of it plus the same heading, to match.
- **Browser slowdown with two tabs of the same page.** Two tabs of one page (for example in split view) could rewrite each other's saved data in an endless loop. They no longer do.
- **Popup size.** The popup keeps one size: it no longer flickers when switching to Library or opens at different widths.
- **Search numbers.** Numbers in a search are matched exactly, so "2024" no longer finds "2023".
- **The search box** shows a focus ring when it has keyboard focus.

## Lighter on the browser

Glint now watches only pages that have highlights, skips work for highlights that are already drawn, and builds its toolbox only when you first select text. In a test page that keeps changing like a streaming chat answer, Glint's added script time fell from about 200 ms to 11 ms with 30 highlights, and from 22 ms to almost nothing on pages without highlights.

## Removed

- **Topics, Review and the English-learning and AI features.** Your existing data from them (topics, review questions, study sheets) is kept in storage, backups and sync; it is just no longer shown. The last version with those features is tagged `archive/ai-learning-2026-11-30`.

## Updating

- **Firefox / Zen:** install `glint-0.7.0-firefox.xpi` over the existing Glint. Do not remove the old one first.
- **Chromium browsers (Helium, Chrome, Vivaldi…):** replace the unpacked folder with the contents of `glint-0.7.0-chromium.zip`, then press **Reload** on Glint in the browser's extensions page.
- **Glint for Mac (sync):** open the new `glint-0.7.0-macos-universal-preview.zip` app and run setup again. Update all connected browsers and Glint for Mac together: the first colour name shared moves the shared database to schema 7 (a backup named `<database>.before-labels.sqlite` is saved first), and older versions refuse it rather than lose names.
- Reload pages that were already open so they use the new version.

Your highlights are not changed by the update. Upgrades from 0.6.0 and from the last Topics/Review build were tested: highlights, notes, colours, archive state, topic memberships and review questions all carried over.

## Known limits

- These are preview packages: the Firefox package is unsigned and Glint for Mac is not notarized. Nothing has been published to an extension store.
- Glint's matching on signed-in Claude, Gemini and DeepSeek pages has not been rechecked against their current layouts.
- Screen-reader and touch use have not been tested.

## Checks run for this release

- 139 automated tests, syntax and whitespace checks.
- Installed-extension smoke tests in Helium (Chromium 158) and Zen 1.24.3b, and the Zen ↔ Helium sync test through Glint for Mac.
- Upgrade tests in a disposable Helium profile from 0.6.0 and from the last Topics/Review build.
- A 1,000-highlight library over 200 pages: Library opens in about 65 ms the first time (while it builds its index) and 10–30 ms afterwards; "Show 25 more" in about 15 ms; an exact search across everything in about 260 ms; the panel used about 1 MB of JavaScript memory.
- A keyboard-only pass over the sidebar: every control reachable with Tab and showing a focus ring; menus open with Enter, move with the arrow keys and close with Escape, returning focus.
