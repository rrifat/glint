import { reviewChanges } from "./review-service.js";
import { REVIEW_EVENTS_KEY, ensureReviewMigration } from "./review-data.js";
import { enrichContext } from "./context-enrichment.js";
import { backgroundFeatures } from "./background-features.js";
import {
  COLLECTIONS_KEY,
  MEMBERSHIPS_KEY,
  ORGANISATION_BACKUP_KEY,
  ensureOrganisationMigration,
  validateOrganisationFields,
} from "./organisation-data.js";
import {
  organisationChanges,
  removeHighlightMemberships,
} from "./organisation-service.js";
import { keyFor, readConversation, LIBRARY_KEY, summarize } from "./storage.js";
import { isColor, colorValue } from "./colors.js";
import {
  COLOUR_LABELS_KEY,
  normaliseColourLabels,
  clipLabel,
} from "./colour-filter.js";
import { browser, onMessage } from "./browser.js";
import { createBackup, importChanges, validateBackup } from "./transfer.js";
import { adapterFor, stableConversationIdentity } from "./adapters.js";
import { ensureIdentityMigration } from "./identity-migration.js";
import { recover } from "./recovery-background.js";
import { linkSource } from "./source-link.js";
import { createLocalSync } from "./local-sync.js";
import {
  SAVED_COLORS_KEY,
  customColors,
  readSavedColors,
} from "./saved-colors.js";
let queue = Promise.resolve();
function serial(work) {
  const task = queue.then(work);
  queue = task.catch(() => {});
  return task;
}
const sync = createLocalSync(browser, serial);
const syncUI = (sender) =>
  ["sidebar.html", "sync.html"].some(
    (file) => sender?.url?.split("?")[0] === browser.runtime.getURL(file),
  );
