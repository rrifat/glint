import { makeReuse } from "./selected-reuse.js";
import { makeColourNames } from "./colour-names.js";
import { makeLibrary } from "./library-view.js";
import {
  keyFor,
  loadConversation,
  highlightsChanged,
  LIBRARY_KEY,
} from "./storage.js";
import {
  element,
  website,
  makeList,
  makeMenu,
  reconcile,
} from "./sidebar-ui.js";
import { browser } from "./browser.js";
import { makeRecovery } from "./recovery-ui.js";
import { makeSearch } from "./sidebar-search.js";
import { SYNC_KEY } from "./local-sync.js";
import { SAVED_COLORS_KEY } from "./saved-colors.js";
import { makeColourFilter } from "./colour-filter-ui.js";
import { colorValue } from "./colors.js";
import {
  COLOUR_LABELS_KEY,
  inScope,
  colourTitle,
} from "./colour-filter.js";

const app = document.getElementById("app");
const query = new URLSearchParams(location.search);
const isPopup = query.has("popup");
const editorTab = /^\d+$/.test(query.get("tab") || "")
  ? Number(query.get("tab"))
  : null;
if (isPopup) document.body.classList.add("popup");
let state = { conversation: "", tabId: null, windowId: null };
let refreshVersion = 0,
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
    void library.refresh();
  },
};
// "page" or "library"; a panel ("names" or "link") temporarily covers both.
let activeView = "page",
  panel = null,
  archiveFilter = "active";

