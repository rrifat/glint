import { makeReview } from "./review-ui.js";
import { REVIEW_EVENTS_KEY } from "./review-data.js";
import { makeReuse } from "./selected-reuse.js";
import { makeTopics, inScope, membershipLookup } from "./topic-browser.js";
import { COLLECTIONS_KEY, MEMBERSHIPS_KEY } from "./organisation-data.js";
import {
  keyFor,
  readConversation,
  loadConversation,
  highlightsChanged,
  LIBRARY_KEY,
} from "./storage.js";
import { element, reconcile, website, makeList } from "./sidebar-ui.js";
import { browser } from "./browser.js";
import { makeRecovery } from "./recovery-ui.js";
import { makeSearch } from "./sidebar-search.js";
import { SYNC_KEY } from "./local-sync.js";
import { SAVED_COLORS_KEY } from "./saved-colors.js";
import { makeColourFilter } from "./colour-filter-ui.js";
import { COLOUR_LABELS_KEY, summaryCount } from "./colour-filter.js";

const app = document.getElementById("app");
const isPopup = location.search === "?popup";
const query = new URLSearchParams(location.search);
const editorTab = /^\d+$/.test(query.get("tab") || "")
  ? Number(query.get("tab"))
  : null;
if (isPopup) document.body.classList.add("popup");
let state = { conversation: "", tabId: null, windowId: null };
let refreshVersion = 0,
  libraryVersion = 0,
  refreshTimer;
const drafts = new Map();
const reuse = makeReuse({ showError, deleteHighlights });
const handlers = {
  editId: query.get("edit"),
  selection: reuse,
  change,
  jump,
  drafts,
  sourceLink,
  enrich,
  colourLabels: () => colourFilter.labels(),
  organisationSaved: async () => {
    await refresh();
    search.refresh();
    await topics.refresh();
  },
};
let activeView = "sources",
  archiveFilter = "active";
const header = element("header");
const top = element("div", { className: "header-top" });
top.append(element("span", { className: "eyebrow", text: "GLINT" }));
if (
  browser.sidebarAction ||
  (isPopup ? browser.sidePanel?.open : browser.sidePanel?.close)
) {
  top.append(
    element("button", {
      className: "panel-button",
      text: isPopup ? "Open sidebar" : "Close sidebar",
      on: {
        click: () => {
          try {
            const panels = browser.sidebarAction || browser.sidePanel;
            // Firefox sidebarAction.open/close take no arguments. Chromium's
            // sidePanel API needs a window context for both operations.
            const action = browser.sidebarAction
              ? isPopup
                ? panels.open()
                : panels.close()
              : isPopup
                ? panels.open({ windowId: state.windowId })
                : panels.close({ windowId: state.windowId });
            action
              .then(() => {
                if (isPopup) window.close();
              })
              .catch(showError);
          } catch (error) {
            showError(error);
          }
        },
      },
    }),
  );
}
header.append(
  top,
  element("h1", { text: "Your highlights" }),
  element("p", { className: "intro", text: "Keep what catches your eye." }),
);
const content = element("main", { className: "content" });
const notice = element("p", {
  className: "notice",
  attrs: { role: "status", hidden: "" },
});
const current = element("section", { className: "current" });
const currentHeading = element("h2", { text: "Current conversation" });
const currentCount = element("span", { className: "count" });
currentHeading.append(currentCount);
const source = element("p", { className: "website-name" });
const title = element("p", { className: "page-title" });
const empty = element("div", {
  className: "empty",
  text: "Select a passage to keep it here.",
});
empty.append(
  element("small", { text: "Pick a colour, or press Alt + Shift + H." }),
);
let currentList = makeList({ ...handlers, current: true });
current.append(currentHeading, source, title, empty, currentList.node);
const library = element("details", { className: "library" });
const librarySummary = element("summary", { text: "Saved websites" });
const libraryBody = element("div");
library.append(librarySummary, libraryBody);
const navigation = element("nav", {
  className: "view-navigation",
  attrs: { "aria-label": "Highlight views" },
});
const sourceButton = element("button", {
  text: "Sources",
  attrs: { "aria-pressed": "true" },
});
const reviewButton = element("button", {
  text: "Review",
  attrs: { "aria-pressed": "false" },
});
const review = makeReview({ showError, jump });
const topicsButton = element("button", {
  text: "Topics",
  attrs: { "aria-pressed": "false" },
});
const archiveSelect = element("select", {
  attrs: { "aria-label": "Archive filter" },
});
for (const [value, text] of [
  ["active", "Active highlights"],
  ["archived", "Archived highlights"],
  ["all", "All highlights"],
])
  archiveSelect.append(element("option", { text, attrs: { value } }));