async function librarySummaries() {
  const existing = (await browser.storage.local.get(LIBRARY_KEY))[LIBRARY_KEY];
  if (existing) {
    let changed = false;
    const summaries = [];
    for (const summary of existing) {
      if (
        Number.isSafeInteger(summary.activeCount) &&
        Number.isSafeInteger(summary.archivedCount) &&
        summary.colourCounts && typeof summary.colourCounts === "object" && !Array.isArray(summary.colourCounts)
      )
        summaries.push(summary);
      else {
        const fresh = summarize(
          summary.conversation,
          await readConversation(summary.conversation),
        );
        if (fresh) summaries.push(fresh);
        changed = true;
      }
    }
    if (changed) await browser.storage.local.set({ [LIBRARY_KEY]: summaries });
    return summaries;
  }
  const data = await browser.storage.local.get(null);
  const summaries = Object.entries(data)
    .filter(([key]) => key.startsWith("annotations:"))
    .map(([key, rows]) => summarize(key.slice("annotations:".length), rows))
    .filter(Boolean);
  await browser.storage.local.set({ [LIBRARY_KEY]: summaries });
  return summaries;
}
async function openSavedHighlight(msg, sender) {
  if (!syncUI(sender)) throw new Error("Open saved highlights from Glint.");
  if (typeof msg.conversation !== "string" || typeof msg.id !== "string")
    throw new Error("Invalid highlight.");
  const row = await serial(async () => {
    await ensureIdentityMigration(browser.storage.local);
    return (await readConversation(msg.conversation)).find(
      (item) => item.id === msg.id,
    );
  });
  if (!row) throw new Error("This highlight no longer exists.");
  if (!/^https?:\/\//.test(row.url))
    throw new Error("The saved page URL is unavailable.");
  const tab = await browser.tabs.create({ url: row.url });
  return new Promise((resolve) => {
    let done = false;
    let checking = false;
    let attempts = 0;
    let retryTimer;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      clearTimeout(retryTimer);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.tabs.onRemoved.removeListener(onRemoved);
      resolve(result);
    };
    const attempt = async () => {
      if (done || checking) return;
      checking = true;
      attempts++;
      try {
        const result = await browser.tabs.sendMessage(tab.id, {
          type: "scroll",
          id: row.id,
          notify: true,
        });
        if (result) finish({ jumped: !!result.ok, reason: result.reason });
      } catch {
        // The content script may not be ready until the page finishes loading.
      } finally {
        checking = false;
        if (!done && attempts < 4)
          retryTimer = setTimeout(() => void attempt(), 250 * attempts);
      }
    };
    const onUpdated = (id, info) => {
      if (id === tab.id && info.status === "complete") void attempt();
    };
    const onRemoved = (id) => {
      if (id === tab.id)
        finish({ jumped: false, reason: "The page was closed." });
    };
    const timeout = setTimeout(
      () =>
        finish({
          jumped: false,
          reason: "The page did not finish loading in time.",
        }),
      20000,
    );
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.tabs.onRemoved.addListener(onRemoved);
    void attempt();
  });
}
onMessage((msg, sender) => {
  if (msg?.type === "background-features") {
    if (
      !syncUI(sender) ||
      sender?.url?.split("?")[0] !== browser.runtime.getURL("sidebar.html")
    )
      return Promise.reject(
        new Error("Open Glint to check available features."),
      );
    return Promise.resolve({ ok: true, capabilities: backgroundFeatures });
  }
  if (msg?.type === "open-organiser")
    return serial(async () => {
      const tab = sender?.tab;
      if (
        !tab?.id ||
        !/^https?:\/\//.test(tab.url) ||
        adapterFor(tab.url).identity(tab.url) !== msg.conversation
      )
        throw new Error("The page changed. Select the saved highlight again.");
      const row = (await readConversation(msg.conversation)).find(
        (a) => a.id === msg.id,
      );
      if (!row) throw new Error("This highlight no longer exists.");
      await browser.tabs.create({
        url: browser.runtime.getURL(
          `sidebar.html?tab=${tab.id}&edit=${encodeURIComponent(row.id)}`,
        ),
      });
      return { ok: true };
    });
  if (msg?.type?.startsWith("sync-")) {
    if (!syncUI(sender))
      return Promise.reject(new Error("Open local sync from Glint."));
    if (msg.type === "sync-now")
      return sync.run().then((status) => ({ ok: true, status }));
    if (msg.type === "sync-conflicts") return sync.conflicts(msg.after);
    return serial(async () => {
      if (msg.type === "sync-connect") {
        await ensureIdentityMigration(browser.storage.local);
        return { ok: true, status: await sync.connect() };
      }
      if (msg.type === "sync-pause")
        return { ok: true, status: await sync.pause(msg.paused) };
      if (msg.type === "sync-status")
        return { ok: true, status: await sync.status() };
      throw new Error("Unknown sync command");
    }).then((result) => {
      if (msg.type !== "sync-status") void sync.run();
      return result;
    });
  }
  if (
    ![
      "save",
      "organisation",
      "review",
      "context-preview",
      "context-confirm",
      "saved-colors",
      "delete-saved-color",
      "colour-labels",
      "update",
      "delete",
      "load",
      "library",
      "open-highlight",
      "export",
      "import",
      "recovery-preview",
      "recovery-confirm",
      "source-link-preview",
      "source-link-confirm",
    ].includes(msg?.type)
  )
    return;
  if (msg.type === "open-highlight")
    return openSavedHighlight(msg, sender).then((result) => ({
      ok: true,
      ...result,
    }));
  const task = serial(async () => {
    await ensureIdentityMigration(browser.storage.local);
    if (msg.type === "review") {
      if (
        !syncUI(sender) ||
        sender?.url?.split("?")[0] !== browser.runtime.getURL("sidebar.html")
      )
        throw new Error("Review highlights from Glint.");
      const changes = await reviewChanges(browser.storage.local, msg);
      if (Object.keys(changes).length) {
        await ensureReviewMigration(browser.storage.local);
        await sync.commit(changes);
      }
      return;
    }
    if (["context-preview", "context-confirm"].includes(msg.type)) {
      return enrichContext(msg, sender, async (changes) => {
        await ensureOrganisationMigration(browser.storage.local);
        await sync.commit(changes);
      });
    }
    if (msg.type === "organisation") {
      if (
        !syncUI(sender) ||
        sender?.url?.split("?")[0] !== browser.runtime.getURL("sidebar.html")
      )
        throw new Error("Organise highlights from Glint’s popup or sidebar.");
      const result = await organisationChanges(browser.storage.local, msg);
      if (Object.keys(result.changes).length) {
        await ensureOrganisationMigration(browser.storage.local);
        await sync.commit(result.changes);
      }
      const { changes: _changes, ...response } = result;
      return response;
    }
    if (msg.type === "delete-saved-color") {
      const [color] = customColors([msg.color]);
      if (!color) throw new Error("Invalid custom colour");
      const colors = await readSavedColors(browser.storage.local);
      await sync.commit({
        [SAVED_COLORS_KEY]: colors.filter((saved) => saved !== color),
      });
      return;
    }
    if (msg.type === "colour-labels") {
      // Partial update: { colour: name }, where an empty name clears it.
      if (
        !msg.labels ||
        typeof msg.labels !== "object" ||
        Array.isArray(msg.labels) ||
        Object.entries(msg.labels).some(
          ([colour, label]) => !isColor(colour) || typeof label !== "string",
        )
      )
        throw new Error("Invalid colour name.");
      const labels = normaliseColourLabels(
        (await browser.storage.local.get(COLOUR_LABELS_KEY))[COLOUR_LABELS_KEY],
      );
      for (const [colour, label] of Object.entries(msg.labels)) {
        if (clipLabel(label)) labels[colorValue(colour)] = clipLabel(label);
        else delete labels[colorValue(colour)];
      }
      if (Object.keys(labels).length > 128)
        throw new Error(
          "Up to 128 colours can have names. Clear an unused name first.",
        );
      await sync.commit({ [COLOUR_LABELS_KEY]: labels });
      return { labels };
    }
    if (msg.type === "saved-colors") {
      const colors = await readSavedColors(browser.storage.local);
      const stored = (await browser.storage.local.get(SAVED_COLORS_KEY))[
        SAVED_COLORS_KEY
      ];
      if (!Array.isArray(stored))
        await sync.commit({ [SAVED_COLORS_KEY]: colors });
      return { colors };
    }
    if (msg.type === "recovery-preview" || msg.type === "recovery-confirm")
      return recover(msg, sender, sync.commit);
    if (
      msg.type === "source-link-preview" ||
      msg.type === "source-link-confirm"
    )
      return linkSource(msg, sender, sync.commit);
    if (msg.type === "load") {
      if (
        typeof msg.conversation !== "string" ||
        typeof msg.url !== "string" ||
        adapterFor(msg.url).identity(msg.url) !== msg.conversation
      )
        throw new Error("Invalid conversation URL.");
      const rows = await readConversation(msg.conversation);
      let changed = false;
      for (const row of rows) {
        if (row.url !== msg.url) {
          row.originalUrl ||= row.url;
          row.url = msg.url;
          changed = true;
        }
        if (msg.title && row.title !== msg.title) {
          row.title = msg.title;
          changed = true;
        }
      }
      if (changed) {
        const changes = { [keyFor(msg.conversation)]: rows };
        const index = (await browser.storage.local.get(LIBRARY_KEY))[
          LIBRARY_KEY
        ];
        if (index) {
          const summaries = index.filter(
            (item) => item.conversation !== msg.conversation,
          );
          const summary = summarize(msg.conversation, rows);
          if (summary) summaries.push(summary);
          changes[LIBRARY_KEY] = summaries;
        }
        await browser.storage.local.set(changes);
      }
      return { rows };
    }
    if (msg.type === "export" || msg.type === "import") {
      if (
        sender?.url?.split("?")[0] !== browser.runtime.getURL("transfer.html")
      )
        throw new Error("Open Export & transfer from Glint.");
      if (msg.type === "export") {
        if (msg.beforeOrganisation) {
          const snapshot = (
            await browser.storage.local.get(ORGANISATION_BACKUP_KEY)
          )[ORGANISATION_BACKUP_KEY];
          if (!snapshot)
            throw new Error(
              "No pre-upgrade backup is needed yet. Download a current Glint backup instead.",
            );
          return { backup: createBackup(snapshot.data) };
        }
        const data = await browser.storage.local.get(
          typeof msg.conversation === "string" && msg.conversation
            ? keyFor(msg.conversation)
            : null,
        );
        if (msg.conversation)
          Object.assign(
            data,
            await browser.storage.local.get([
              COLLECTIONS_KEY,
              MEMBERSHIPS_KEY,
              REVIEW_EVENTS_KEY,
              COLOUR_LABELS_KEY,
            ]),
          );
        return { backup: createBackup(data) };
      }
      // Validate before reading/writing. One queued storage write also updates the library index.
      const merge = await importChanges(msg.backup, () =>
        browser.storage.local.get(null),
      );
      if (Object.keys(merge.changes).length) {
        if (msg.backup.version >= 4)
          await ensureOrganisationMigration(browser.storage.local);
        await sync.commit(merge.changes);
      }
      return {
        added: merge.added,
        skipped: merge.skipped,
        collectionsAdded: merge.collectionsAdded,
        membershipsAdded: merge.membershipsAdded,
        labelsAdded: merge.labelsAdded,
      };
    }
    if (msg.type === "library") {
      return { summaries: await librarySummaries() };
    }
    if (typeof msg.conversation !== "string")
      throw new Error("Missing conversation");
    const rows = await readConversation(msg.conversation);
    if (msg.type === "save") {
      const a = msg.annotation;
      if (
        !a?.anchor?.exact ||
        !isColor(a.color) ||
        a.conversation !== msg.conversation ||
        (stableConversationIdentity(a.url) &&
          stableConversationIdentity(a.url) !== msg.conversation)
      )
        throw new Error("Invalid annotation");
      rows.push(
        validateBackup({
          format: "glint-backup",
          version: 6,
          reviewEvents: [],
          annotations: [a],
          collections: [],
          memberships: [],
        })[0],
      );
    } else {
      const i = rows.findIndex((a) => a.id === msg.id);
      if (i < 0)
        throw new Error(
          "This highlight no longer exists. Refresh the page and try again.",
        );
      if (msg.type === "delete") rows.splice(i, 1);
      else {
        if (msg.color !== undefined) {
          if (!isColor(msg.color)) throw new Error("Invalid colour");
          rows[i].color = msg.color;
        }
        if (typeof msg.note === "string") rows[i].note = msg.note;
        if (msg.context !== undefined || msg.archived !== undefined) {
          if (!syncUI(sender))
            throw new Error("Edit organisation data from Glint.");
          Object.assign(rows[i], validateOrganisationFields(msg));
          await ensureOrganisationMigration(browser.storage.local);
        }
      }
    }
    const index = (await browser.storage.local.get(LIBRARY_KEY))[LIBRARY_KEY];
    const changes = { [keyFor(msg.conversation)]: rows };
    if (msg.type === "delete")
      await removeHighlightMemberships(
        browser.storage.local,
        changes,
        msg.conversation,
        msg.id,
      );
    const appliedColor = msg.type === "save" ? msg.annotation.color : msg.color;
    if (customColors([appliedColor]).length) {
      changes[SAVED_COLORS_KEY] = customColors([
        ...(await readSavedColors(browser.storage.local)),
        appliedColor,
      ]);
    }
    if (index) {
      const summaries = index.filter(
        (item) => item.conversation !== msg.conversation,
      );
      const summary = summarize(msg.conversation, rows);
      if (summary) summaries.push(summary);
      changes[LIBRARY_KEY] = summaries;
    }
    await sync.commit(changes);
  });
  return task.then((result) => {
    if (
      [
        "save",
        "organisation",
        "review",
        "context-confirm",
        "update",
        "delete",
        "import",
        "recovery-confirm",
        "source-link-confirm",
        "delete-saved-color",
        "saved-colors",
        "colour-labels",
      ].includes(msg.type)
    )
      void sync.run();
    return { ok: true, ...result };
  });
});
browser.runtime.onStartup?.addListener(() => void sync.run());
browser.windows?.onFocusChanged?.addListener((id) => {
  if (id !== -1) void sync.run();
});
browser.tabs?.onActivated?.addListener(() => void sync.run());
async function highlight(tab) {
  if (tab?.id)
    await browser.tabs
      .sendMessage(tab.id, { type: "highlight" })
      .catch(() => {});
}
browser.commands.onCommand.addListener(async (command) => {
  if (command === "highlight-selection")
    await highlight(
      (await browser.tabs.query({ active: true, currentWindow: true }))[0],
    );
});
browser.runtime.onInstalled.addListener(() => {
  browser.contextMenus.create({
    id: "highlight",
    title: "Highlight selection",
    contexts: ["selection"],
  });
});
browser.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "highlight") void highlight(tab);
});
browser.webNavigation.onHistoryStateUpdated.addListener(
  ({ tabId, frameId }) => {
    if (frameId === 0)
      browser.tabs.sendMessage(tabId, { type: "navigate" }).catch(() => {});
  },
);
