# Glint 0.7.3

## Fixed

- **Copy and ⋯ on every popup highlight.** The toolbar popup's This page view showed plain quotes, so its highlights had no copy button or **⋯** menu; those only appeared after a search. The popup keeps its colour groups, but each highlight is now the same card as in the sidebar: the copy button, the **⋯** menu (Edit note and colour, Select, Source and context, Open original page, Archive and Remove highlight), and the saving time. Click the quote to go to the passage, as before.

## Updating

Same as 0.7.2: install `glint-0.7.3-firefox.xpi` over the existing Glint in Firefox/Zen; in Chromium browsers replace the unpacked folder with `glint-0.7.3-chromium.zip` and press **Reload** on Glint in the extensions page. No storage, sync or permission change. Glint for Mac is unchanged from 0.7.0.

## Checks

144 automated tests (including a new popup card test), syntax and whitespace checks, and a headless Helium render of the popup with sample data. Installed-extension smoke tests do not open the popup.