navigation.append(sourceButton, topicsButton, reviewButton);
const topics = makeTopics({
  handlers,
  showError,
  onScope() {
    search.refresh();
  },
});
function renderView() {
  document.body.dataset.view = activeView;
  current.hidden = activeView !== "sources" || search.active();
  library.hidden = activeView !== "sources" || search.active();
  topics.node.hidden = activeView !== "topics" || search.active();
  review.node.hidden = activeView !== "review";
  search.node.hidden = colourFilter.node.hidden = activeView === "review";
  reviewButton.setAttribute("aria-pressed", String(activeView === "review"));
  sourceButton.setAttribute("aria-pressed", String(activeView === "sources"));
  topicsButton.setAttribute("aria-pressed", String(activeView === "topics"));
  reuse.refresh();
}
sourceButton.addEventListener("click", () => {
  activeView = "sources";
  review.show(false);
  topics.show(false);
  search.refresh();
  renderView();
});
topicsButton.addEventListener("click", () => {
  activeView = "topics";
  review.show(false);
  topics.show(true);
  search.refresh();
  renderView();
});
reviewButton.addEventListener("click", () => {
  activeView = "review";
  topics.show(false);
  review.show(true);
  renderView();
});
archiveSelect.addEventListener("change", () => {
  archiveFilter = archiveSelect.value;
  topics.setArchive(archiveFilter);
  scheduleRefresh();
  search.refresh();
});
const search = makeSearch({
  browser,
  handlers,
  selection: reuse,
  onActive() {
    renderView();
  },
  async filterRows() {
    const data = await browser.storage.local.get([
      COLLECTIONS_KEY,
      MEMBERSHIPS_KEY,
    ]);
    const valid = new Set(
      (data[COLLECTIONS_KEY] || []).filter((c) => !c.deleted).map((c) => c.id),
    );
    const memberships = membershipLookup(
      (data[MEMBERSHIPS_KEY] || []).filter((m) => valid.has(m.collectionId)),
    );
    const scope = {
      archive: archiveFilter,
      topic: activeView === "topics" ? topics.scope().topic : "all",
      colour: colourFilter.value(),
    };
    return (row) => inScope(row, scope, memberships);
  },
});
const colourFilter = makeColourFilter({
  archiveSelect,
  showError,
  onChange(colour) {
    topics.setColour(colour);
    search.refresh();
    scheduleRefresh();
  },
  onLabels() {
    if (currentList.node.querySelector(".highlight-card") || library.open) scheduleRefresh();
    search.refresh();
    void topics.refresh();
  },
});
const sites = new Map();
const conversations = new Map();
let summaries = [];
library.addEventListener("toggle", () => {
  if (library.open) void refreshLibrary();
  else {
    ++libraryVersion;
    summaries = [];
    sites.clear();
    conversations.clear();
    libraryBody.replaceChildren();
  }
});
const transfer = element("button", {
  className: "show-more",
  text: "Export & transfer",
  on: {
    click: async () => {
      try {
        await browser.tabs.create({
          url: browser.runtime.getURL(
            `transfer.html?conversation=${encodeURIComponent(state.conversation)}`,
          ),
        });
        if (isPopup) window.close();
      } catch (error) {
        showError(error);
      }
    },
  },
});
const recovery = makeRecovery({ showError, refresh });
const syncButton = element("button", {
  className: "show-more",
  text: "Sync on this Mac",
  on: {
    click: async () => {
      try {
        await browser.tabs.create({ url: browser.runtime.getURL("sync.html") });
        if (isPopup) window.close();
      } catch (error) {
        showError(error);
      }
    },
  },
});
const syncStatus = element("p", {
  className: "muted",
  attrs: { role: "status" },
});
function renderSync(s) {
  syncStatus.textContent = !s?.enabled
    ? ""
    : s.error
      ? "Saved locally — sharing needs attention."
      : s.paused
        ? "Local sharing paused."
        : s.pending?.length || s.bootstrap?.length || s.more
          ? "Saved locally — sharing pending."
          : s.lastSync
            ? "Shared with this Mac."
            : "Local sharing ready.";
}
void browser.storage.local
  .get(SYNC_KEY)
  .then((data) => renderSync(data[SYNC_KEY]))
  .catch(showError);
