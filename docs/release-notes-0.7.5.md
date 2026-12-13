# Glint 0.7.5

- You can now highlight in ChatGPT's side chat. Glint used to treat the whole right-hand panel as an unknown preview and refused with "This preview cannot be identified safely." A side chat is now read like the main conversation: highlights save, draw and come back after a reload. Other content in that panel, and ChatGPT file previews, are handled as before.
- `scripts/diagnose-selection.js` also reports the message ID attributes, panel type and app-shell area Glint uses to decide where a selection belongs. It still reports structure and counts only, never page text.

## Updating

The Firefox XPI is an unsigned preview for temporary loading. In Chromium, extract the ZIP, replace the unpacked extension files and press **Reload** on Glint's extensions page, then reload open ChatGPT tabs. Glint for Mac, stored highlights and extension permissions are unchanged.

## Verification

The 146 automated tests (including a new side-chat test that fails on 0.7.4) and the Zen and Helium browser smoke suites passed. The fix was confirmed on signed-in ChatGPT. Gemini side panels have not been inspected.
