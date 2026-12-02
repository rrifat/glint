# Glint 0.7.1

## Fixed

- **Highlights in side chats and document panels.** On Claude (and any site whose side panel opens as a dialog), a passage highlighted in the side chat showed "Highlight saved, but the passage is ambiguous or unavailable" and appeared only later, in the main conversation. The panel repeats text from the conversation behind it, so the passage was on the page twice with the same surrounding words, and Glint refused to guess between the copies. While a panel is open, Glint now looks in the panel first and then in the rest of the page: a highlight made in the panel is drawn there and moves back to the conversation when the panel closes, and highlights made in the conversation also show in the panel's copy. Identical passages outside a panel are still refused rather than guessed. Saved highlights are not changed.

## Added

- `scripts/diagnose-selection.js`, a console snippet for reporting how a page around a selection is built (structure and counts only, never the page's text), for diagnosing highlights that will not draw.

## Updating

Same as 0.7.0: install `glint-0.7.1-firefox.xpi` over the existing Glint in Firefox/Zen; in Chromium browsers replace the unpacked folder with `glint-0.7.1-chromium.zip` and press **Reload** on Glint in the extensions page. Reload open pages afterwards. Glint for Mac is unchanged from 0.7.0.

## Checks

141 automated tests (including a test recreating Claude's side chat, which fails on 0.7.0), syntax and whitespace checks, and Helium / Chromium 158 and Zen 1.24.3b installed-extension smoke tests. Confirmed working by the user on signed-in Claude. ChatGPT and Gemini side panels have not been inspected.
