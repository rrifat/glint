import { captureContext } from "./context-capture.js";
import { SAVED_COLORS_KEY, PINNED_COLORS_KEY } from "./saved-colors.js";
import { COLOUR_LABELS_KEY } from "./colour-filter.js";
import { adapterFor } from "./adapters.js";
import { browser, onMessage } from "./browser.js";
import { createRestoreEngine } from "./restore-engine.js";
import { createSelectionToolbox } from "./selection-toolbox.js";
function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID requires a secure context, but getRandomValues also works on HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20)].join("-");
}

const recoveryDocument = newId();
const recoveryStatuses = new Map();
import { keyFor, loadConversation, highlightsChanged } from "./storage.js";
import {
  IDENTITY_SCHEMA_KEY,
  IDENTITY_SCHEMA_VERSION,
} from "./identity-migration.js";
import { isColor } from "./colors.js";

let adapter = adapterFor();
let conversation = adapter.identity();
let annotations = [];
let byMessage = new Map();
const ranges = new Map();
const fallbackIds = new Set();
const fallbackStatuses = new Map();
const sourceStatuses = new Map();
let selectedScope = null;
let selected = null;
let selectedText = null;
let generation = 0;
let editingIds = [];
let paletteConversation = null;
let extensionActive = true;
const pageListeners = [];
const dirty = new Set();
let timer;
let observer;
function listen(target, type, listener, options) {
  target.addEventListener(type, listener, options);
  pageListeners.push(() => target.removeEventListener(type, listener, options));
}
const supported =
  !!globalThis.CSS?.highlights && typeof Highlight !== "undefined";

const state = {
  get adapter() {
    return adapter;
  },
  get conversation() {
    return conversation;
  },
  get annotations() {
    return annotations;
  },
  get byMessage() {
    return byMessage;
  },
  get extensionActive() {
    return extensionActive;
  },
  ranges,
  fallbackIds,
  fallbackStatuses,
  sourceStatuses,
  recoveryStatuses,
  supported,
  sendStatus,
};
const engine = createRestoreEngine(state);

// Built on first use (a selection starting, a press on a highlighted page, a
// message to show), so pages where nothing is selected carry no toolbox DOM
// and make no colour reads.
let toolbox = null,
  toolboxDestroyed = false;
function ensureToolbox() {
  if (!toolbox && !toolboxDestroyed)
    toolbox = createSelectionToolbox({
      onSave: (color) => void save(color),
      onRemove: () => void editHighlights("delete"),
      onNote: (id, note) => saveNote(id, note),
      onError: (error) => reportError(error),
      onRequestDismiss: () => dismissPalette(),
    });
  return toolbox;
}
const inToolbox = (node) => !!toolbox && toolbox.host.contains(node);
const fromToolbox = (event) =>
  !!toolbox && event.composedPath().includes(toolbox.host);

function notify(message, persistent = false) {
  ensureToolbox()?.notify(message, persistent);
}
function pageUnchanged() {
  return adapter.identity() === conversation;
}
function isCurrentContext() {
  return (
    pageUnchanged() &&
    (!paletteConversation || paletteConversation === conversation)
  );
}
// Clears annotation/restoration state only. Selection, editing ids and the
// palette are reset separately by dismissPalette().
function clearAnnotationState() {
  annotations = [];
  ranges.clear();
  byMessage.clear();
  recoveryStatuses.clear();
  fallbackIds.clear();
  fallbackStatuses.clear();
  sourceStatuses.clear();
  dirty.clear();
}
function reportError(error) {
  if (/extension context invalidated/i.test(error?.message || String(error))) {
    if (!extensionActive) return;
    extensionActive = false;
    ++generation;
    observer?.disconnect();
    clearTimeout(timer);
    timer = null;
    clearAnnotationState();
    dismissPalette();
    engine.releaseRendering();
    // The old context cannot reconnect. A page refresh installs a fresh script.
    notify(
      "Glint was reloaded. Refresh this page to highlight again. Save any unfinished message first.",
      true,
    );
    toolbox?.destroy();
    toolboxDestroyed = true;
    for (const remove of pageListeners.splice(0)) remove();
  } else if (extensionActive) notify(error.message || String(error));
}
function sendStatus(type) {
  if (!extensionActive) return;
  try {
    Promise.resolve(browser.runtime.sendMessage({ type, conversation })).catch(
      (error) => {
        if (
          /extension context invalidated/i.test(error?.message || String(error))
        )
          reportError(error);
      },
    );
  } catch (error) {
    if (/extension context invalidated/i.test(error?.message || String(error)))
      reportError(error);
  }
}

