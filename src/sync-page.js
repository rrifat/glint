import { browser } from "./browser.js";
import { mountSyncPage } from "./sync-ui.js";
mountSyncPage({
  browser,
  document,
  window,
  downloadURL: GLINT_MAC_DOWNLOAD_URL,
});
