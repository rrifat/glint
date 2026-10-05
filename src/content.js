import { captureContext } from "./context-capture.js";
import { createPdfLayerTracker } from "./pdf-layers.js";
import {
  SAVED_COLORS_KEY,
  loadSavedColors,
  deleteSavedColor,
} from "./saved-colors.js";
import { adapterFor } from "./adapters.js";
import { browser, onMessage } from "./browser.js";
import {
  createAnchor,
  resolveAnchor,
  contextMatch,
  textIndex,
  rangeFromMatch,
} from "./anchors.js";
import { recoveryMatch } from "./recovery.js";
import { legacySource } from "./sources.js";
const recoveryDocument = crypto.randomUUID();
const recoveryStatuses = new Map();
import { keyFor, loadConversation } from "./storage.js";
import {
  COLORS,
  colorValue,
  isColor,
  highlightName,
  textColor,
} from "./colors.js";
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
let extensionActive = true;
const pageListeners = [];
function listen(target, type, listener, options) {
  target.addEventListener(type, listener, options);
  pageListeners.push(() => target.removeEventListener(type, listener, options));
}
const supported =
  !!globalThis.CSS?.highlights && typeof Highlight !== "undefined";
const host = document.createElement("div");
host.dataset.phUi = "";
const shadow = host.attachShadow({ mode: "closed" });
shadow.innerHTML = `<style>
:host{all:initial}
.palette{--surface:#202630;--raised:#303947;--ink:#f4f7fb;--muted:#b7c2d0;--line:#465263;--focus:#a8c8ff;--danger:#ff9a9e;position:fixed;z-index:2147483647;width:max-content;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:auto;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:11px;box-shadow:0 16px 40px #0d15234d,0 3px 10px #0d152326;font:12px/1.4 system-ui;box-sizing:border-box;color-scheme:dark}
button,input{font:inherit;box-sizing:border-box}button{cursor:pointer}button:focus-visible,input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.toolbar{display:flex;align-items:center;gap:5px;padding:6px;min-height:44px}
.divider{width:1px;height:22px;background:var(--line);flex:none;margin:0 2px}
.drag-handle,.custom-toggle,.remove{display:grid;place-items:center;flex:none;width:32px;height:32px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--muted)}.custom-toggle{position:relative}
.drag-handle{touch-action:none;user-select:none;cursor:grab}.drag-handle svg{width:13px;height:18px;pointer-events:none}.drag-handle:hover,.drag-handle[data-dragging],.custom-toggle:hover,.custom-toggle[aria-expanded=true],.remove:hover{background:var(--raised);color:var(--ink)}.drag-handle[data-dragging]{cursor:grabbing}
.swatches{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.toolbar .swatches{flex-wrap:nowrap;gap:5px}
.swatch{flex:none;width:29px;height:29px;border:1px solid #0005;border-radius:50%;background:var(--swatch);box-shadow:inset 0 1px 1px #fff6,0 1px 2px #0004;display:grid;place-items:center;padding:0;color:var(--swatch-ink)}
.swatch[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--ink),0 1px 2px #0004}.swatch[aria-pressed=true]::after{content:'✓';font-weight:800;font-size:15px}.swatch:hover{box-shadow:0 0 0 3px var(--raised),inset 0 1px 1px #fff6}.swatch[aria-pressed=true]:hover{box-shadow:0 0 0 3px var(--raised),inset 0 0 0 2px var(--ink)}.swatch:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.custom-toggle svg,.remove svg{width:18px;height:18px;pointer-events:none}.custom-toggle[data-active=true]::after{content:'';position:absolute;right:3px;bottom:3px;width:5px;height:5px;border-radius:50%;background:var(--focus)}.remove{color:var(--danger)}.remove:hover{color:var(--danger)}
.palette-details{border-top:1px solid var(--line);padding:12px 13px 13px}.caption{font-size:10px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin:0 0 9px}.extra-swatches{margin-bottom:12px}
.saved-section{border-top:1px solid var(--line);padding-top:11px;margin-bottom:13px}.saved-swatches{max-height:112px;overflow-y:auto;gap:8px}.saved-colour{display:flex;align-items:center;gap:4px}.delete-saved-colour{display:grid;place-items:center;flex:none;width:24px;height:28px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--muted);font-size:18px;line-height:1}.delete-saved-colour:hover{background:var(--raised);color:var(--danger)}
.custom{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.custom input[type=color]{width:32px;height:32px;padding:3px;border:1px solid var(--line);border-radius:6px;background:var(--raised)}.custom input[type=text]{width:82px;min-width:0;height:32px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--raised);color:var(--ink);font:12px/1.4 ui-monospace,monospace}.apply{height:32px;background:#d9e7ff;color:#182538;border:0;border-radius:6px;padding:6px 9px;font-size:11px;font-weight:700}.apply:hover{background:#edf4ff}
.organise-saved{border-top:1px solid var(--line);margin-top:12px;padding-top:10px;display:flex;gap:6px;flex-wrap:wrap}.organise-saved button,.organise-saved select{background:var(--raised);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px}.organise-saved select{max-width:230px}
.status{position:fixed;bottom:20px;left:20px;background:#202630;color:white;padding:12px;border-radius:8px;font:14px system-ui;z-index:2147483647}[hidden]{display:none!important}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(prefers-color-scheme:dark){.palette{--surface:#252d38;--raised:#374251;--line:#546173;box-shadow:0 18px 44px #0009,0 3px 10px #0006}}
@media(max-width:300px){.toolbar{flex-wrap:wrap}.toolbar .swatches{flex:1}.divider{display:none}}
</style><div class="palette" role="group" aria-label="Highlight controls" hidden><div class="toolbar"><button type="button" class="drag-handle" aria-label="Move highlight toolbox" title="Drag to move, or focus and use arrow keys"><svg viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1"/><circle cx="8" cy="4" r="1"/><circle cx="4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="8" cy="12" r="1"/></svg></button><span class="divider" aria-hidden="true"></span><div class="swatches" role="group" aria-label="Common highlight colours"></div><span class="divider" aria-hidden="true"></span><button type="button" class="custom-toggle" aria-label="More highlight colours" title="More colours" aria-expanded="false"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button></div><div class="palette-details" hidden><div class="caption">More colours</div><div class="swatches extra-swatches" role="group" aria-label="Additional highlight colours"></div><div class="caption custom-caption">Custom colour</div><div class="custom"><input type="color" value="#ffe082" aria-label="Custom colour picker"><input type="text" value="#ffe082" aria-label="Custom colour hex code" spellcheck="false" maxlength="7"><button class="apply">Apply</button></div></div></div><div class="status" role="status" hidden></div>`;
document.documentElement.append(host);
const palette = shadow.querySelector(".palette");
const status = shadow.querySelector(".status");
const custom = shadow.querySelector(".custom");
const paletteDetails = shadow.querySelector(".palette-details");
const picker = custom.querySelector("[type=color]");
const hex = custom.querySelector("[type=text]");
const customToggle = shadow.querySelector(".custom-toggle");
let statusTimer;
function notify(message, persistent = false) {
  status.textContent = message;
  status.hidden = false;
  clearTimeout(statusTimer);
  if (!persistent) statusTimer = setTimeout(() => (status.hidden = true), 5000);
}
function reportError(error) {
  if (/extension context invalidated/i.test(error?.message || String(error))) {
    if (!extensionActive) return;
    extensionActive = false;
    ++generation;
    ++savedRequest;
    observer.disconnect();
    clearTimeout(timer);
    timer = null;
    dirty.clear();
    dismissPalette();
    annotations = [];
    ranges.clear();
    byMessage.clear();
    recoveryStatuses.clear();
    fallbackIds.clear();
    fallbackStatuses.clear();
    sourceStatuses.clear();
    updatePdfLayers([]);
    for (const [name, highlight] of ownedHighlights)
      if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
    ownedHighlights.clear();
    registered.clear();
    customStyle.remove();
    for (const remove of pageListeners.splice(0)) remove();
    // The old context cannot reconnect. A page refresh installs a fresh script.
    notify(
      "Glint was reloaded. Refresh this page to highlight again. Save any unfinished message first.",
      true,
    );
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
function swatch(color) {
  const button = document.createElement("button");
  button.className = "swatch";
  button.dataset.color = color;
  button.style.setProperty("--swatch", colorValue(color));
  button.style.setProperty("--swatch-ink", textColor(color));
  button.title = `Highlight ${color}`;
  button.setAttribute("aria-label", button.title);
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => void save(color));
  return button;
}
const commonColors = ["yellow", "blue", "green", "pink"];
for (const color of commonColors)
  shadow.querySelector(".toolbar .swatches").append(swatch(color));
for (const color of COLORS.filter((color) => !commonColors.includes(color)))
  shadow.querySelector(".extra-swatches").append(swatch(color));
const savedSection = document.createElement("div");
savedSection.className = "saved-section";
savedSection.hidden = true;
const savedCaption = document.createElement("div");
savedCaption.className = "caption";
savedCaption.textContent = "Saved custom colours";
const savedSwatches = document.createElement("div");
savedSwatches.className = "swatches saved-swatches";
savedSwatches.setAttribute("aria-label", "Saved custom colours");
savedSection.append(savedCaption, savedSwatches);
shadow.querySelector(".custom-caption").before(savedSection);
let savedRequest = 0;
async function refreshSavedColors() {
  if (!extensionActive) return;
  const request = ++savedRequest;
  try {
    const colors = await loadSavedColors();
    if (request !== savedRequest || palette.hidden) return;
    const active = new Set(
      annotations
        .filter((a) => editingIds.includes(a.id))
        .map((a) => colorValue(a.color)),
    );
    savedSwatches.replaceChildren(
      ...colors.map((color) => {
        const button = swatch(color);
        button.setAttribute(
          "aria-pressed",
          String(active.size === 1 && active.has(color)),
        );
        const entry = document.createElement("span");
        entry.className = "saved-colour";
        const remove = document.createElement("button");
        remove.className = "delete-saved-colour";
        remove.textContent = "×";
        remove.title = `Delete saved colour ${color}`;
        remove.setAttribute("aria-label", remove.title);
        remove.addEventListener("mousedown", (event) => event.preventDefault());
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          try {
            await deleteSavedColor(color);
            await refreshSavedColors();
            customToggle.focus();
            notify("Saved colour deleted. Existing highlights are unchanged.");
          } catch (error) {
            reportError(error);
            remove.disabled = false;
          }
        });
        entry.append(button, remove);
        return entry;
      }),
    );
    savedSection.hidden = !colors.length;
    positionPalette();
  } catch (error) {
    reportError(error);
  }
}
custom.querySelector(".apply").textContent = "Apply & save";
let paletteRect;
let paletteConversation;
const dragHandle = shadow.querySelector(".drag-handle");
let manualPosition = null;
let drag = null;
function positionPalette() {
  if (!paletteRect || palette.hidden) return;
  const bounds = palette.getBoundingClientRect();
  const desired = manualPosition || {
    left: paletteRect.left,
    top: paletteRect.bottom + 8,
  };
  const left = Math.max(
    8,
    Math.min(innerWidth - bounds.width - 8, desired.left),
  );
  const top = Math.max(
    8,
    Math.min(innerHeight - bounds.height - 8, desired.top),
  );
  palette.style.left = `${left}px`;
  palette.style.top = `${top}px`;
  if (manualPosition) manualPosition = { left, top };
}
function stopDragging() {
  const pointerId = drag?.pointerId;
  drag = null;
  delete dragHandle.dataset.dragging;
  if (pointerId !== undefined && dragHandle.hasPointerCapture(pointerId))
    dragHandle.releasePointerCapture(pointerId);
}
dragHandle.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !event.isPrimary || palette.hidden) return;
  event.preventDefault();
  event.stopPropagation();
  const bounds = palette.getBoundingClientRect();
  dragHandle.setPointerCapture(event.pointerId);
  drag = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    left: bounds.left,
    top: bounds.top,
  };
  dragHandle.dataset.dragging = "";
});
dragHandle.addEventListener("pointermove", (event) => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  event.preventDefault();
  event.stopPropagation();
  manualPosition = {
    left: drag.left + event.clientX - drag.x,
    top: drag.top + event.clientY - drag.y,
  };
  positionPalette();
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
  dragHandle.addEventListener(type, (event) => {
    if (drag?.pointerId === event.pointerId) stopDragging();
    event.stopPropagation();
  });
// Keep page selection handlers from treating a drag as a fresh text selection.
for (const type of ["mousedown", "mouseup", "click"])
  dragHandle.addEventListener(type, (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
dragHandle.addEventListener("keydown", (event) => {
  const direction = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }[event.key];
  if (!direction) return;
  event.preventDefault();
  event.stopPropagation();
  const bounds = palette.getBoundingClientRect();
  const step = event.shiftKey ? 40 : 10;
  manualPosition = {
    left: bounds.left + direction[0] * step,
    top: bounds.top + direction[1] * step,
  };
  positionPalette();
});
listen(window, "resize", positionPalette);
customToggle.addEventListener("click", () => {
  paletteDetails.hidden = !paletteDetails.hidden;
  customToggle.setAttribute("aria-expanded", String(!paletteDetails.hidden));
  positionPalette();
  if (paletteDetails.hidden && paletteDetails.contains(shadow.activeElement))
    customToggle.focus();
});
picker.addEventListener("input", () => {
  hex.value = picker.value;
  hex.removeAttribute("aria-invalid");
});
hex.addEventListener("input", () => {
  if (/^#[\da-f]{6}$/i.test(hex.value)) picker.value = hex.value;
  hex.removeAttribute("aria-invalid");
});
function applyCustom() {
  if (!/^#[\da-f]{6}$/i.test(hex.value)) {
    hex.setAttribute("aria-invalid", "true");
    notify("Enter a six-digit hex colour, such as #a9d5ff.");
    hex.focus();
    return;
  }
  void save(hex.value.toLowerCase());
}
custom.querySelector(".apply").addEventListener("click", applyCustom);
hex.addEventListener("keydown", (event) => {
  if (event.key === "Enter") applyCustom();
});
const removeButton = document.createElement("button");
removeButton.className = "remove";
removeButton.innerHTML =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg><span class="sr-only">Remove highlight</span>';
removeButton.title = "Remove highlight";
removeButton.setAttribute("aria-label", "Remove highlight");
removeButton.hidden = true;
removeButton.addEventListener("mousedown", (event) => event.preventDefault());
removeButton.addEventListener("click", () => void editHighlights("delete"));
shadow.querySelector(".toolbar").append(removeButton);
const organiseGroup = document.createElement("div");
organiseGroup.className = "organise-saved";
organiseGroup.hidden = true;
const organiseTarget = document.createElement("select");
organiseTarget.setAttribute("aria-label", "Saved highlight to organise");
const organiseButton = document.createElement("button");
organiseButton.textContent = "Organise highlight…";
organiseGroup.append(organiseTarget, organiseButton);
paletteDetails.append(organiseGroup);
organiseButton.addEventListener("click", async () => {
  if (
    !extensionActive ||
    adapter.identity() !== conversation ||
    paletteConversation !== conversation
  )
    return;
  const id = editingIds.length === 1 ? editingIds[0] : organiseTarget.value;
  if (!id) {
    notify("Choose one saved highlight to organise.");
    return;
  }
  try {
    const row = annotations.find((a) => a.id === id);
    if (!row || !annotationRangeValid(row, previewRoots()))
      throw new Error("The passage changed. Select it again.");
    const result = await browser.runtime.sendMessage({
      type: "open-organiser",
      conversation,
      id,
    });
    if (!result?.ok)
      throw new Error(
        result?.error || "Could not open the organisation editor.",
      );
    dismissPalette();
  } catch (error) {
    reportError(error);
  }
});
function showPalette(rect) {
  if (!extensionActive) return;
  organiseGroup.hidden = !editingIds.length;
  organiseTarget.hidden = editingIds.length < 2;
  organiseTarget.replaceChildren();
  if (editingIds.length > 1) {
    const prompt = document.createElement("option");
    prompt.value = "";
    prompt.textContent = "Choose one highlight…";
    organiseTarget.append(prompt);
    for (const id of editingIds) {
      const row = annotations.find((a) => a.id === id);
      const option = document.createElement("option");
      option.value = id;
      option.textContent = row?.anchor.exact.slice(0, 80) || id;
      organiseTarget.append(option);
    }
  }
  removeButton.hidden = !editingIds.length;
  removeButton.querySelector("span").textContent =
    editingIds.length > 1
      ? `Remove ${editingIds.length} highlights`
      : "Remove highlight";
  removeButton.setAttribute(
    "aria-label",
    removeButton.querySelector("span").textContent,
  );
  removeButton.title = removeButton.querySelector("span").textContent;
  const colors = new Set(
    annotations.filter((a) => editingIds.includes(a.id)).map((a) => a.color),
  );
  for (const button of shadow.querySelectorAll(".swatch"))
    button.setAttribute(
      "aria-pressed",
      String(colors.size === 1 && colors.has(button.dataset.color)),
    );
  const chosen = colors.size === 1 ? [...colors][0] : null;
  customToggle.dataset.active = String(
    chosen !== null && !commonColors.includes(chosen),
  );
  customToggle.title =
    chosen && !commonColors.includes(chosen)
      ? `More colours · ${chosen} selected`
      : "More colours";
  if (colors.size === 1) {
    picker.value = colorValue([...colors][0]);
    hex.value = picker.value;
  }
  paletteDetails.hidden = true;
  customToggle.setAttribute("aria-expanded", "false");
  paletteConversation = conversation;
  paletteRect = rect;
  palette.hidden = false;
  void refreshSavedColors();
  positionPalette();
}
function selectedHighlights(range) {
  const previews = previewRoots();
  return annotations
    .filter((a) => {
      const saved = ranges.get(a.id);
      return (
        annotationRangeValid(a, previews) &&
        range.compareBoundaryPoints(Range.START_TO_END, saved) > 0 &&
        range.compareBoundaryPoints(Range.END_TO_START, saved) < 0
      );
    })
    .map((a) => a.id);
}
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
  return adapter.previewSelector
    ? [...document.querySelectorAll(adapter.previewSelector)]
    : [];
}
function scopeForRange(range, previews) {
  const root = adapter.documentRoot(range.startContainer);
  const source = root && adapter.source(root);
  if (root) {
    if (!source || !root.contains(range.endContainer))
      throw new Error("Select a passage within one supported file preview.");
    return { root, source, scope: "document", exclude: "" };
  }
  if ((previews || previewRoots()).some((panel) => range.intersectsNode(panel)))
    throw new Error(
      "This preview cannot be identified safely. Select a passage in a supported file preview or in the conversation.",
    );
  let message = adapter.root(range.startContainer);
  if (!message.contains(range.endContainer)) message = document.body;
  return {
    root: message,
    scope:
      message === document.body
        ? adapter.name === "chatgpt" &&
          conversation.startsWith("chatgpt:conversation:")
          ? "conversation"
          : "page"
        : "message",
    exclude: adapter.previewSelector,
  };
}
function scopeKey(info) {
  return info.source?.key || info.scope;
}
function annotationRangeValid(row, previews) {
  const range = ranges.get(row.id);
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
async function editHighlights(type, color) {
  if (!extensionActive) return;
  if (
    adapter.identity() !== conversation ||
    paletteConversation !== conversation
  ) {
    dismissPalette();
    await reload().catch(reportError);
    if (!extensionActive) return;
    notify("The page changed. Select the passage again.");
    return;
  }
  const ids = [...editingIds];
  if (
    (selected && !validRange(selected, selectedText)) ||
    ids.some((id) => {
      const row = annotations.find((a) => a.id === id);
      return !row || !annotationRangeValid(row);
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
    host.contains(element)
  ) {
    dismissPalette();
    return;
  }
  selected = range.cloneRange();
  selectedText = range.toString();
  try {
    selectedScope = scopeKey(scopeForRange(range));
  } catch (error) {
    dismissPalette();
    reportError(error);
    return;
  }
  editingIds = selectedHighlights(range);
  showPalette(range.getBoundingClientRect());
}
listen(document, "mouseup", (event) => {
  if (event.composedPath().includes(host)) return;
  capture();
  if (!getSelection()?.isCollapsed) return;
  // Hit-test range rectangles without inserting wrappers into the page.
  const previews = previewRoots();
  editingIds = annotations
    .filter((a) => {
      const range = ranges.get(a.id);
      return (
        annotationRangeValid(a, previews) &&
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
    showPalette({ left: event.clientX, bottom: event.clientY });
});
function dismissPalette() {
  stopDragging();
  manualPosition = null;
  palette.hidden = true;
  selected = null;
  selectedText = null;
  selectedScope = null;
  editingIds = [];
  paletteRect = null;
  paletteConversation = null;
}
listen(document, "keyup", (event) => {
  if (event.key === "Escape") dismissPalette();
  else if (!event.composedPath().includes(host) && event.shiftKey) capture();
});
listen(
  document,
  "scroll",
  (event) => {
    if (!event.composedPath().includes(host)) dismissPalette();
  },
  true,
);
listen(window, "blur", () => {
  if (paletteDetails.hidden) dismissPalette();
});
async function save(color = "yellow") {
  if (!extensionActive) return;
  if (!isColor(color)) return;
  if (
    adapter.identity() !== conversation ||
    (paletteConversation && paletteConversation !== conversation)
  ) {
    dismissPalette();
    await reload().catch(reportError);
    if (!extensionActive) return;
    notify("The page changed. Select the passage again.");
    return;
  }
  if (editingIds.length) return editHighlights("update", color);
  try {
    if (adapter.identity() !== conversation) await reload();
    if (!supported) throw new Error("Highlights require Firefox 140 or later.");
    const selection = getSelection();
    const range =
      selected ||
      (selection?.rangeCount && !selection.isCollapsed
        ? selection.getRangeAt(0).cloneRange()
        : null);
    if (!validRange(range, selected ? selectedText : range?.toString())) {
      dismissPalette();
      throw new Error("The selection changed. Select the passage again.");
    }
    const info = scopeForRange(range);
    if (selected && selectedScope !== scopeKey(info))
      throw new Error("The source document changed. Select the passage again.");
    const { root } = info;
    const anchor = createAnchor(root, range, info.exclude);
    if (!anchor.exact.trim()) throw new Error("Select readable page text.");
    const annotation = {
      id: crypto.randomUUID(),
      conversation,
      provider: adapter.name,
      messageId: adapter.messageId(root),
      scope: info.scope,
      ...(info.source ? { source: info.source } : {}),
      anchor,
      context: captureContext({
        ...info,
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
const customStyle = document.createElement("style");
customStyle.dataset.phUi = "";
document.documentElement.append(customStyle);
const registered = new Set();
const ownedHighlights = new Map();
const updatePdfLayers = createPdfLayerTracker();
function register() {
  if (!extensionActive || !supported) return;
  const previews = previewRoots();
  const groups = new Map(COLORS.map((color) => [highlightName(color), []]));
  const customColors = new Set();
  for (const annotation of annotations) {
    if (!isColor(annotation.color)) continue;
    const range = ranges.get(annotation.id);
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
      CSS.highlights.delete(name);
      registered.delete(name);
      ownedHighlights.delete(name);
    }
  for (const [name, validRanges] of groups) {
    const highlight = new Highlight(...validRanges);
    CSS.highlights.set(name, highlight);
    ownedHighlights.set(name, highlight);
    registered.add(name);
  }
}
function restore(root) {
  if (!extensionActive) return;
  // One temporary index for all recovered passages, across provider boundaries.
  if (root === document.body && annotations.some((a) => a.recovery)) {
    const index = textIndex(root, adapter.previewSelector);
    let statusChanged = false;
    for (const a of annotations.filter(
      (a) => a.recovery && a.scope !== "document" && !legacySource(a),
    )) {
      const match = recoveryMatch(index.text, a.anchor);
      if (recoveryStatuses.get(a.id) !== match.status) statusChanged = true;
      recoveryStatuses.set(a.id, match.status);
      const range = rangeFromMatch(
        root,
        index,
        match.status === "matched" ? match : null,
      );
      if (range) ranges.set(a.id, range);
      else ranges.delete(a.id);
    }
    if (statusChanged) sendStatus("recovery-status");
  }
  const id = adapter.messageId(root);
  const candidates =
    root === document.body
      ? annotations.filter(
          (a) => a.scope === "page" || a.scope === "conversation",
        )
      : id
        ? [...(byMessage.get(id) || [])]
        : [];
  for (const a of candidates) {
    if (a.recovery || a.scope === "document" || legacySource(a)) continue;
    if (a.scope !== "message" && root !== document.body) continue;
    const range = resolveAnchor(root, a.anchor, adapter.previewSelector);
    if (range) ranges.set(a.id, range);
    else if (
      ranges.get(a.id)?.startContainer &&
      root.contains(ranges.get(a.id).startContainer)
    )
      ranges.delete(a.id);
  }
}
function restoreWithoutIdentity() {
  if (!extensionActive) return;
  const messages = annotations.filter(
    (a) => a.scope === "message" && !a.recovery,
  );
  if (!messages.length) {
    fallbackIds.clear();
    fallbackStatuses.clear();
    return;
  }
  const roots = adapter.roots();
  const loadedIds = new Set(roots.map((root) => adapter.messageId(root)));
  // If an original message returns, it takes precedence over a fallback range.
  for (const root of roots) {
    const rows = byMessage.get(adapter.messageId(root)) || [];
    if (rows.some((row) => row.messageId && fallbackIds.has(row.id))) {
      for (const row of rows) ranges.delete(row.id);
      restore(root);
    }
  }
  fallbackIds.clear();
  fallbackStatuses.clear();
  const rows = messages.filter(
    (a) => !a.messageId || !loadedIds.has(a.messageId),
  );
  if (!rows.length) return;
  // One temporary page index for all missing/anonymous message identities.
  // Recompute even valid fallback ranges: newly loaded duplicates can invalidate
  // uniqueness. Never rewrite stored IDs, anchors or offsets from this result.
  const index = textIndex(document.body, adapter.previewSelector);
  for (const row of rows) {
    fallbackIds.add(row.id);
    const match = contextMatch(index.text, row.anchor);
    fallbackStatuses.set(row.id, match.status);
    const range = rangeFromMatch(
      document.body,
      index,
      match.status === "matched" ? match : null,
    );
    if (range) ranges.set(row.id, range);
    else ranges.delete(row.id);
  }
}
function restoreSources() {
  if (!extensionActive) return;
  const previous = JSON.stringify([...sourceStatuses]);
  sourceStatuses.clear();
  const groups = new Map();
  for (const row of annotations) {
    if (legacySource(row)) {
      ranges.delete(row.id);
      sourceStatuses.set(row.id, "needs-source");
    } else if (row.scope === "document") {
      ranges.delete(row.id);
      const key = row.source?.key;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
  }
  const roots = adapter
    .documentRoots()
    .filter((root) => !root.closest('[hidden], [aria-hidden="true"]'));
  for (const [key, rows] of groups) {
    const matches = roots.filter((root) => adapter.source(root)?.key === key);
    const root = matches.length === 1 ? matches[0] : null;
    const index = root ? textIndex(root) : null;
    for (const row of rows) {
      const match = index
        ? contextMatch(index.text, row.anchor)
        : { status: matches.length ? "ambiguous" : "closed" };
      sourceStatuses.set(row.id, match.status);
      if (match.status === "matched")
        ranges.set(row.id, rangeFromMatch(root, index, match));
    }
  }
  if (previous !== JSON.stringify([...sourceStatuses]))
    sendStatus("source-status");
}
async function reload() {
  if (!extensionActive) return;
  const token = ++generation;
  const next = adapterFor();
  const identity = next.identity();
  if (identity !== conversation) {
    dismissPalette();
    annotations = [];
    ranges.clear();
    recoveryStatuses.clear();
    byMessage.clear();
    fallbackIds.clear();
    fallbackStatuses.clear();
    sourceStatuses.clear();
    dirty.clear();
    register();
  }
  const rows = await loadConversation(identity, location.href, document.title);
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
    restore(root);
  restoreWithoutIdentity();
  restoreSources();
  register();
}
const dirty = new Set();
let timer;
const observer = new MutationObserver((records) => {
  if (!extensionActive) return;
  for (const record of records) {
    if (record.target === host || host.contains(record.target)) continue;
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
      if (adapter.identity() !== conversation) {
        dirty.clear();
        void reload().catch(reportError);
        return;
      }
      for (const a of annotations)
        if (!validRange(ranges.get(a.id), a.anchor.exact)) ranges.delete(a.id);
      for (const root of dirty) if (root.isConnected) restore(root);
      // Page-scoped selections can span several provider messages.
      if (
        annotations.some(
          (a) => a.scope === "page" || a.scope === "conversation",
        )
      )
        restore(document.body);
      restoreWithoutIdentity();
      restoreSources();
      dirty.clear();
      register();
    } catch (error) {
      reportError(error);
    }
  }, 150);
});
observer.observe(document.body, {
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
});
browser.storage.onChanged.addListener((changes, area) => {
  if (!extensionActive || area !== "local") return;
  if (changes[keyFor(conversation)]) void reload().catch(reportError);
  if (changes[SAVED_COLORS_KEY] && !palette.hidden) void refreshSavedColors();
});
onMessage((msg) => {
  if (!extensionActive)
    return Promise.resolve({
      ok: false,
      reason: "Glint was reloaded. Refresh this page to highlight again.",
    });
  if (msg.type === "context-capture")
    return (async () => {
      if (
        msg.url !== location.href ||
        msg.conversation !== adapterFor().identity()
      )
        return { ok: false, reason: "The page changed. Preview again." };
      await reload();
      if (!extensionActive)
        return { ok: false, reason: "Refresh this page first." };
      const row = annotations.find((a) => a.id === msg.id);
      if (!row || !annotationRangeValid(row, previewRoots()))
        return {
          ok: false,
          reason: "Open the original source and load the saved passage first.",
        };
      const range = ranges.get(row.id),
        info = scopeForRange(range);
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
    });
  if (msg.type === "source-link-match") {
    if (
      !supported ||
      msg.url !== location.href ||
      msg.conversation !== adapterFor().identity()
    )
      return Promise.resolve({
        ok: false,
        reason: "The page changed. Preview again.",
      });
    let root = document.body,
      source;
    if (msg.destination === "document") {
      const roots = adapter
        .documentRoots()
        .filter(
          (r) =>
            !r.closest('[hidden], [aria-hidden="true"]') && adapter.source(r),
        );
      if (roots.length !== 1)
        return Promise.resolve({
          ok: false,
          reason: "Open exactly one supported file preview, then try again.",
        });
      root = roots[0];
      source = adapter.source(root);
    } else if (msg.destination !== "conversation") {
      return Promise.resolve({ ok: false, reason: "Choose a source." });
    }
    const exclude = source ? "" : adapter.previewSelector;
    const index = textIndex(root, exclude);
    // Linking is an explicit source choice, but identical quotes must still be
    // unique. Legacy context may contain adjacent conversation/UI text.
    const match = contextMatch(index.text, { exact: msg.anchor?.exact });
    if (match.status !== "matched")
      return Promise.resolve({
        ok: false,
        reason:
          match.status === "ambiguous"
            ? "This quote occurs more than once in that source. Glint cannot safely link it."
            : "The quote was not found in that source. Open the original file or load the passage.",
      });
    return Promise.resolve({
      ok: true,
      document: recoveryDocument,
      scope: source ? "document" : "conversation",
      ...(source ? { source } : {}),
      anchor: createAnchor(root, rangeFromMatch(root, index, match), exclude),
    });
  }
  if (msg.type === "recovery-preview") {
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
    const index = textIndex(document.body, adapter.previewSelector);
    return Promise.resolve({
      ok: true,
      document: recoveryDocument,
      results: msg.rows.map((row) => ({
        id: row.id,
        ...recoveryMatch(index.text, row.anchor),
      })),
    });
  }
  if (msg.type === "highlight") {
    void save();
    return Promise.resolve({ ok: true });
  }
  if (msg.type === "navigate") {
    dismissPalette();
    return reload().catch((error) => {
      reportError(error);
      return { ok: false, reason: error.message };
    });
  }
  if (msg.type === "context")
    return Promise.resolve({
      conversation: adapterFor().identity(),
      title: document.title,
      supported,
      recoveryStatuses: Object.fromEntries(recoveryStatuses),
      sourceStatuses: Object.fromEntries(sourceStatuses),
    });
  if (msg.type === "scroll")
    return (async () => {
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
    })();
});
listen(window, "popstate", () => void reload().catch(reportError));
void reload().catch(reportError);

listen(window, "pagehide", () => {
  dismissPalette();
  updatePdfLayers([]);
});
listen(window, "pageshow", (event) => {
  if (event.persisted) register();
});