// Saves a note typed in the toolbox, like a colour change: no new tab.
async function saveNote(id, note) {
  if (!extensionActive || !isCurrentContext())
    throw new Error("The page changed. Select the passage again.");
  const result = await browser.runtime.sendMessage({
    type: "update",
    conversation,
    id,
    note,
  });
  if (!result?.ok)
    throw new Error(result?.error || "Could not save the note.");
  await reload();
}
function selectedHighlights(range) {
  const previews = engine.previewRoots();
  return annotations
    .filter((a) => {
      const saved = ranges.get(a.id);
      return (
        engine.annotationRangeValid(a, previews) &&
        range.compareBoundaryPoints(Range.START_TO_END, saved) > 0 &&
        range.compareBoundaryPoints(Range.END_TO_START, saved) < 0
      );
    })
    .map((a) => a.id);
}
async function editHighlights(type, color) {
  if (!extensionActive) return;
  if (!isCurrentContext()) {
    dismissPalette();
    await reload().catch(reportError);
    if (!extensionActive) return;
    notify("The page changed. Select the passage again.");
    return;
  }
  const ids = [...editingIds];
  if (
    (selected && !engine.validRange(selected, selectedText)) ||
    ids.some((id) => {
      const row = annotations.find((a) => a.id === id);
      return !row || !engine.annotationRangeValid(row);
    })
  ) {
    dismissPalette();
    notify("The passage changed. Select it again.");
    return;
  }
  const targetConversation = conversation;
  try {
    for (const id of ids) {
      const result = await browser.runtime.sendMessage({
        type,
        conversation: targetConversation,
        id,
        color,
      });
      if (!result?.ok)
        throw new Error(
          result?.error ||
            "Could not save the change. Reload the extension and page.",
        );
    }
    dismissPalette();
    getSelection()?.removeAllRanges();
    await reload();
    if (!extensionActive) return;
    notify(type === "delete" ? "Highlight removed" : "Colour updated");
  } catch (error) {
    reportError(error);
  }
}
function showToolbox(rect) {
  paletteConversation = conversation;
  ensureToolbox()?.show({
    rect,
    editing: editingIds
      .map((id) => annotations.find((a) => a.id === id))
      .filter(Boolean),
  });
}
function capture() {
  editingIds = [];
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) {
    dismissPalette();
    return;
  }
  const range = selection.getRangeAt(0);
  const element =
    range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (
    element?.closest(
      'input,textarea,[contenteditable]:not([contenteditable="false"])',
    ) ||
    inToolbox(element)
  ) {
    dismissPalette();
    return;
  }
  selected = range.cloneRange();
  selectedText = range.toString();
  try {
    selectedScope = engine.scopeKey(engine.scopeForRange(range));
  } catch (error) {
    dismissPalette();
    reportError(error);
    return;
  }
  editingIds = selectedHighlights(range);
  showToolbox(range.getBoundingClientRect());
}
listen(document, "mouseup", (event) => {
  if (fromToolbox(event)) return;
  capture();
  if (!getSelection()?.isCollapsed) return;
  // Hit-test range rectangles without inserting wrappers into the page.
  const previews = engine.previewRoots();
  editingIds = annotations
    .filter((a) => {
      const range = ranges.get(a.id);
      return (
        engine.annotationRangeValid(a, previews) &&
        [...range.getClientRects()].some(
          (rect) =>
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom,
        )
      );
    })
    .map((a) => a.id);
  if (editingIds.length)
    showToolbox({ left: event.clientX, bottom: event.clientY });
});
function dismissPalette() {
  toolbox?.hide();
  selected = null;
  selectedText = null;
  selectedScope = null;
  editingIds = [];
  paletteConversation = null;
}
listen(document, "keyup", (event) => {
  if (event.key === "Escape") dismissPalette();
  else if (!fromToolbox(event) && event.shiftKey) capture();
});
listen(
  document,
  "scroll",
  (event) => {
    if (!fromToolbox(event)) dismissPalette();
  },
  true,
);
async function save(color = "yellow") {
  if (!extensionActive) return;
  if (!isColor(color)) return;
  if (!isCurrentContext()) {
    dismissPalette();
    await reload().catch(reportError);
    if (!extensionActive) return;
    notify("The page changed. Select the passage again.");
    return;
  }
  if (editingIds.length) return editHighlights("update", color);
  try {
    if (!pageUnchanged()) await reload();
    if (!supported) throw new Error("Highlights require Firefox 140 or later.");
    const selection = getSelection();
    const range =
      selected ||
      (selection?.rangeCount && !selection.isCollapsed
        ? selection.getRangeAt(0).cloneRange()
        : null);
    if (
      !engine.validRange(range, selected ? selectedText : range?.toString())
    ) {
      dismissPalette();
      throw new Error("The selection changed. Select the passage again.");
    }
    const info = engine.scopeForRange(range);
    if (selected && selectedScope !== engine.scopeKey(info))
      throw new Error("The source document changed. Select the passage again.");
    const { root } = info;
    const anchor = engine.captureAnchor(info.anchorRoot, range, info.exclude);
    if (!anchor.exact.trim()) throw new Error("Select readable page text.");
    const annotation = {
      id: newId(),
      conversation,
      provider: adapter.name,
      messageId: adapter.messageId(root),
      scope: info.scope,
      ...(info.source ? { source: info.source } : {}),
      anchor,
      context: captureContext({
        ...info,
        root: info.anchorRoot,
        range,
        provider: adapter.name,
        questionRoot: adapter.contextQuestion(info.root),
      }),
      color,
      note: "",
      url: location.href,
      originalUrl: location.href,
      title: document.title,
      createdAt: Date.now(),
    };
    const result = await browser.runtime.sendMessage({
      type: "save",
      conversation,
      annotation,
    });
    if (!result?.ok)
      throw new Error(
        result?.error ||
          "Could not save the highlight. Reload the extension and page.",
      );
    await reload();
    if (!extensionActive) return;
    dismissPalette();
    selection?.removeAllRanges();
    notify(
      ranges.has(annotation.id)
        ? "Highlight saved"
        : "Highlight saved, but the passage is ambiguous or unavailable.",
    );
  } catch (error) {
    reportError(error);
  }
}
// Reads this page's highlights directly. The background is only asked (and so
// only woken) when it has work: a stored URL/title to refresh, or the one-time
// identity migration still to run.
async function loadRows(identity) {
  const key = keyFor(identity);
  let data;
  try {
    data = await browser.storage.local.get([key, IDENTITY_SCHEMA_KEY]);
  } catch {
    data = null;
  }
  const rows = data?.[key] || [];
  if (
    data &&
    (data[IDENTITY_SCHEMA_KEY] || 0) >= IDENTITY_SCHEMA_VERSION &&
    rows.every(
      (row) =>
        row.url === location.href &&
        (!document.title || row.title === document.title),
    )
  )
    return rows;
  return loadConversation(identity, location.href, document.title);
}
async function reload() {
  if (!extensionActive) return;
  const token = ++generation;
  const next = adapterFor();
  const identity = next.identity();
  if (identity !== conversation) {
    dismissPalette();
    clearAnnotationState();
    engine.register();
  }
  const rows = await loadRows(identity);
  if (token !== generation || next.identity() !== identity) return;
  adapter = next;
  conversation = identity;
  annotations = rows;
  byMessage = new Map();
  ranges.clear();
  recoveryStatuses.clear();
  fallbackIds.clear();
  fallbackStatuses.clear();
  for (const a of rows) {
    const group = byMessage.get(a.messageId) || [];
    group.push(a);
    byMessage.set(a.messageId, group);
  }
  for (const root of new Set([document.body, ...adapter.roots()]))
    engine.restore(root);
  engine.restoreWithoutIdentity();
  engine.restoreSources();
  engine.register();
  // Pages without highlights are not watched at all; saving the first one, or
  // receiving one through sync, reloads and starts watching.
  setObserving(annotations.length > 0);
}
const sameRanges = (before) =>
  before.size === ranges.size &&
  [...before].every(([id, range]) => ranges.get(id) === range);
