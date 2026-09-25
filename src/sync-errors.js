// Keep raw diagnostics available without making them the primary user instruction.
export function syncError(value) {
  const raw = value?.message || String(value || "");
  if (!raw) return null;
  let title = "Sharing needs attention",
    message = raw,
    action = "retry";
  if (
    /host.*not found|no such native application|not registered|native messaging host.*not.*exist/i.test(
      raw,
    )
  ) {
    title = "Set up Glint for this browser";
    message =
      "Open Glint for Mac and choose Set up browsers or Repair browser connections. Then return here and try again.";
    action = "setup";
  } else if (
    /forbidden|access.*denied|not.*allowed.*native|disallowed.*native/i.test(
      raw,
    )
  ) {
    title = "Repair this browser’s connection";
    message =
      "Open the latest Glint for Mac and repair browser connections. If this browser is managed by your organization, its policy may also need to allow Glint.";
    action = "setup";
  } else if (/permission/i.test(raw)) {
    title = "Allow Glint to connect";
    message =
      "Choose Connect this browser and allow communication with Glint for Mac when your browser asks.";
    action = "permission";
  } else if (/protocol|schema|update Glint/i.test(raw)) {
    title = "Update Glint for Mac";
    message =
      "Install the latest Glint extension and Glint for Mac, then run the Mac app’s setup again. Your saved highlights will be kept.";
    action = "setup";
  } else if (/background script did not answer/i.test(raw)) {
    title = "Reload Glint";
    message =
      "Reload Glint on your browser’s extensions page, then close this tab and reopen Sync on this Mac.";
  } else if (/has not exposed native messaging/i.test(raw)) {
    title = "Reload Glint";
    message =
      "Update and reload Glint on your browser’s extensions page. Accept the native messaging permission if the browser asks, then reopen Sync on this Mac.";
  } else if (
    /native host.*exited|communicating with.*native|native.*disconnected/i.test(
      raw,
    )
  ) {
    title = "Glint for Mac could not respond";
    message =
      "Try again. If this continues, open Glint for Mac and repair browser connections. Your pending changes remain saved in this browser.";
    action = "setup";
  }
  return { title, message, action, raw };
}
