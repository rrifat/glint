import { COLORS, colorValue, colorName, textColor } from "./colors.js";
import {
  loadSavedColors,
  deleteSavedColor,
  peekSavedColors,
  loadPinnedColors,
  savePinnedColors,
  MAX_PINNED_COLORS,
  loadColourLabels,
  saveColourLabel,
} from "./saved-colors.js";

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
.swatches{display:flex;align-items:center;gap:5px;flex-wrap:nowrap}
.swatch{position:relative;flex:none;width:29px;height:29px;border:1px solid #0005;border-radius:50%;background:var(--swatch);box-shadow:inset 0 1px 1px #fff6,0 1px 2px #0004;display:grid;place-items:center;padding:0;color:var(--swatch-ink)}
.swatch[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--ink),0 1px 2px #0004}.swatch[aria-pressed=true]::after{content:'✓';font-weight:800;font-size:15px}.swatch:hover{box-shadow:0 0 0 3px var(--raised),inset 0 1px 1px #fff6}.swatch[aria-pressed=true]:hover{box-shadow:0 0 0 3px var(--raised),inset 0 0 0 2px var(--ink)}.swatch:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.custom-toggle svg,.remove svg{width:18px;height:18px;pointer-events:none}.custom-toggle[data-active=true]::after{content:'';position:absolute;right:3px;bottom:3px;width:5px;height:5px;border-radius:50%;background:var(--focus)}.remove{color:var(--danger)}.remove:hover{color:var(--danger)}
.palette-details{contain:inline-size;border-top:1px solid var(--line);padding:11px 12px 12px}
.grid{display:grid;grid-template-columns:repeat(6,29px);justify-content:space-between;column-gap:6px;row-gap:9px}.extra-swatches{grid-template-columns:repeat(7,24px);column-gap:5px}.extra-swatches .swatch{width:24px;height:24px}.extra-swatches .swatch[aria-pressed=true]::after{font-size:12px}
.caption{font-size:10px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin:0}
.colours-head{display:flex;justify-content:space-between;align-items:center;min-height:24px;margin:12px 0 7px}
.edit-colours{border:0;background:transparent;color:var(--focus);font-size:11px;font-weight:600;padding:3px 7px;margin-right:-7px;border-radius:5px}.edit-colours:hover,.edit-colours[aria-pressed=true]{background:var(--raised)}
.saved-colour{position:relative;width:29px;height:29px}
.saved-swatch .pin{display:none;width:14px;height:14px;pointer-events:none}
.delete-saved-colour{position:absolute;top:-6px;right:-6px;display:none;place-items:center;width:18px;height:18px;padding:0;border:1.5px solid var(--danger);border-radius:50%;background:var(--surface);color:var(--danger)}.delete-saved-colour svg{width:8px;height:8px;pointer-events:none}.delete-saved-colour:hover{background:var(--danger);color:var(--surface)}
.palette-details[data-editing] .delete-saved-colour{display:grid}
.palette-details[data-editing] .saved-swatch::after{content:none}
.palette-details[data-editing] .saved-swatch[aria-pressed=true] .pin{display:block}
.add-colour{display:grid;place-items:center;width:29px;height:29px;padding:0;border:1.5px dashed var(--muted);border-radius:50%;background:transparent;color:var(--muted)}.add-colour svg{width:14px;height:14px;pointer-events:none}.add-colour:hover{color:var(--ink);border-color:var(--ink)}.add-colour[aria-expanded=true]{border-style:solid;border-color:var(--focus);color:var(--focus)}
.edit-hint{margin:10px 0 0;font-size:11px;color:var(--muted)}
.name-colour{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}.name-colour .caption{display:block;margin-bottom:7px}
.name-target{display:flex;align-items:center;gap:7px;margin-bottom:7px}.name-swatch{flex:none;width:18px;height:18px;border-radius:50%;border:1px solid #0005;background:var(--swatch)}
.name-target select{flex:1;min-width:0;height:30px;border:1px solid var(--line);border-radius:7px;background:var(--raised);color:var(--ink);padding:0 6px}
.name-colour .joined{margin-top:0}.name-colour .joined input[type=text]{font:12px/1.4 system-ui}
.custom,.joined{display:flex;align-items:stretch;height:34px;margin-top:12px;border:1px solid var(--line);border-radius:8px;background:var(--raised);overflow:hidden}:is(.custom,.joined):focus-within{border-color:var(--focus)}:is(.custom,.joined) :focus-visible{outline-offset:-2px}
.custom input[type=color]{flex:none;width:34px;height:100%;padding:7px;border:0;border-right:1px solid var(--line);background:transparent;cursor:pointer;-webkit-appearance:none;appearance:none}.custom input[type=color]::-webkit-color-swatch-wrapper{padding:0}.custom input[type=color]::-webkit-color-swatch{border:1px solid #0005;border-radius:50%}.custom input[type=color]::-moz-color-swatch{border:1px solid #0005;border-radius:50%}
.custom input[type=text],.joined input[type=text]{flex:1;min-width:0;height:100%;padding:0 9px;border:0;background:transparent;color:var(--ink);font:12px/1.4 ui-monospace,monospace}.custom input[type=text]:focus-visible,.joined input[type=text]:focus-visible{outline:none}.custom input[aria-invalid=true]{color:var(--danger)}
.apply,.save-name{flex:none;border:0;background:var(--focus);color:#182538;padding:0 13px;font-size:11px;font-weight:700}:is(.apply,.save-name):hover{background:#c6dbff}
.organise-saved{border-top:1px solid var(--line);margin-top:12px;padding-top:10px;display:flex;gap:6px;flex-wrap:wrap}.organise-saved button,.organise-saved select{background:var(--raised);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px}.organise-saved select{max-width:100%}
.name-tip{position:fixed;z-index:2147483647;transform:translate(-50%,-100%);padding:4px 9px;border-radius:7px;background:#171a20;color:#fff;font:600 12px/1.4 system-ui;white-space:nowrap;pointer-events:none;box-shadow:0 4px 12px #0d152340}
.current-colour{display:inline-flex;align-items:center;gap:7px;flex:none;height:30px;padding:0 11px 0 6px;border-radius:15px;background:var(--raised);color:var(--ink);font-size:12px;font-weight:600;max-width:140px}.current-colour span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.current-dot{flex:none;width:18px;height:18px;border-radius:50%;border:1px solid #0005;background:var(--swatch)}
.note-button,.copy-button{display:grid;place-items:center;flex:none;width:32px;height:32px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--muted)}.note-button:hover,.copy-button:hover{background:var(--raised);color:var(--ink)}.note-button svg,.copy-button svg{width:16px;height:16px;pointer-events:none}
.note-panel{display:flex;flex-direction:column;gap:8px;min-width:260px;max-width:calc(100vw - 32px);box-sizing:border-box;border-top:1px solid var(--line);padding:10px 12px 12px}
.note-field{width:100%;min-height:68px;box-sizing:border-box;resize:vertical;padding:8px 9px;border:1px solid var(--line);border-radius:8px;background:var(--raised);color:var(--ink);font:13px/1.45 system-ui}.note-field:focus-visible{outline:none;border-color:var(--focus)}
.note-actions{display:flex;justify-content:flex-end;gap:6px}.note-actions button{height:30px;padding:0 12px;border-radius:7px;font-size:12px;font-weight:600}.note-cancel{border:1px solid var(--line);background:transparent;color:var(--ink)}.note-save{border:0;background:var(--focus);color:#182538}.note-save:hover{background:#c6dbff}
.status{position:fixed;bottom:20px;left:20px;max-width:min(380px,calc(100vw - 40px));background:#252d38;color:#f4f7fb;border:1px solid #546173;padding:9px 15px;border-radius:18px;box-shadow:0 10px 28px #0d152340;font:13px/1.4 system-ui;z-index:2147483647;box-sizing:border-box}[hidden]{display:none!important}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(prefers-color-scheme:dark){.palette{--surface:#252d38;--raised:#374251;--line:#546173;box-shadow:0 18px 44px #0009,0 3px 10px #0006}}
@media(max-width:300px){.toolbar{flex-wrap:wrap}.toolbar .swatches{flex:1}.divider{display:none}}
@media(forced-colors:active){.swatch,.add-colour,.delete-saved-colour{forced-color-adjust:none}}
</style><div class="palette" role="group" aria-label="Highlight controls" hidden><div class="toolbar"><button type="button" class="drag-handle" aria-label="Move highlight toolbox" title="Drag to move, or focus and use arrow keys"><svg viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1"/><circle cx="8" cy="4" r="1"/><circle cx="4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="8" cy="12" r="1"/></svg></button><span class="divider" aria-hidden="true"></span><span class="current-colour" hidden><span class="current-dot" aria-hidden="true"></span><span class="current-name"></span></span><div class="swatches" role="group" aria-label="Toolbar highlight colours"></div><span class="divider" aria-hidden="true"></span><button type="button" class="custom-toggle" aria-label="More highlight colours" title="More colours" aria-expanded="false"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button></div><div class="note-panel" hidden><span class="caption" id="note-caption">Note</span><textarea class="note-field" rows="3" aria-labelledby="note-caption" placeholder="Why does this matter?"></textarea><div class="note-actions"><button type="button" class="note-cancel">Cancel</button><button type="button" class="note-save">Save note</button></div></div><div class="palette-details" hidden><div class="grid extra-swatches" role="group" aria-label="More highlight colours"></div><div class="colours-head"><div class="caption" id="your-colours">Your colours</div><button type="button" class="edit-colours" aria-pressed="false" aria-label="Edit your colours">Edit</button></div><div class="grid saved-swatches" role="group" aria-labelledby="your-colours"></div><p class="edit-hint" hidden>Pin up to three to the toolbar. Deleting a colour keeps your highlights.</p><div class="name-colour" hidden><span class="caption">Name a colour</span><div class="name-target"><span class="name-swatch" aria-hidden="true"></span><select aria-label="Colour to name"></select></div><div class="joined name-field"><input type="text" maxlength="64" placeholder="e.g. Ideas" aria-label="Colour name" spellcheck="false"><button type="button" class="save-name">Save</button></div></div><div class="custom" hidden><input type="color" value="#ffe082" aria-label="Custom colour picker"><input type="text" value="#ffe082" aria-label="Custom colour hex code" spellcheck="false" maxlength="7"><button type="button" class="apply" aria-label="Apply and save custom colour">Apply</button></div></div></div><div class="status" role="status" hidden></div><div class="name-tip" aria-hidden="true" hidden></div>`;

const PIN_ICON =
  '<svg class="pin" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 9V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"/></svg>';
const CROSS_ICON =
  '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6"/></svg>';
const PLUS_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M7 2v10M2 7h10"/></svg>';
// Yellow always leads the toolbar; these presets only fill slots the user's
// own colours do not.
const LEAD_COLOR = "yellow";
const FALLBACK_COLORS = ["blue", "green", "pink"];

// Pages without a secure context have no clipboard API; a copy command from
// the click still works there.
async function writeClipboard(text, doc) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch (error) {
    const area = doc.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    doc.body.append(area);
    area.select();
    const copied = doc.execCommand?.("copy");
    area.remove();
    if (!copied) throw error;
  }
}

export function createSelectionToolbox({
  onSave,
  onRemove,
  onNote,
  onError,
  onRequestDismiss,
  loadColors = loadSavedColors,
  removeColor = deleteSavedColor,
  peekColors = peekSavedColors,
  loadPins = loadPinnedColors,
  savePins = savePinnedColors,
  loadLabels = loadColourLabels,
  saveLabel = saveColourLabel,
  copyText = writeClipboard,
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
  const barSwatches = shadow.querySelector(".toolbar .swatches");
  const extraSwatches = shadow.querySelector(".extra-swatches");
  const savedSwatches = shadow.querySelector(".saved-swatches");
  const editButton = shadow.querySelector(".edit-colours");
  const editHint = shadow.querySelector(".edit-hint");
  const nameRow = shadow.querySelector(".name-colour");
  const nameTarget = nameRow.querySelector("select");
  const nameSwatch = nameRow.querySelector(".name-swatch");
  const nameInput = nameRow.querySelector("input");
  const nameSave = nameRow.querySelector(".save-name");
  let labels = {};
  const tip = shadow.querySelector(".name-tip");
  const currentColour = shadow.querySelector(".current-colour");
  // Pointing at a colour names it; a colour without a name shows its own.
  // The tag follows its swatch when the toolbox moves.
  let tipButton = null;
  function placeTip() {
    if (!tipButton?.isConnected || tipButton.hidden || palette.hidden)
      return hideTip();
    const bounds = tipButton.getBoundingClientRect();
    tip.style.left = `${bounds.left + bounds.width / 2}px`;
    tip.style.top = `${bounds.top - 6}px`;
  }
  function showTip(button) {
    if (!active) return;
    const color = button.dataset.color;
    tipButton = button;
    tip.textContent = nameOf(color) || plainName(color);
    tip.hidden = false;
    placeTip();
  }
  function hideTip() {
    tipButton = null;
    tip.hidden = true;
  }
  const nameOf = (color) => labels[colorValue(color)] || "";
  const plainName = (color) =>
    color.startsWith("#") ? color : colorName(color);
  const highlightLabel = (color) =>
    nameOf(color)
      ? `Highlight ${color} · ${nameOf(color)}`
      : `Highlight ${color}`;
  let statusTimer;
  function notify(message, persistent = false) {
    if (!active) return;
    status.textContent = message;
    status.hidden = false;
    clearTimeout(statusTimer);
    if (!persistent) statusTimer = setTimeout(() => (status.hidden = true), 5000);
  }

  function swatch(color) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "swatch";
    button.dataset.color = color;
    button.style.setProperty("--swatch", colorValue(color));
    button.style.setProperty("--swatch-ink", textColor(color));
    button.title = highlightLabel(color);
    button.setAttribute("aria-label", button.title);
    button.addEventListener("mousedown", (event) => event.preventDefault());
    for (const type of ["pointerenter", "focus"])
      button.addEventListener(type, () => showTip(button));
    for (const type of ["pointerleave", "blur"])
      button.addEventListener(type, hideTip);
    button.addEventListener("click", () => {
      if (managing && button.classList.contains("saved-swatch"))
        void togglePin(color);
      else onSave?.(color);
    });
    return button;
  }

  let savedColors = [];
  // null until the user pins or unpins anything; see pinnedColors().
  let pins = null;
  let managing = false;
  let barRendered = [];
  let currentEditing = [];

  const addTile = doc.createElement("button");
  addTile.type = "button";
  addTile.className = "add-colour";
  addTile.innerHTML = PLUS_ICON;
  addTile.title = "Add a custom colour";
  addTile.setAttribute("aria-label", addTile.title);
  addTile.setAttribute("aria-expanded", "false");
  addTile.addEventListener("mousedown", (event) => event.preventDefault());
  addTile.addEventListener("click", () => {
    setAddOpen(custom.hidden);
    if (!custom.hidden) hex.focus();
  });
  savedSwatches.append(addTile);

  function setAddOpen(open) {
    custom.hidden = !open;
    addTile.setAttribute("aria-expanded", String(open));
    positionPalette();
  }

  // The user's colours on the toolbar: explicit pins, or the first saved ones.
  function pinnedColors() {
    return (pins ?? savedColors)
      .filter((color) => savedColors.includes(color))
      .slice(0, MAX_PINNED_COLORS);
  }
  function barColors() {
    return [LEAD_COLOR, ...[...pinnedColors(), ...FALLBACK_COLORS].slice(0, 3)];
  }

  // Re-renders only when the colour list changes, so focus survives refreshes.
  function renderBar() {
    const next = barColors();
    if (next.join() !== barRendered.join()) {
      barRendered = next;
      barSwatches.replaceChildren(...next.map(swatch));
    }
    const extras = COLORS.filter((color) => !next.includes(color));
    if (
      extras.join() !==
      [...extraSwatches.children].map((b) => b.dataset.color).join()
    )
      extraSwatches.replaceChildren(...extras.map(swatch));
  }

  function savedEntry(color) {
    const button = swatch(color);
    button.classList.add("saved-swatch");
    button.insertAdjacentHTML("beforeend", PIN_ICON);
    const entry = doc.createElement("span");
    entry.className = "saved-colour";
    const remove = doc.createElement("button");
    remove.type = "button";
    remove.className = "delete-saved-colour";
    remove.innerHTML = CROSS_ICON;
    remove.title = `Delete saved colour ${color}`;
    remove.setAttribute("aria-label", remove.title);
    remove.addEventListener("mousedown", (event) => event.preventDefault());
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      try {
        await removeColor(color);
        if (pins?.includes(color)) {
          pins = pins.filter((value) => value !== color);
          // Stale pins are ignored when rendering, so a failed cleanup is harmless.
          void Promise.resolve(savePins(pins)).catch(() => {});
        }
        await refreshSavedColors();
        (managing ? editButton : addTile).focus();
        notify("Saved colour deleted. Existing highlights are unchanged.");
      } catch (error) {
        onError?.(error);
        remove.disabled = false;
      }
    });
    entry.append(button, remove);
    return entry;
  }

  function renderSaved() {
    savedSwatches.replaceChildren(...savedColors.map(savedEntry), addTile);
    labelSaved();
  }

  // Names appear in every swatch's tooltip and in the Edit-mode naming row.
  function relabel() {
    for (const button of shadow.querySelectorAll(".swatch:not(.saved-swatch)")) {
      button.title = highlightLabel(button.dataset.color);
      button.setAttribute("aria-label", button.title);
    }
    labelSaved();
    renderNameTargets();
  }
  function nameChoices() {
    return [...new Set([...barRendered, ...COLORS, ...savedColors])];
  }
  function renderNameTargets(preferred) {
    const previous = preferred ?? nameTarget.value;
    const choices = nameChoices();
    nameTarget.replaceChildren(
      ...choices.map((color) => {
        const option = doc.createElement("option");
        option.value = color;
        option.textContent = nameOf(color)
          ? `${plainName(color)} · ${nameOf(color)}`
          : plainName(color);
        return option;
      }),
    );
    nameTarget.value = choices.includes(previous) ? previous : LEAD_COLOR;
    nameSwatch.style.setProperty("--swatch", colorValue(nameTarget.value));
  }
  function chooseNameTarget(color) {
    renderNameTargets(color);
    nameInput.value = nameOf(nameTarget.value);
  }
  nameTarget.addEventListener("change", () => chooseNameTarget(nameTarget.value));
  async function saveName() {
    const color = nameTarget.value;
    nameSave.disabled = true;
    try {
      const saved = await saveLabel(colorValue(color), nameInput.value);
      labels = saved || { ...labels, [colorValue(color)]: nameInput.value.trim() };
      relabel();
      nameInput.value = nameOf(color);
      notify(
        nameOf(color)
          ? `${plainName(color)} is now “${nameOf(color)}”.`
          : `Name cleared from ${plainName(color)}.`,
      );
    } catch (error) {
      onError?.(error);
    } finally {
      nameSave.disabled = false;
    }
  }
  nameSave.addEventListener("click", () => void saveName());
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void saveName();
  });

  function labelSaved() {
    for (const button of savedSwatches.querySelectorAll(".saved-swatch")) {
      const color = button.dataset.color;
      const label = !managing
        ? highlightLabel(color)
        : pinnedColors().includes(color)
          ? `Unpin ${color} from toolbar`
          : `Pin ${color} to toolbar`;
      button.title = label;
      button.setAttribute("aria-label", label);
    }
  }

  function markPressed() {
    const chosen = new Set(currentEditing.map((a) => colorValue(a.color)));
    for (const button of shadow.querySelectorAll(".swatch")) {
      const pressed =
        managing && button.classList.contains("saved-swatch")
          ? pinnedColors().includes(button.dataset.color)
          : chosen.size === 1 && chosen.has(colorValue(button.dataset.color));
      button.setAttribute("aria-pressed", String(pressed));
    }
    const raw = new Set(currentEditing.map((a) => a.color));
    const value = chosen.size === 1 ? [...chosen][0] : null;
    // On a saved highlight, its colour is named in a pill instead of a swatch.
    currentColour.hidden = value === null;
    if (value !== null) {
      const color = [...raw][0];
      currentColour.style.setProperty("--swatch", value);
      currentColour.querySelector(".current-name").textContent =
        nameOf(color) || plainName(color);
      currentColour.title = `This highlight: ${nameOf(color) || plainName(color)}`;
    }
    for (const button of barSwatches.querySelectorAll(".swatch"))
      button.hidden = value !== null && colorValue(button.dataset.color) === value;
    const hiddenChoice =
      value !== null && !barRendered.map(colorValue).includes(value);
    customToggle.dataset.active = String(hiddenChoice);
    customToggle.title = hiddenChoice
      ? `More colours · ${[...raw][0]} selected`
      : "More colours";
  }

  function setManaging(on) {
    managing = on;
    paletteDetails.toggleAttribute("data-editing", on);
    editButton.textContent = on ? "Done" : "Edit";
    editButton.setAttribute("aria-pressed", String(on));
    editButton.setAttribute(
      "aria-label",
      on ? "Finish editing your colours" : "Edit your colours",
    );
    editHint.hidden = !on;
    nameRow.hidden = !on;
    if (on) {
      const chosen = new Set(currentEditing.map((a) => a.color));
      chooseNameTarget(chosen.size === 1 ? [...chosen][0] : LEAD_COLOR);
    }
    addTile.hidden = on;
    if (on) setAddOpen(false);
    labelSaved();
    markPressed();
    positionPalette();
  }
  editButton.addEventListener("mousedown", (event) => event.preventDefault());
  editButton.addEventListener("click", () => setManaging(!managing));

  async function togglePin(color) {
    const previous = pins;
    const current = pinnedColors();
    if (current.includes(color))
      pins = current.filter((value) => value !== color);
    else if (current.length >= MAX_PINNED_COLORS) {
      notify("The toolbar holds three of your colours. Unpin one first.");
      return;
    } else pins = [...current, color];
    renderBar();
    labelSaved();
    markPressed();
    try {
      await savePins(pins);
    } catch (error) {
      pins = previous;
      renderBar();
      labelSaved();
      markPressed();
      onError?.(error);
    }
  }

  function applyColours(colors, pinned, names) {
    savedColors = colors;
    pins = pinned;
    if (names) labels = names;
    renderBar();
    renderSaved();
    relabel();
    markPressed();
    positionPalette();
  }

  let savedRequest = 0;
  async function refreshSavedColors() {
    if (!active) return;
    const request = ++savedRequest;
    try {
      const [colors, pinned, names] = await Promise.all([
        loadColors(),
        loadPins(),
        Promise.resolve(loadLabels()).catch(() => null),
      ]);
      if (!active || request !== savedRequest) return;
      applyColours(colors, pinned, names);
    } catch (error) {
      if (active && request === savedRequest) onError?.(error);
    }
  }

  renderBar();
  // Read local preferences early so the first toolbox already shows the user's
  // colours. show() performs the authoritative load and reports failures.
  void Promise.all([peekColors(), loadPins(), loadLabels()])
    .then(([colors, pinned, names]) => {
      if (!active || savedRequest) return;
      if (names) labels = names;
      if (colors) applyColours(colors, pinned);
      else relabel();
    })
    .catch(() => {});

  const dragHandle = shadow.querySelector(".drag-handle");
  let paletteRect;
  let manualPosition = null;
  let drag = null;
  function positionPalette() {
    if (!paletteRect || palette.hidden) return hideTip();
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
    if (tipButton) placeTip();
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
  const noteButton = doc.createElement("button");
  noteButton.type = "button";
  noteButton.className = "note-button";
  noteButton.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12.5V13h.5L11 5.5 10.5 5 3 12.5ZM9.5 4l2.5 2.5"/></svg>';
  noteButton.hidden = true;
  noteButton.addEventListener("mousedown", (event) => event.preventDefault());
  noteButton.addEventListener("click", () => {
    if (!notePanel.hidden) closeNote();
    else if (currentEditing.length === 1) openNote(currentEditing[0].id);
  });
  // Copies the saved passage exactly, as the panel's card copy button does.
  const copyButton = doc.createElement("button");
  copyButton.type = "button";
  copyButton.className = "copy-button";
  copyButton.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 3.6V3.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3.5V9A1.5 1.5 0 0 0 4 10.5h.1"/></svg>';
  copyButton.title = "Copy text";
  copyButton.setAttribute("aria-label", "Copy text");
  copyButton.hidden = true;
  copyButton.addEventListener("mousedown", (event) => event.preventDefault());
  copyButton.addEventListener("click", async () => {
    const text = currentEditing.length === 1 && currentEditing[0].anchor?.exact;
    if (!text) return;
    try {
      await copyText(text, doc);
      notify("Copied");
    } catch {
      notify("Could not copy");
    }
  });
  shadow.querySelector(".toolbar").append(noteButton, copyButton, removeButton);

  // A short note box inside the toolbox, saved without leaving the page.
  const notePanel = shadow.querySelector(".note-panel");
  const noteField = notePanel.querySelector(".note-field");
  const noteSave = notePanel.querySelector(".note-save");
  let noteTarget = null;
  function labelNoteButton() {
    const label = currentEditing[0]?.note ? "Edit note" : "Add a note";
    noteButton.title = label;
    noteButton.setAttribute("aria-label", label);
    noteButton.setAttribute("aria-expanded", String(!notePanel.hidden));
  }
  function openNote(id) {
    const row = currentEditing.find((item) => item.id === id);
    if (!row) return;
    noteTarget = row;
    noteField.value = row.note || "";
    notePanel.hidden = false;
    paletteDetails.hidden = true;
    customToggle.setAttribute("aria-expanded", "false");
    labelNoteButton();
    positionPalette();
    noteField.focus();
  }
  function closeNote() {
    notePanel.hidden = true;
    noteTarget = null;
    labelNoteButton();
    positionPalette();
  }
  async function saveNote() {
    if (!noteTarget) return;
    const row = noteTarget,
      value = noteField.value.trim();
    noteSave.disabled = true;
    try {
      await onNote?.(row.id, value);
      row.note = value;
      closeNote();
      notify(value ? "Note saved." : "Note removed.");
    } catch (error) {
      onError?.(error);
    } finally {
      noteSave.disabled = false;
    }
  }
  noteSave.addEventListener("click", () => void saveNote());
  notePanel
    .querySelector(".note-cancel")
    .addEventListener("click", () => closeNote());
  noteField.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void saveNote();
    } else if (event.key === "Escape") closeNote();
  });
  // Pages such as chats grab keystrokes to focus their own input; typing a
  // note must not reach them.
  for (const type of ["keydown", "keyup", "keypress", "input"])
    noteField.addEventListener(type, (event) => event.stopPropagation());

  const organiseGroup = doc.createElement("div");
  organiseGroup.className = "organise-saved";
  organiseGroup.hidden = true;
  const organiseTarget = doc.createElement("select");
  organiseTarget.setAttribute("aria-label", "Saved highlight to add a note to");
  const organiseButton = doc.createElement("button");
  organiseButton.textContent = "Add a note…";
  organiseGroup.append(organiseTarget, organiseButton);
  paletteDetails.append(organiseGroup);
  organiseButton.addEventListener("click", () => {
    const id =
      currentEditing.length === 1 ? currentEditing[0].id : organiseTarget.value;
    if (!id) {
      notify("Choose one saved highlight first.");
      return;
    }
    openNote(id);
  });

  const resizeListener = () => positionPalette();
  const blurListener = () => {
    if (paletteDetails.hidden && notePanel.hidden) onRequestDismiss?.();
  };
  win.addEventListener("resize", resizeListener);
  win.addEventListener("blur", blurListener);

  function show({ rect, editing = [] }) {
    if (!active) return;
    currentEditing = editing;
    organiseGroup.hidden = currentEditing.length < 2;
    noteButton.hidden = currentEditing.length !== 1;
    copyButton.hidden = currentEditing.length !== 1;
    notePanel.hidden = true;
    noteTarget = null;
    labelNoteButton();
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
    if (managing) setManaging(false);
    setAddOpen(false);
    markPressed();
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
    hideTip();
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