observer = new MutationObserver((records) => {
  if (!extensionActive) return;
  for (const record of records) {
    if (inToolbox(record.target)) continue;
    dirty.add(adapter.root(record.target));
    for (const node of record.addedNodes)
      if (node.nodeType === 1) {
        dirty.add(adapter.root(node));
        if (adapter.selector)
          node
            .querySelectorAll(adapter.selector)
            .forEach((root) => dirty.add(root));
      }
  }
  if (!dirty.size) return;
  // A running stream must not postpone restoration indefinitely.
  for (const root of dirty) if (!root.isConnected) dirty.delete(root);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (!extensionActive) return;
    try {
      if (!pageUnchanged()) {
        dirty.clear();
        void reload().catch(reportError);
        return;
      }
      const before = new Map(ranges),
        previews = engine.previewRoots().length;
      for (const a of annotations)
        if (!engine.validRange(ranges.get(a.id), a.anchor.exact))
          ranges.delete(a.id);
      for (const root of dirty) if (root.isConnected) engine.restore(root);
      // Page-scoped selections can span several provider messages.
      if (
        annotations.some(
          (a) => a.scope === "page" || a.scope === "conversation",
        )
      )
        engine.restore(document.body);
      engine.restoreWithoutIdentity();
      engine.restoreSources();
      dirty.clear();
      // Redraw only when a highlight appeared, moved or disappeared.
      if (!sameRanges(before) || engine.previewRoots().length !== previews)
        engine.register();
    } catch (error) {
      reportError(error);
    }
  }, 150);
});
const observeOptions = {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: [
    "data-message-id",
    "data-chatgpt-selection-message-id",
    "data-chatgpt-search-message-ids",
    "data-tab-id",
    "role",
    "hidden",
    "aria-hidden",
    "id",
  ],
};
let observing = false;
function setObserving(on) {
  if (on === observing || !extensionActive) return;
  observing = on;
  if (on) observer.observe(document.body, observeOptions);
  else {
    observer.disconnect();
    clearTimeout(timer);
    timer = null;
    dirty.clear();
  }
}
browser.storage.onChanged.addListener((changes, area) => {
  if (!extensionActive || area !== "local") return;
  const own = changes[keyFor(conversation)];
  if (own && highlightsChanged(own)) void reload().catch(reportError);
  // Names refresh even while hidden, so the next toolbox shows them at once.
  if (changes[COLOUR_LABELS_KEY]) void toolbox?.refreshSavedColors();
  else if (
    (changes[SAVED_COLORS_KEY] || changes[PINNED_COLORS_KEY]) &&
    toolbox?.isVisible()
  )
    void toolbox.refreshSavedColors();
});
const messageHandlers = {
  "context-capture": (msg) =>
    (async () => {
      if (
        msg.url !== location.href ||
        msg.conversation !== adapterFor().identity()
      )
        return { ok: false, reason: "The page changed. Preview again." };
      await reload();
      if (!extensionActive)
        return { ok: false, reason: "Refresh this page first." };
      const row = annotations.find((a) => a.id === msg.id);
      if (!row || !engine.annotationRangeValid(row, engine.previewRoots()))
        return {
          ok: false,
          reason: "Open the original source and load the saved passage first.",
        };
      const range = ranges.get(row.id),
        info = engine.scopeForRange(range);
      return {
        ok: true,
        document: recoveryDocument,
        context: captureContext({
          ...info,
          range,
          provider: adapter.name,
          questionRoot: adapter.contextQuestion(info.root),
        }),
      };
    })().catch((error) => {
      reportError(error);
      return { ok: false, reason: error.message };
    }),
  "source-link-match": (msg) => {
    if (
      !supported ||
      msg.url !== location.href ||
      msg.conversation !== adapterFor().identity()
    )
      return Promise.resolve({
        ok: false,
        reason: "The page changed. Preview again.",
      });
    const result = engine.linkSource({
      destination: msg.destination,
      anchor: msg.anchor,
    });
    if (result.reason)
      return Promise.resolve({ ok: false, reason: result.reason });
    return Promise.resolve({
      ok: true,
      document: recoveryDocument,
      ...result,
    });
  },
  "recovery-preview": (msg) => {
    if (
      !supported ||
      msg.url !== location.href ||
      msg.conversation !== adapterFor().identity()
    )
      return Promise.resolve({
        ok: false,
        reason:
          "The page changed or does not support highlighting. Preview again.",
      });
    return Promise.resolve({
      ok: true,
      document: recoveryDocument,
      results: engine.previewRecovery(msg.rows),
    });
  },
  highlight: () => {
    void save();
    return Promise.resolve({ ok: true });
  },
  navigate: () => {
    dismissPalette();
    return reload().catch((error) => {
      reportError(error);
      return { ok: false, reason: error.message };
    });
  },
  context: () =>
    Promise.resolve({
      conversation: adapterFor().identity(),
      title: document.title,
      supported,
      recoveryStatuses: Object.fromEntries(recoveryStatuses),
      sourceStatuses: Object.fromEntries(sourceStatuses),
    }),
  scroll: (msg) =>
    (async () => {
      await reload().catch(reportError);
      if (!extensionActive)
        return {
          ok: false,
          reason: "Glint was reloaded. Refresh this page to highlight again.",
        };
      const range = ranges.get(msg.id);
      if (!range) {
        const reason =
          sourceStatuses.get(msg.id) === "needs-source"
            ? "This older highlight has no recorded source. Choose its source in Edit highlight."
            : sourceStatuses.get(msg.id) === "closed"
              ? "Open the original file preview to restore this highlight."
              : sourceStatuses.has(msg.id)
                ? "The original file is open, but the passage is missing, changed or ambiguous."
                : fallbackStatuses.get(msg.id) === "ambiguous"
                  ? "Multiple passages match this highlight. Glint cannot safely choose one."
                  : fallbackStatuses.get(msg.id) === "context-changed"
                    ? "The saved text is present, but its surrounding text does not match. Glint cannot safely place this highlight."
                    : "No matching passage was found in the loaded content. The message may be unloaded, or its text or structure may have changed.";
        if (msg.notify) notify(reason);
        return { ok: false, reason };
      }
      range.startContainer.parentElement.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return { ok: true };
    })(),
};
onMessage((msg) => {
  if (!extensionActive)
    return Promise.resolve({
      ok: false,
      reason: "Glint was reloaded. Refresh this page to highlight again.",
    });
  const handler = messageHandlers[msg.type];
  return handler ? handler(msg) : undefined;
});
// Warm the toolbox up before it is needed, so its colours are already loaded.
listen(document, "selectionchange", () => {
  if (!toolbox && !getSelection()?.isCollapsed) ensureToolbox();
});
listen(document, "mousedown", () => {
  if (!toolbox && annotations.length) ensureToolbox();
});
listen(window, "popstate", () => void reload().catch(reportError));
void reload().catch(reportError);

listen(window, "pagehide", () => {
  dismissPalette();
  engine.clearPdfLayers();
});
listen(window, "pageshow", (event) => {
  if (event.persisted) engine.register();
});
