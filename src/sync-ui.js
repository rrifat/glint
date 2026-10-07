import { copyLearningSheet } from "./learning-data.js";
import { SYNC_KEY } from "./local-sync.js";
import { syncError } from "./sync-errors.js";
import { createSyncSession, hasSyncWork } from "./sync-session.js";

export function mountSyncPage({ browser, document, window, downloadURL = "" }) {
  const $ = (id) => document.getElementById(id);
  const actions = new Set();
  let current = { enabled: false },
    transientError = null,
    busy = false;
  let supported = false,
    disposed = false,
    after = 0,
    refreshing = null,
    refreshAgain = false;
  $("extension-id").textContent = browser.runtime.id;
  if (downloadURL) {
    $("download").href = downloadURL;
    $("download").hidden = false;
    $("download-note").hidden = true;
  }
  async function request(message) {
    const result = await browser.runtime.sendMessage(message);
    if (!result)
      throw new Error(
        "Glint’s background script did not answer. Reload Glint on your browser’s extensions page, then close this tab and reopen Sync on this Mac from Glint.",
      );
    if (!result.ok)
      throw new Error(result.error || "Glint could not complete this request.");
    return result;
  }
  function render(status = current) {
    if (disposed) return;
    current = status;
    const issue = syncError(transientError || status.error);
    $("connect").hidden = status.enabled && issue?.action !== "permission";
    $("connect").disabled = !supported || busy || actions.has("connect");
    $("sync").hidden = $("pause").hidden = !status.enabled;
    $("sync").disabled = !supported || busy || actions.has("sync");
    $("pause").disabled = actions.has("pause");
    $("sync").textContent = busy ? "Sharing…" : "Sync now";
    $("pause").textContent = status.paused ? "Resume sharing" : "Pause sharing";
    $("local-sharing").setAttribute("aria-busy", String(busy));
    $("setup").hidden =
      !supported || (status.enabled && issue?.action !== "setup");
    $("error").hidden = !issue;
    $("error-title").textContent = issue?.title || "";
    $("error-message").textContent = issue?.message || "";
    $("error-detail").textContent = issue?.raw || "No error reported.";
    $("review").disabled =
      !status.enabled || !supported || actions.has("review");
    $("conflict-count").textContent =
      `${status.conflicts || 0} preserved versions.`;
    $("status").textContent = !supported
      ? "Local sharing is available on macOS. You can still export or transfer your highlights on this device."
      : issue
        ? "Your highlights are saved in this browser. Sharing needs attention."
        : !status.enabled
          ? "Ready to connect after Mac setup."
          : status.paused
            ? "Sharing paused. Changes remain saved locally until you resume."
            : busy || hasSyncWork(status)
              ? `Sharing highlights. ${status.pending || 0} changes queued${status.initializing ? "; merging existing highlights" : ""}. Keep this page open to finish. If you leave, sharing continues with your next browser activity.`
              : status.lastSync
                ? `Shared successfully at ${new Date(status.lastSync).toLocaleString()}.`
                : "Connected. Ready to share highlights.";
  }
  function showError(error) {
    transientError = error;
    render();
  }
  const session = createSyncSession({
    request,
    visible: () =>
      supported && !disposed && document.visibilityState !== "hidden",
    onStatus: render,
    onError: showError,
    onBusy(value) {
      busy = value;
      render();
    },
  });
  function refresh() {
    refreshAgain = true;
    if (refreshing) return refreshing;
    refreshing = (async () => {
      do {
        refreshAgain = false;
        const { status } = await request({ type: "sync-status" });
        render(status);
      } while (refreshAgain && !disposed);
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }
  function action(id, fn) {
    $(id).addEventListener("click", async () => {
      if (actions.has(id)) return;
      actions.add(id);
      $(id).disabled = true;
      transientError = null;
      try {
        await fn();
        await refresh();
      } catch (error) {
        showError(error);
      } finally {
        actions.delete(id);
        $(id).disabled = false;
        render();
      }
    });
  }
  action("connect", async () => {
    if (!supported) return;
    // Firefox requests its optional permission in the click gesture. Chromium
    // includes it in required permissions and must not request it again.
    if (
      browser.runtime
        .getManifest()
        .optional_permissions?.includes("nativeMessaging")
    ) {
      if (
        !(await browser.permissions.request({
          permissions: ["nativeMessaging"],
        }))
      )
        throw new Error(
          "Permission to communicate with Glint for Mac was not granted.",
        );
    }
    const { status } = await request({ type: "sync-connect" });
    render(status);
    await session.run();
  });
  action("sync", () => session.run());
  action("pause", async () => {
    session.stop();
    const { status } = await request({
      type: "sync-pause",
      paused: !current.paused,
    });
    render(status);
    if (!status.paused) await session.run();
  });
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
        quote = document.createElement("blockquote");
      const note = document.createElement("p"),
        restore = document.createElement("button");
      reason.textContent = item.reason;
      if (item.row.organisationEntity) {
        quote.textContent = item.row.organisationEntity === "collection" ? item.row.name : "Collection membership";
        note.textContent = item.row.organisationEntity === "collection"
          ? `Description: ${item.row.description || "(empty)"}`
          : `Highlight: ${item.row.highlightId} — Collection: ${item.row.collectionId} — ${item.row.active ? "Added" : "Removed"}`;
        const details = document.createElement("pre");
        details.textContent = JSON.stringify(item.row, null, 2);
        card.append(reason, quote, note, details);
        $("conflicts").append(card);
        continue;
      }
      quote.textContent = item.row.anchor.exact;
      note.textContent = `Note: ${item.row.note || "(empty)"} — Colour: ${item.row.color}`;
      restore.textContent = "Restore as a new highlight";
      restore.addEventListener("click", async () => {
        restore.disabled = true;
        try {
          const annotation = {
            ...item.row,
            id: crypto.randomUUID(),
            ...(item.row.learningSheet ? { learningSheet: copyLearningSheet(item.row.learningSheet) } : {}),
            createdAt: Date.now(),
          };
          await request({
            type: "save",
            conversation: annotation.conversation,
            annotation,
          });
          restore.textContent = "Restored as a new highlight";
        } catch (error) {
          showError(error);
          restore.disabled = false;
        }
      });
      card.append(reason, quote, note, restore);
      $("conflicts").append(card);
    }
  });
  function changed(changes, area) {
    if (area === "local" && changes[SYNC_KEY]) void refresh().catch(showError);
  }
  async function foreground() {
    if (document.visibilityState === "hidden" || disposed) {
      session.stop();
      return;
    }
    try {
      await refresh();
      if (supported && current.enabled && !current.paused) {
        transientError = null;
        await session.run();
      }
    } catch (error) {
      showError(error);
    }
  }
  function dispose() {
    disposed = true;
    session.stop();
    browser.storage.onChanged.removeListener(changed);
    window.removeEventListener("focus", foreground);
    window.removeEventListener("pagehide", dispose);
    document.removeEventListener("visibilitychange", foreground);
  }
  browser.storage.onChanged.addListener(changed);
  window.addEventListener("focus", foreground);
  window.addEventListener("pagehide", dispose);
  document.addEventListener("visibilitychange", foreground);
  const ready = (async () => {
    supported = (await browser.runtime.getPlatformInfo()).os === "mac";
    await foreground();
  })().catch(showError);
  return { ready, dispose };
}