if (browser.runtime.getURL)
  void browser.runtime.sendMessage({ type: "sync-now" }).catch(showError);
content.append(
  notice,
  navigation,
  colourFilter.node,
  search.node,
  reuse.node,
  topics.node,
  review.node,
  current,
  library,
  recovery.node,
  transfer,
  syncButton,
  syncStatus,
);
app.append(header, content);
function showError(error) {
  notice.textContent = error.message || String(error);
  notice.hidden = false;
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const [tab] =
      editorTab !== null
        ? [await browser.tabs.get(editorTab)]
        : await browser.tabs.query({
            active: true,
            currentWindow: true,
          });
    const context =
      tab?.id != null
        ? await browser.tabs
            .sendMessage(tab.id, { type: "context" })
            .catch(() => null)
        : null;
    const allRows = context
      ? await loadConversation(
          context.conversation,
          tab.url,
          context.title || tab.title || "",
        )
      : [];
    const rows = allRows.filter((row) =>
      inScope(row, { archive: archiveFilter, colour: colourFilter.value() }),
    );
    if (version !== refreshVersion) return;
    colourFilter.updateRows(allRows);
    recovery.setTarget(
      context && context.supported !== false && /^https?:\/\//.test(tab.url)
        ? { tabId: tab.id, url: tab.url, conversation: context.conversation }
        : null,
    );
    if (state.conversation !== context?.conversation) {
      currentList.dispose();
      currentList.node.remove();
      currentList = makeList({ ...handlers, current: true });
      current.append(currentList.node);
    }
    state = {
      conversation: context?.conversation || "",
      tabId: tab?.id ?? null,
      windowId: tab?.windowId ?? null,
      url: tab?.url || "",
    };
    source.textContent = website(tab?.url);
    title.textContent =
      context?.title || tab?.title || "Open a web page to get started";
    title.title = title.textContent;
    currentCount.textContent = String(rows.length);
    empty.hidden = rows.length > 0;
    currentList.update(
      rows.map((row) => ({
        ...row,
        sourceStatus: context?.sourceStatuses?.[row.id],
        ...(row.recovery
          ? { recoveryStatus: context?.recoveryStatuses?.[row.id] || "missing" }
          : {}),
      })),
    );
    if (!context) {
      empty.textContent =
        "Highlights are unavailable on this page. Open a regular website to get started.";
    } else if (!rows.length) {
      empty.textContent = colourFilter.value()
        ? "No highlights match this colour in the current conversation. Choose All colours to see the other highlights."
        : archiveFilter !== "active" ? "No highlights match this view in the current conversation."
          : "Select a passage to keep it here.";
      if (!colourFilter.value() && archiveFilter === "active") empty.append(
        element("small", { text: "Pick a colour, or press Alt + Shift + H." }),
      );
    }
    if (library.open) await refreshLibrary();
    renderView();
  } catch (error) {
    if (version === refreshVersion) showError(error);
  }
}

