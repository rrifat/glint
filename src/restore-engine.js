import { createPdfLayerTracker } from "./pdf-layers.js";
import {
  createAnchor,
  resolveAnchor,
  contextMatch,
  pageMatch,
  textIndex,
  rangeFromMatch,
} from "./anchors.js";
import { recoveryMatch } from "./recovery.js";
import { pageHeading } from "./context-capture.js";
import { legacySource } from "./sources.js";
import {
  COLORS,
  colorValue,
  isColor,
  highlightName,
  textColor,
} from "./colors.js";

export function createRestoreEngine(state, environment = {}) {
  const doc = environment.document ?? document;
  const css = environment.CSS ?? globalThis.CSS;
  const HighlightClass = environment.Highlight ?? globalThis.Highlight;
  const customStyle = doc.createElement("style");
  customStyle.dataset.phUi = "";
  doc.documentElement.append(customStyle);
  const registered = new Set();
  const ownedHighlights = new Map();
  const updatePdfLayers = createPdfLayerTracker();

  function validRange(range, exact) {
    if (
      !range ||
      range.collapsed ||
      !range.startContainer.isConnected ||
      !range.endContainer.isConnected
    )
      return false;
    if (range.toString() === exact) return true;
    // Anchors omit scripts/editable text even when the DOM Range crosses them.
    const node = range.commonAncestorContainer;
    try {
      return (
        createAnchor(node.nodeType === 1 ? node : node.parentElement, range)
          .exact === exact
      );
    } catch {
      return false;
    }
  }
  function previewRoots() {
    return state.adapter.previewSelector
      ? [...doc.querySelectorAll(state.adapter.previewSelector)]
      : [];
  }
  function scopeForRange(range, previews) {
    const root = state.adapter.documentRoot(range.startContainer);
    const source = root && state.adapter.source(root);
    if (root) {
      if (!source || !root.contains(range.endContainer))
        throw new Error("Select a passage within one supported file preview.");
      return { root, source, scope: "document", exclude: "" };
    }
    if (
      (previews || previewRoots()).some((panel) => range.intersectsNode(panel))
    )
      throw new Error(
        "This preview cannot be identified safely. Select a passage in a supported file preview or in the conversation.",
      );
    let message = state.adapter.root(range.startContainer);
    if (!message.contains(range.endContainer)) message = doc.body;
    return {
      root: message,
      scope:
        message === doc.body
          ? state.adapter.name === "chatgpt" &&
            state.conversation.startsWith("chatgpt:conversation:")
            ? "conversation"
            : "page"
          : "message",
      exclude: state.adapter.previewSelector,
    };
  }
  function scopeKey(info) {
    return info.source?.key || info.scope;
  }
  function annotationRangeValid(row, previews) {
    const range = state.ranges.get(row.id);
    if (!validRange(range, row.anchor.exact) || legacySource(row)) return false;
    try {
      const info = scopeForRange(range, previews);
      return row.scope === "document"
        ? info.source?.key === row.source?.key
        : info.scope !== "document";
    } catch {
      return false;
    }
  }
  function register() {
    if (!state.extensionActive || !state.supported) return;
    // Nothing to draw and nothing drawn: leave the page untouched.
    if (!state.annotations.length && !registered.size) return;
    const previews = previewRoots();
    const groups = new Map(COLORS.map((color) => [highlightName(color), []]));
    const customColors = new Set();
    for (const annotation of state.annotations) {
      if (!isColor(annotation.color)) continue;
      const range = state.ranges.get(annotation.id);
      if (!annotationRangeValid(annotation, previews)) continue;
      const name = highlightName(annotation.color);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(range);
      if (annotation.color.startsWith("#"))
        customColors.add(colorValue(annotation.color));
    }
    updatePdfLayers([...groups.values()].flat());
    const rules = [...customColors]
      .map(
        (color) =>
          `::highlight(${highlightName(color)}){background-color:${color};color:${textColor(color) === "#ffffff" ? "#ffffff" : "#000000"};}\n:is(.textLayer,.react-pdf__Page__textContent) ::highlight(${highlightName(color)}),:is(.textLayer,.react-pdf__Page__textContent)::highlight(${highlightName(color)}){background-color:${color}66;color:transparent;}`,
      )
      .join("\n");
    if (customStyle.textContent !== rules) customStyle.textContent = rules;
    for (const name of registered)
      if (!groups.has(name)) {
        css.highlights.delete(name);
        registered.delete(name);
        ownedHighlights.delete(name);
      }
    for (const [name, validRanges] of groups) {
      const highlight = new HighlightClass(...validRanges);
      css.highlights.set(name, highlight);
      ownedHighlights.set(name, highlight);
      registered.add(name);
    }
  }
  function restore(root) {
    if (!state.extensionActive) return;
    // One temporary index for all recovered passages, across provider boundaries.
    if (root === doc.body && state.annotations.some((a) => a.recovery)) {
      const index = textIndex(root, state.adapter.previewSelector);
      let statusChanged = false;
      for (const a of state.annotations.filter(
        (a) => a.recovery && a.scope !== "document" && !legacySource(a),
      )) {
        const match = recoveryMatch(index.text, a.anchor);
        if (state.recoveryStatuses.get(a.id) !== match.status)
          statusChanged = true;
        state.recoveryStatuses.set(a.id, match.status);
        const range = rangeFromMatch(
          root,
          index,
          match.status === "matched" ? match : null,
        );
        if (range) state.ranges.set(a.id, range);
        else state.ranges.delete(a.id);
      }
      if (statusChanged) state.sendStatus("recovery-status");
    }
    const id = state.adapter.messageId(root);
    const candidates =
      root === doc.body
        ? state.annotations.filter(
            (a) => a.scope === "page" || a.scope === "conversation",
          )
        : id
          ? [...(state.byMessage.get(id) || [])]
          : [];
    // Page-wide records have no message identity to scope them, and a page's
    // URL may stay the same while its content changes (single-page apps,
    // embedded search results). Never restore at the best remaining
    // occurrence: see pageMatch. One temporary index serves the whole batch.
    let pageIndex = null;
    for (const a of candidates) {
      if (a.recovery || a.scope === "document" || legacySource(a)) continue;
      if (a.scope !== "message" && root !== doc.body) continue;
      // A highlight still drawn on the same unchanged text needs no search.
      if (validRange(state.ranges.get(a.id), a.anchor.exact)) continue;
      let range;
      if (a.scope === "message")
        range = resolveAnchor(root, a.anchor, state.adapter.previewSelector);
      else {
        pageIndex ??= textIndex(root, state.adapter.previewSelector);
        const heading = a.context?.heading;
        const match = pageMatch(
          pageIndex.text,
          a.anchor,
          (start, end) =>
            !!heading &&
            pageHeading(
              root,
              rangeFromMatch(root, pageIndex, { start, end }),
              state.adapter.previewSelector,
            ) === heading,
        );
        range = rangeFromMatch(
          root,
          pageIndex,
          match.status === "matched" ? match : null,
        );
      }
      if (range) state.ranges.set(a.id, range);
      else if (
        state.ranges.get(a.id)?.startContainer &&
        root.contains(state.ranges.get(a.id).startContainer)
      )
        state.ranges.delete(a.id);
    }
  }
  function restoreWithoutIdentity() {
    if (!state.extensionActive) return;
    const messages = state.annotations.filter(
      (a) => a.scope === "message" && !a.recovery,
    );
    if (!messages.length) {
      state.fallbackIds.clear();
      state.fallbackStatuses.clear();
      return;
    }
    const roots = state.adapter.roots();
    const loadedIds = new Set(
      roots.map((root) => state.adapter.messageId(root)),
    );
    // If an original message returns, it takes precedence over a fallback range.
    for (const root of roots) {
      const rows = state.byMessage.get(state.adapter.messageId(root)) || [];
      if (rows.some((row) => row.messageId && state.fallbackIds.has(row.id))) {
        for (const row of rows) state.ranges.delete(row.id);
        restore(root);
      }
    }
    state.fallbackIds.clear();
    state.fallbackStatuses.clear();
    const rows = messages.filter(
      (a) => !a.messageId || !loadedIds.has(a.messageId),
    );
    if (!rows.length) return;
    // One temporary page index for all missing/anonymous message identities.
    // Recompute even valid fallback ranges: newly loaded duplicates can invalidate
    // uniqueness. Never rewrite stored IDs, anchors or offsets from this result.
    const index = textIndex(doc.body, state.adapter.previewSelector);
    for (const row of rows) {
      state.fallbackIds.add(row.id);
      const match = contextMatch(index.text, row.anchor);
      state.fallbackStatuses.set(row.id, match.status);
      const range = rangeFromMatch(
        doc.body,
        index,
        match.status === "matched" ? match : null,
      );
      if (range) state.ranges.set(row.id, range);
      else state.ranges.delete(row.id);
    }
  }
  function restoreSources() {
    if (!state.extensionActive) return;
    const previous = JSON.stringify([...state.sourceStatuses]);
    state.sourceStatuses.clear();
    const groups = new Map();
    for (const row of state.annotations) {
      if (legacySource(row)) {
        state.ranges.delete(row.id);
        state.sourceStatuses.set(row.id, "needs-source");
      } else if (row.scope === "document") {
        state.ranges.delete(row.id);
        const key = row.source?.key;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
    }
    const roots = state.adapter
      .documentRoots()
      .filter((root) => !root.closest('[hidden], [aria-hidden="true"]'));
    for (const [key, rows] of groups) {
      const matches = roots.filter(
        (root) => state.adapter.source(root)?.key === key,
      );
      const root = matches.length === 1 ? matches[0] : null;
      const index = root ? textIndex(root) : null;
      for (const row of rows) {
        const match = index
          ? contextMatch(index.text, row.anchor)
          : { status: matches.length ? "ambiguous" : "closed" };
        state.sourceStatuses.set(row.id, match.status);
        if (match.status === "matched")
          state.ranges.set(row.id, rangeFromMatch(root, index, match));
      }
    }
    if (previous !== JSON.stringify([...state.sourceStatuses]))
      state.sendStatus("source-status");
  }
  // Source linking is an explicit source choice, but identical quotes must
  // still be unique. Legacy context may contain adjacent conversation/UI text.
  function linkSource({ destination, anchor }) {
    let root = doc.body,
      source;
    if (destination === "document") {
      const roots = state.adapter
        .documentRoots()
        .filter(
          (r) =>
            !r.closest('[hidden], [aria-hidden="true"]') &&
            state.adapter.source(r),
        );
      if (roots.length !== 1)
        return {
          reason: "Open exactly one supported file preview, then try again.",
        };
      root = roots[0];
      source = state.adapter.source(root);
    } else if (destination !== "conversation") {
      return { reason: "Choose a source." };
    }
    const exclude = source ? "" : state.adapter.previewSelector;
    const index = textIndex(root, exclude);
    const match = contextMatch(index.text, { exact: anchor?.exact });
    if (match.status !== "matched")
      return {
        reason:
          match.status === "ambiguous"
            ? "This quote occurs more than once in that source. Glint cannot safely link it."
            : "The quote was not found in that source. Open the original file or load the passage.",
      };
    return {
      scope: source ? "document" : "conversation",
      ...(source ? { source } : {}),
      anchor: createAnchor(root, rangeFromMatch(root, index, match), exclude),
    };
  }
  function previewRecovery(rows) {
    const index = textIndex(doc.body, state.adapter.previewSelector);
    return rows.map((row) => ({
      id: row.id,
      ...recoveryMatch(index.text, row.anchor),
    }));
  }
  function captureAnchor(root, range, exclude) {
    return createAnchor(root, range, exclude);
  }
  function releaseRendering() {
    updatePdfLayers([]);
    for (const [name, highlight] of ownedHighlights)
      if (css?.highlights.get(name) === highlight)
        css.highlights.delete(name);
    ownedHighlights.clear();
    registered.clear();
    customStyle.remove();
  }
  function clearPdfLayers() {
    updatePdfLayers([]);
  }

  return {
    validRange,
    previewRoots,
    scopeForRange,
    scopeKey,
    annotationRangeValid,
    register,
    restore,
    restoreWithoutIdentity,
    restoreSources,
    linkSource,
    previewRecovery,
    captureAnchor,
    releaseRendering,
    clearPdfLayers,
  };
}
