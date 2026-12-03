# Glint 0.7.2

## Added

- **Copy a highlight from its card.** Every card in the popup and sidebar (This page, Library and search results) has a copy button beside its **⋯** menu. One click copies that highlight's text exactly as it was saved, including line breaks, without its note, page title or source. "Copied" appears briefly beside the button, or "Could not copy" if the browser blocks the clipboard. To copy several highlights together with their sources, **Select → Copy or export** works as before.

## Updating

Same as 0.7.1: install `glint-0.7.2-firefox.xpi` over the existing Glint in Firefox/Zen; in Chromium browsers replace the unpacked folder with `glint-0.7.2-chromium.zip` and press **Reload** on Glint in the extensions page. No storage, sync or permission change. Glint for Mac is unchanged from 0.7.0.

## Checks

143 automated tests (including new card copy tests), syntax and whitespace checks, and Helium / Chromium 158 and Zen 1.24.3b installed-extension smoke tests. The smoke tests do not click the copy button itself.