function conversationView(summary) {
  const node = element("details", { className: "conversation" });
  const heading = element("summary");
  const name = element("span", { className: "conversation-title" });
  const count = element("span", { className: "count" });
  heading.append(name, count);
  const body = element("div", { className: "conversation-body" });
  const noMatches = element("p", { className: "muted", text: "No highlights match these filters." });
  noMatches.hidden = true;
  node.append(heading, body);
  let list = null,
    version = 0,
    record = summary;
  const view = {
    node,
    update(next) {
      record = next;
      name.textContent = next.title || next.url;
      name.title = next.url;
      count.textContent = String(next.count);
    },
    async load() {
      const token = ++version;
      if (!node.open) return;
      try {
        const rows = await readConversation(record.conversation);
        if (version !== token || !node.open || !node.isConnected) return;
        if (!list) {
          list = makeList(handlers);
          body.replaceChildren(
            element("p", {
              className: "muted",
              text: "Select a quote to open its page.",
            }),
            noMatches,
            list.node,
          );
        }
        const filtered = rows.filter((row) => inScope(row, { archive: archiveFilter, colour: colourFilter.value() }));
        list.update(filtered);
        count.textContent = String(filtered.length);
        noMatches.hidden = filtered.length > 0;
      } catch (error) {
        showError(error);
      }
    },
    dispose() {
      ++version;
      list?.dispose();
      list = null;
      body.replaceChildren();
    },
  };
  node.addEventListener("toggle", () => {
    if (node.open) void view.load();
    else {
      ++version;
      list?.dispose();
      list = null;
      body.replaceChildren();
    }
  });
  view.update(summary);
  return view;
}
function renderLibrary() {
  const groups = new Map();
  for (const summary of summaries
    .filter((item) => item.conversation !== state.conversation)
    .sort((a, b) => b.updatedAt - a.updatedAt)) {
    const host = website(summary.url);
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push(summary);
  }
  const valid = new Set(
    [...groups.values()].flat().map((item) => item.conversation),
  );
  for (const id of conversations.keys())
    if (!valid.has(id)) {
      conversations.get(id).dispose();
      conversations.delete(id);
    }
  for (const host of sites.keys()) if (!groups.has(host)) sites.delete(host);
  const nodes = [];
  for (const [host, items] of groups) {
    if (!sites.has(host)) {
      const node = element("details", { className: "website" });
      const summary = element("summary");
      const badge = element("span", {
        className: "site-badge",
        text: host[0].toUpperCase(),
        attrs: { "aria-hidden": "true" },
      });
      const label = element("span", { className: "site-label" });
      label.append(element("strong", { text: host }));
      const meta = element("small");
      label.append(meta);
      summary.append(badge, label);
      const body = element("div", { className: "website-body" });
      node.append(summary, body);
      node.addEventListener("toggle", () => {
        if (!node.open) for (const child of body.children) child.open = false;
      });
      sites.set(host, { node, meta, body });
    }
    const site = sites.get(host);
    site.meta.textContent = `${items.length} ${items.length === 1 ? "conversation" : "conversations"} · ${items.reduce((n, item) => n + item.count, 0)} highlights`;
    reconcile(
      site.body,
      items.map((item) => {
        if (!conversations.has(item.conversation))
          conversations.set(item.conversation, conversationView(item));
        const view = conversations.get(item.conversation);
        view.update(item);
        return view.node;
      }),
    );
    nodes.push(site.node);
  }
  if (!nodes.length)
    nodes.push(
      element("p", {
        className: "muted",
        text: "Highlights from other conversations will appear here, grouped by website.",
      }),
    );
  reconcile(libraryBody, nodes);
}
async function refreshLibrary() {
  const version = ++libraryVersion;
  try {
    const result = await browser.runtime.sendMessage({ type: "library" });
    if (!result?.ok)
      throw new Error(result?.error || "Could not load saved websites.");
    if (version !== libraryVersion || !library.open) return;
    summaries = result.summaries
      .map((item) => ({
        ...item,
        count: summaryCount(item, archiveFilter, colourFilter.value()),
      }))
      .filter((item) => item.count > 0);
    renderLibrary();
    await Promise.all(
      [...conversations.values()]
        .filter((view) => view.node.open)
        .map((view) => view.load()),
    );
  } catch (error) {
    showError(error);
  }
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refresh(), 50);
}
async function change(annotation, patch, type = "update") {
  try {
    const result = await browser.runtime.sendMessage({
      type,
      conversation: annotation.conversation,
      id: annotation.id,
      ...patch,
    });
    if (!result?.ok)
      throw new Error(
        result?.error ||
          "Could not save the change. Reload the extension and page.",
      );
    if (type === "delete") {
      drafts.delete(JSON.stringify([annotation.conversation, annotation.id]));
      reuse.forget(annotation);
    }
    await refresh();
    search.refresh();
    await topics.refresh();
    return true;
  } catch (error) {
    showError(error);
    return false;
  }
}
async function deleteHighlights(targets) {
  const deleted = [];
  let error;
  for (const target of targets) {
    try {
      const result = await browser.runtime.sendMessage({
        type: "delete",
        conversation: target.conversation,
        id: target.id,
      });
      if (!result?.ok)
        throw new Error(result?.error || "Could not delete the highlight.");
      deleted.push(target);
      drafts.delete(JSON.stringify([target.conversation, target.id]));
    } catch (failure) {
      error = failure.message;
      break;
    }
  }
  search.refresh();
  try {
    await refresh();
    await topics.refresh();
  } catch (failure) {
    showError(failure);
  }
  return { deleted, error };
}
async function enrich(annotation, preview) {
  if (state.conversation !== annotation.conversation)
    throw new Error("Open this highlight’s original page first.");
  if (drafts.has(JSON.stringify([annotation.conversation, annotation.id])))
    throw new Error("Save or discard your note draft first.");
  const target = preview?.target || {
    tabId: state.tabId,
    url: state.url,
    conversation: state.conversation,
  };
  const result = await browser.runtime.sendMessage({
    type: preview ? "context-confirm" : "context-preview",
    target,
    id: annotation.id,
    ...(preview ? { stamp: preview.stamp } : {}),
  });
  if (!result?.ok)
    throw new Error(result?.error || "Could not capture context.");
  if (preview) await refresh();
  return { ...result, target };
}
async function sourceLink(annotation, destination, preview) {
  if (drafts.has(JSON.stringify([annotation.conversation, annotation.id])))
    throw new Error("Save your note before choosing a source.");
  if (state.conversation !== annotation.conversation)
    throw new Error("Return to this highlight’s conversation first.");
  const target = preview?.target || {
    tabId: state.tabId,
    url: state.url,
    conversation: state.conversation,
  };
  const result = await browser.runtime.sendMessage({
    type: preview ? "source-link-confirm" : "source-link-preview",
    id: annotation.id,
    target,
    destination,
    ...(preview ? { stamp: preview.stamp } : {}),
  });
  if (!result?.ok)
    throw new Error(
      result?.error || "Could not link the highlight. Preview again.",
    );
  if (preview) await refresh();
  return { ...result, target };
}
async function jump(annotation) {
  try {
    if (annotation.conversation !== state.conversation) {
      const opened = await browser.runtime.sendMessage({
        type: "open-highlight",
        conversation: annotation.conversation,
        id: annotation.id,
      });
      if (opened === undefined) {
        await browser.tabs.create({ url: annotation.url });
        if (!isPopup)
          showError(
            "Page opened. Reload Glint to enable automatic passage jumps.",
          );
        return;
      }
      if (!opened?.ok || !opened.jumped)
        showError(
          opened?.reason ||
            opened?.error ||
            "The page opened, but the passage could not be found.",
        );
      else if (isPopup) window.close();
      return;
    }
    const result = await browser.tabs.sendMessage(state.tabId, {
      type: "scroll",
      id: annotation.id,
    });
    if (!result?.ok)
      showError(
        result?.reason || "Passage is not loaded or its text has changed.",
      );
    else if (isPopup) window.close();
  } catch (error) {
    showError(error.message || "Reload the page and try again.");
  }
}
browser.tabs.onActivated.addListener(scheduleRefresh);
browser.runtime.onMessage?.addListener((msg, sender) => {
  if (
    ["recovery-status", "source-status"].includes(msg?.type) &&
    sender?.tab?.id === state.tabId &&
    msg.conversation === state.conversation
  )
    scheduleRefresh();
});
browser.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === state.tabId && (info.status === "complete" || info.url))
    scheduleRefresh();
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[LIBRARY_KEY]) colourFilter.libraryChanged();
  if (changes[COLOUR_LABELS_KEY]) {
    colourFilter.updateLabels(changes[COLOUR_LABELS_KEY].newValue);
    scheduleRefresh();
    search.refresh();
    void topics.refresh();
  }
  if (
    changes[REVIEW_EVENTS_KEY] ||
    Object.keys(changes).some((key) => key.startsWith("annotations:"))
  )
    void review.refresh();
  if (changes[COLLECTIONS_KEY] || changes[MEMBERSHIPS_KEY]) {
    void topics.refresh();
    search.refresh();
  }
  if (
    activeView === "topics" &&
    Object.keys(changes).some(
      (key) => key.startsWith("annotations:") || key === LIBRARY_KEY,
    )
  )
    void topics.refresh();
  if (changes[SYNC_KEY]) renderSync(changes[SYNC_KEY].newValue);
  if (changes[SAVED_COLORS_KEY]) scheduleRefresh();
  const own = changes[keyFor(state.conversation)];
  if (own && highlightsChanged(own)) scheduleRefresh();
  else if (
    library.open &&
    (changes[LIBRARY_KEY] ||
      [...conversations].some(
        ([id, view]) => view.node.open && changes[keyFor(id)],
      ))
  )
    void refreshLibrary();
  if (
    search.active() &&
    Object.keys(changes).some((key) => key.startsWith("annotations:"))
  )
    search.refresh();
});
void refresh();
