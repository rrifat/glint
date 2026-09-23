import { browser } from "./browser.js";
import { SYNC_KEY } from "./local-sync.js";
const $ = (id) => document.getElementById(id);
$("extension-id").textContent = browser.runtime.id;
let paused = false,
  after = 0;
async function request(message) {
  const result = await browser.runtime.sendMessage(message);
  if (!result)
    throw new Error(
      "Glint’s background script did not answer. Reload Glint on your browser’s extensions page, then close this tab and reopen Sync on this Mac from Glint.",
    );
  if (!result?.ok)
    throw new Error(result?.error || "Glint could not complete this request.");
  return result;
}
async function refresh() {
  const { status: s } = await request({ type: "sync-status" });
  paused = s.paused;
  $("connect").hidden = s.enabled;
  $("sync").hidden = $("pause").hidden = !s.enabled;
  $("pause").textContent = s.paused ? "Resume sharing" : "Pause sharing";
  $("error").textContent = s.error;
  $("status").textContent = !s.enabled
    ? "Local sharing is not connected."
    : `${s.paused ? "Sharing paused. " : ""}${
        s.pending || s.initializing || s.more
          ? `Saved locally. ${s.pending} changes awaiting sharing${s.initializing ? "; merging existing highlights" : ""}${s.more ? "; more shared changes to receive" : ""}. Use Sync now to continue a large exchange.`
          : s.lastSync
            ? `Shared successfully at ${new Date(s.lastSync).toLocaleString()}.`
            : "Ready for the first exchange."
      } ${s.conflicts} preserved conflicting versions.`;
}
function action(id, fn) {
  $(id).addEventListener("click", async () => {
    $(id).disabled = true;
    $("error").textContent = "";
    try {
      await fn();
      await refresh();
    } catch (error) {
      $("error").textContent = error.message;
    } finally {
      $(id).disabled = false;
    }
  });
}
action("connect", async () => {
  // Request optional permission directly within the click gesture.
  if (
    !(await browser.permissions.request({ permissions: ["nativeMessaging"] }))
  )
    throw new Error(
      "Local sharing needs permission to communicate with the installed Glint helper.",
    );
  await request({ type: "sync-connect" });
  await request({ type: "sync-now" });
});
action("sync", () => request({ type: "sync-now" }));
action("pause", () => request({ type: "sync-pause", paused: !paused }));
action("export", () =>
  browser.tabs.create({ url: browser.runtime.getURL("transfer.html") }),
);
action("review", async () => {
  const result = await request({ type: "sync-conflicts", after });
  $("conflicts").replaceChildren();
  if (!result.conflicts.length) {
    $("conflicts").textContent =
      "No more preserved versions. Click again to start from the beginning.";
    after = 0;
  }
  for (const item of result.conflicts) {
    after = item.seq;
    const card = document.createElement("article");
    const reason = document.createElement("p"),
      quote = document.createElement("blockquote"),
      note = document.createElement("p"),
      restore = document.createElement("button");
    reason.textContent = item.reason;
    quote.textContent = item.row.anchor.exact;
    note.textContent = `Note: ${item.row.note || "(empty)"} — Colour: ${item.row.color}`;
    restore.textContent = "Restore as a new highlight";
    restore.addEventListener("click", async () => {
      restore.disabled = true;
      try {
        const annotation = {
          ...item.row,
          id: crypto.randomUUID(),
          createdAt: Date.now(),
        };
        await request({
          type: "save",
          conversation: annotation.conversation,
          annotation,
        });
        restore.textContent = "Restored as a new highlight";
      } catch (error) {
        $("error").textContent = error.message;
        restore.disabled = false;
      }
    });
    card.append(reason, quote, note, restore);
    $("conflicts").append(card);
  }
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[SYNC_KEY])
    void refresh().catch((error) => {
      $("error").textContent = error.message;
    });
});
void refresh().catch((error) => {
  $("error").textContent = error.message;
});