async function openPage(file) {
  try {
    await browser.tabs.create({ url: browser.runtime.getURL(file) });
    if (isPopup) window.close();
  } catch (error) {
    showError(error);
  }
}
const panels = browser.sidebarAction || browser.sidePanel;
const canTogglePanel = !!(
  browser.sidebarAction ||
  (isPopup ? browser.sidePanel?.open : browser.sidePanel?.close)
);
function togglePanel() {
  try {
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
}

// Header: Glint, search and a menu for everything that is not browsing.
const header = element("header", { className: "app-header" });
const brand = element("span", { className: "brand" });
brand.innerHTML =
  '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><rect x="1" y="5" width="16" height="8" rx="2" fill="#ffd600"/><path d="M4 9h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
brand.append(element("span", { text: "Glint" }));
const syncStatus = element("p", {
  className: "sync-status",
  attrs: { role: "status" },
});
const headerMenu = makeMenu("More options", [
  { text: "Colour names", action: () => openPanel("names") },
  {
    text: "Link saved highlights to this page",
    action: () => openPanel("link"),
  },
  {
    text: "Export & transfer",
    action: () =>
      void openPage(
        `transfer.html?conversation=${encodeURIComponent(state.conversation)}`,
      ),
  },
  { text: "Sync on this Mac", action: () => void openPage("sync.html") },
  ...(canTogglePanel && !isPopup
    ? [{ text: "Close sidebar", className: "panel-button", action: togglePanel }]
    : []),
]);

const search = makeSearch({
  browser,
  handlers,
  selection: reuse,
  onActive() {
    renderView();
  },
  async filterRows() {
    const scope = { archive: archiveFilter, colour: colourFilter.value() };
    return (row) => inScope(row, scope);
  },
});
header.append(brand, search.field, headerMenu.node);

// Views: this page and the whole library.
const navigation = element("nav", {
  className: "view-navigation",
  attrs: { "aria-label": "Highlight views" },
});
const pageButton = element("button", {
  text: "This page",
  attrs: { type: "button", "aria-pressed": "true" },
});
const libraryButton = element("button", {
  text: "Library",
  attrs: { type: "button", "aria-pressed": "false" },
});
navigation.append(pageButton, libraryButton);

const colourFilter = makeColourFilter({
  showError,
  onChange(colour) {
    library.setColour(colour);
    search.refresh();
    scheduleRefresh();
  },
  onArchive(value) {
    archiveFilter = value;
    library.setArchive(value);
    colourNames.setArchive(value);
    search.refresh();
    scheduleRefresh();
  },
  // Names arrived: redraw only what is already showing.
  onLabels() {
    if (
      currentList.node.querySelector(".highlight-card") ||
      groups.childElementCount
    )
      scheduleRefresh();
    search.refresh();
    void library.refresh();
  },
});
let pageCounts = { counts: new Map(), total: 0 };
const library = makeLibrary({
  handlers,
  showError,
  labels: () => colourFilter.labels(),
  onCounts(counts, total) {
    if (activeView === "library") colourFilter.setCounts(counts, total);
  },
});
const colourNames = makeColourNames({
  showError,
  labels: () => colourFilter.labels(),
  onSelect(colour) {
    closePanel();
    colourFilter.set(colour);
  },
  onClose: () => closePanel(),
});
const recovery = makeRecovery({ showError, refresh });

const content = element("main", { className: "content" });
const notice = element("p", {
  className: "notice",
  attrs: { role: "status", hidden: "" },
});
const current = element("section", { className: "current" });
const pageHeading = element("div", { className: "view-heading" });
const source = element("p", { className: "view-site website-name" });
const title = element("h2", { className: "view-title page-title" });
const currentCount = element("p", { className: "view-count count" });
const pageTitles = element("div");
pageTitles.append(source, title);
pageHeading.append(pageTitles, currentCount);
const empty = element("div", { className: "empty" });
let currentList = makeList({ ...handlers, current: true });
// The popup is a quick glance: this page's highlights grouped by colour.
const groups = element("div", { className: "colour-groups" });
current.append(pageHeading, empty, isPopup ? groups : currentList.node);

const linkPanel = element("section", { className: "link-panel" });
const linkHead = element("div", { className: "panel-head" });
linkHead.append(
  element("h2", { text: "Link saved highlights" }),
  element("button", {
    className: "primary",
    text: "Done",
    on: { click: () => closePanel() },
  }),
);
linkPanel.append(linkHead, recovery.node);
linkPanel.hidden = true;

function openPanel(name) {
  panel = name;
  colourNames.show(name === "names");
  if (name === "link") recovery.node.open = true;
  renderView();
}
function closePanel() {
  panel = null;
  colourNames.show(false);
  renderView();
}
let libraryShown = false;
function renderView() {
  document.body.dataset.view = activeView;
  const searching = search.active();
  const browsing = !searching && !panel;
  current.hidden = !browsing || activeView !== "page";
  const showLibrary = browsing && activeView === "library";
  if (showLibrary !== libraryShown) {
    libraryShown = showLibrary;
    library.show(showLibrary);
  }
  linkPanel.hidden = panel !== "link";
  navigation.hidden = colourFilter.node.hidden = !!panel;
  pageButton.setAttribute("aria-pressed", String(activeView === "page"));
  libraryButton.setAttribute("aria-pressed", String(activeView === "library"));
  if (activeView === "page")
    colourFilter.setCounts(pageCounts.counts, pageCounts.total);
  reuse.refresh();
}
function selectView(view) {
  activeView = view;
  panel = null;
  colourNames.show(false);
  search.refresh();
  renderView();
}
pageButton.addEventListener("click", () => selectView("page"));
libraryButton.addEventListener("click", () => selectView("library"));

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

const footer = element("footer", { className: "popup-footer" });
if (isPopup) {
  if (canTogglePanel)
    footer.append(
      element("button", {
        className: "primary panel-button",
        text: "Open sidebar",
        on: { click: togglePanel },
      }),
    );
  footer.append(
    element("button", {
      text: "Library",
      on: { click: () => selectView("library") },
    }),
  );
}
content.append(
  notice,
  navigation,
  colourFilter.node,
  search.node,
  colourNames.node,
  linkPanel,
  current,
  library.node,
  syncStatus,
);
app.append(header, content, reuse.node, ...(isPopup ? [footer] : []));
function showError(error) {
  notice.textContent = error.message || String(error);
  notice.hidden = false;
}
// One full card list per colour, kept across refreshes so open editors and
// note drafts survive, as in the sidebar.
const groupLists = new Map();
function renderGroups(rows) {
  const byColour = new Map();
  for (const row of rows) {
    const colour = colorValue(row.color);
    if (!byColour.has(colour)) byColour.set(colour, []);
    byColour.get(colour).push(row);
  }
  for (const [colour, group] of groupLists)
    if (!byColour.has(colour)) {
      group.list.dispose();
      groupLists.delete(colour);
    }
  reconcile(
    groups,
    [...byColour]
      .sort(([, a], [, b]) => b.length - a.length)
      .map(([colour, items]) => {
        if (!groupLists.has(colour)) {
          const section = element("section", { className: "colour-group" });
          section.style.setProperty("--accent", colour);
          const name = element("span");
          const count = element("span", { className: "chip-count" });
          const heading = element("h3", { className: "colour-group-name" });
          heading.append(name, count);
          const list = makeList({ ...handlers, current: true });
          section.append(heading, list.node);
          groupLists.set(colour, { section, name, count, list });
        }
        const group = groupLists.get(colour);
        group.name.textContent = colourTitle(colour, colourFilter.labels());
        group.count.textContent = String(items.length);
        group.list.update(items);
        return group.section;
      }),
  );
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
    const counts = new Map();
    let total = 0;
    for (const row of allRows) {
      if (!inScope(row, { archive: archiveFilter })) continue;
      total++;
      const colour = colorValue(row.color);
      counts.set(colour, (counts.get(colour) || 0) + 1);
    }
    pageCounts = { counts, total };
    recovery.setTarget(
      context && context.supported !== false && /^https?:\/\//.test(tab.url)
        ? { tabId: tab.id, url: tab.url, conversation: context.conversation }
        : null,
    );
    if (state.conversation !== context?.conversation && !isPopup) {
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
    currentCount.textContent = `${rows.length} ${rows.length === 1 ? "highlight" : "highlights"}`;
    pageButton.textContent = rows.length ? `This page · ${rows.length}` : "This page";
    empty.hidden = rows.length > 0;
    const shown = rows.map((row) => ({
      ...row,
      sourceStatus: context?.sourceStatuses?.[row.id],
      ...(row.recovery
        ? { recoveryStatus: context?.recoveryStatuses?.[row.id] || "missing" }
        : {}),
    }));
    if (isPopup) renderGroups(shown);
    else currentList.update(shown);
    if (!context) {
      empty.textContent =
        "Highlights are unavailable on this page. Open a regular website to get started.";
    } else if (!rows.length) {
      empty.textContent = colourFilter.value()
        ? "No highlights match this colour on this page. Choose All to see the others."
        : archiveFilter !== "active" ? "Nothing archived on this page."
          : "Select a passage to keep it here.";
      if (!colourFilter.value() && archiveFilter === "active") empty.append(
        element("small", { text: "Pick a colour, or press Alt + Shift + H." }),
      );
    }
    renderView();
  } catch (error) {
    if (version === refreshVersion) showError(error);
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
    void library.refresh();
    void colourNames.refresh();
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
    void library.refresh();
    void colourNames.refresh();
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
  if (changes[COLOUR_LABELS_KEY]) {
    colourFilter.updateLabels(changes[COLOUR_LABELS_KEY].newValue);
    scheduleRefresh();
    search.refresh();
    void colourNames.refresh();
    void library.refresh();
  }
  if (changes[SYNC_KEY]) renderSync(changes[SYNC_KEY].newValue);
  if (changes[SAVED_COLORS_KEY]) {
    scheduleRefresh();
    void colourNames.refresh();
  }
  const own = changes[keyFor(state.conversation)];
  if (own && highlightsChanged(own)) scheduleRefresh();
  const library_changed = Object.keys(changes).some(
    (key) => key.startsWith("annotations:") || key === LIBRARY_KEY,
  );
  if (library_changed && activeView === "library") void library.refresh();
  if (library_changed && panel === "names") void colourNames.refresh();
  if (
    search.active() &&
    Object.keys(changes).some((key) => key.startsWith("annotations:"))
  )
    search.refresh();
});
void refresh();
