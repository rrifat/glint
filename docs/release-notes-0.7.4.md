# Glint 0.7.4

- The floating highlight toolbar now has a **Copy** button between **Note** and **Remove highlight** when editing a single saved highlight. It copies the exact saved passage and shows the result in the toolbar.
- Glint now starts and saves highlights on regular HTTP pages, where browsers don't expose the UUID API used on secure pages.

## Updating

The Firefox XPI is an unsigned preview for temporary loading. In Chromium, extract the ZIP, replace the unpacked extension files and press **Reload** on Glint's extensions page. Glint for Mac, stored highlights and extension permissions are unchanged.

## Verification

The 145 automated tests, full Zen and Helium browser smoke suites, and two-browser native sync smoke passed. In disposable profiles, a pointer click on Copy followed by paste reproduced the exact saved passage on both trusted loopback and regular HTTP pages in each browser.
