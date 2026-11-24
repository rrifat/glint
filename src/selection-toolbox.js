import { COLORS, colorValue, textColor } from "./colors.js";
import { loadSavedColors, deleteSavedColor } from "./saved-colors.js";

// The floating selection toolbox owns its own shadow DOM, colour controls,
// drag/positioning and saved-colour management. It holds no annotation or
// conversation state; the caller supplies the rows being edited and receives
// intent callbacks. DOM and colour I/O are injectable for testing.
const template = `<style>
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

export function createSelectionToolbox({
  onSave,
  onRemove,
  onOrganise,
  onError,
  onRequestDismiss,
  loadColors = loadSavedColors,
  removeColor = deleteSavedColor,
  document: doc = document,
  window: win = window,
} = {}) {
  let active = true;
  const host = doc.createElement("div");
  host.dataset.phUi = "";
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.innerHTML = template;
  doc.documentElement.append(host);

  const palette = shadow.querySelector(".palette");
  const status = shadow.querySelector(".status");
  const custom = shadow.querySelector(".custom");
  const paletteDetails = shadow.querySelector(".palette-details");
  const picker = custom.querySelector("[type=color]");
  const hex = custom.querySelector("[type=text]");
  const customToggle = shadow.querySelector(".custom-toggle");
  let statusTimer;
  function notify(message, persistent = false) {
    if (!active) return;
    status.textContent = message;
    status.hidden = false;
    clearTimeout(statusTimer);
    if (!persistent) statusTimer = setTimeout(() => (status.hidden = true), 5000);
  }

  const commonColors = ["yellow", "blue", "green", "pink"];
  function swatch(color) {
    const button = doc.createElement("button");
    button.className = "swatch";
    button.dataset.color = color;
    button.style.setProperty("--swatch", colorValue(color));
    button.style.setProperty("--swatch-ink", textColor(color));
    button.title = `Highlight ${color}`;
    button.setAttribute("aria-label", button.title);
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => onSave?.(color));
    return button;
  }
  for (const color of commonColors)
    shadow.querySelector(".toolbar .swatches").append(swatch(color));
  for (const color of COLORS.filter((color) => !commonColors.includes(color)))
    shadow.querySelector(".extra-swatches").append(swatch(color));

  const savedSection = doc.createElement("div");
  savedSection.className = "saved-section";
  savedSection.hidden = true;
  const savedCaption = doc.createElement("div");
  savedCaption.className = "caption";
  savedCaption.textContent = "Saved custom colours";
  const savedSwatches = doc.createElement("div");
  savedSwatches.className = "swatches saved-swatches";
  savedSwatches.setAttribute("aria-label", "Saved custom colours");
  savedSection.append(savedCaption, savedSwatches);
  shadow.querySelector(".custom-caption").before(savedSection);
  let savedRequest = 0;
  let currentEditing = [];

  async function refreshSavedColors() {
    if (!active) return;
    const request = ++savedRequest;
    try {
      const colors = await loadColors();
      if (request !== savedRequest || palette.hidden) return;
      const activeColors = new Set(
        currentEditing.map((a) => colorValue(a.color)),
      );
      savedSwatches.replaceChildren(
        ...colors.map((color) => {
          const button = swatch(color);
          button.setAttribute(
            "aria-pressed",
            String(activeColors.size === 1 && activeColors.has(color)),
          );
          const entry = doc.createElement("span");
          entry.className = "saved-colour";
          const remove = doc.createElement("button");
          remove.className = "delete-saved-colour";
          remove.textContent = "×";
          remove.title = `Delete saved colour ${color}`;
          remove.setAttribute("aria-label", remove.title);
          remove.addEventListener("mousedown", (event) =>
            event.preventDefault(),
          );
          remove.addEventListener("click", async () => {
            remove.disabled = true;
            try {
              await removeColor(color);
              await refreshSavedColors();
              customToggle.focus();
              notify("Saved colour deleted. Existing highlights are unchanged.");
            } catch (error) {
              onError?.(error);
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
      onError?.(error);
    }
  }

  custom.querySelector(".apply").textContent = "Apply & save";

  const dragHandle = shadow.querySelector(".drag-handle");
  let paletteRect;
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
      Math.min(win.innerWidth - bounds.width - 8, desired.left),
    );
    const top = Math.max(
      8,
      Math.min(win.innerHeight - bounds.height - 8, desired.top),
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
    onSave?.(hex.value.toLowerCase());
  }
  custom.querySelector(".apply").addEventListener("click", applyCustom);
  hex.addEventListener("keydown", (event) => {
    if (event.key === "Enter") applyCustom();
  });

  const removeButton = doc.createElement("button");
  removeButton.className = "remove";
  removeButton.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg><span class="sr-only">Remove highlight</span>';
  removeButton.title = "Remove highlight";
  removeButton.setAttribute("aria-label", "Remove highlight");
  removeButton.hidden = true;
  removeButton.addEventListener("mousedown", (event) => event.preventDefault());
  removeButton.addEventListener("click", () => onRemove?.());
  shadow.querySelector(".toolbar").append(removeButton);

  const organiseGroup = doc.createElement("div");
  organiseGroup.className = "organise-saved";
  organiseGroup.hidden = true;
  const organiseTarget = doc.createElement("select");
  organiseTarget.setAttribute("aria-label", "Saved highlight to organise");
  const organiseButton = doc.createElement("button");
  organiseButton.textContent = "Organise highlight…";
  organiseGroup.append(organiseTarget, organiseButton);
  paletteDetails.append(organiseGroup);
  organiseButton.addEventListener("click", () => {
    const id =
      currentEditing.length === 1 ? currentEditing[0].id : organiseTarget.value;
    if (!id) {
      notify("Choose one saved highlight to organise.");
      return;
    }
    onOrganise?.(id);
  });

  const resizeListener = () => positionPalette();
  const blurListener = () => {
    if (paletteDetails.hidden) onRequestDismiss?.();
  };
  win.addEventListener("resize", resizeListener);
  win.addEventListener("blur", blurListener);

  function show({ rect, editing = [] }) {
    if (!active) return;
    currentEditing = editing;
    organiseGroup.hidden = !currentEditing.length;
    organiseTarget.hidden = currentEditing.length < 2;
    organiseTarget.replaceChildren();
    if (currentEditing.length > 1) {
      const prompt = doc.createElement("option");
      prompt.value = "";
      prompt.textContent = "Choose one highlight…";
      organiseTarget.append(prompt);
      for (const row of currentEditing) {
        const option = doc.createElement("option");
        option.value = row.id;
        option.textContent = row.anchor?.exact?.slice(0, 80) || row.id;
        organiseTarget.append(option);
      }
    }
    removeButton.hidden = !currentEditing.length;
    const label =
      currentEditing.length > 1
        ? `Remove ${currentEditing.length} highlights`
        : "Remove highlight";
    removeButton.querySelector("span").textContent = label;
    removeButton.setAttribute("aria-label", label);
    removeButton.title = label;
    const colors = new Set(currentEditing.map((a) => a.color));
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
    paletteRect = rect;
    palette.hidden = false;
    void refreshSavedColors();
    positionPalette();
  }

  function hide() {
    stopDragging();
    manualPosition = null;
    palette.hidden = true;
    currentEditing = [];
    paletteRect = null;
  }

  function destroy() {
    active = false;
    hide();
    clearTimeout(statusTimer);
    win.removeEventListener("resize", resizeListener);
    win.removeEventListener("blur", blurListener);
  }

  return {
    host,
    notify,
    show,
    hide,
    destroy,
    refreshSavedColors,
    isVisible: () => !palette.hidden,
  };
}
