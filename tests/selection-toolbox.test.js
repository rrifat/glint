import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createSelectionToolbox } from "../src/selection-toolbox.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(options = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://example.com/",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  let ui;
  const attach = w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow = function (opts) {
    return (ui = attach.call(this, opts));
  };
  const calls = { save: [], remove: [], note: [], error: [], copy: [] };
  let colors = options.colors ?? [];
  let pins = options.pins ?? null;
  let labels = options.labels ?? {};
  const toolbox = createSelectionToolbox({
    onSave: (color) => calls.save.push(color),
    onRemove: () => calls.remove.push(true),
    onNote: async (id, note) => {
      if (options.failNote) throw new Error("note write failed");
      calls.note.push([id, note]);
    },
    onError: (error) => calls.error.push(error),
    onRequestDismiss: () => calls.dismiss?.push(true),
    loadColors: async () => [...colors],
    removeColor: async (color) => {
      colors = colors.filter((value) => value !== color);
    },
    peekColors: async () => options.peek ?? null,
    loadPins: async () => (pins === null ? null : [...pins]),
    savePins: async (next) => {
      if (options.failPins) throw new Error("pin write failed");
      pins = [...next];
    },
    loadLabels: async () => ({ ...labels }),
    saveLabel: async (color, label) => {
      if (options.failLabels) throw new Error("name write failed");
      labels = { ...labels, [color]: label.trim() };
      if (!labels[color]) delete labels[color];
      return { ...labels };
    },
    copyText: async (text) => {
      if (options.failCopy) throw new Error("clipboard blocked");
      calls.copy.push(text);
    },
    document: w.document,
    window: w,
  });
  return {
    w,
    ui,
    toolbox,
    calls,
    setColors: (next) => (colors = next),
    getColors: () => colors,
    getPins: () => pins,
    getLabels: () => labels,
    setLabels: (next) => (labels = next),
    close: () => dom.window.close(),
  };
}

test("renders common and extra swatches and reflects edited colours", () => {
  const h = harness();
  try {
    assert.equal(h.ui.querySelectorAll(".toolbar .swatch").length, 4);
    assert.equal(h.ui.querySelectorAll(".extra-swatches .swatch").length, 4);
    assert.equal(h.ui.querySelector(".palette").hidden, true);

    h.toolbox.show({
      rect: { left: 10, bottom: 30 },
      editing: [
        { id: "a", color: "blue", anchor: { exact: "Hello world" } },
      ],
    });
    assert.equal(h.toolbox.isVisible(), true);
    assert.equal(
      h.ui.querySelector('.toolbar .swatch[data-color="blue"]').getAttribute(
        "aria-pressed",
      ),
      "true",
    );
    const remove = h.ui.querySelector(".remove");
    assert.equal(remove.hidden, false);
    assert.equal(remove.getAttribute("aria-label"), "Remove highlight");
    remove.click();
    assert.deepEqual(h.calls.remove, [true]);
  } finally {
    h.close();
  }
});

test("labels multi-selection removal and offers a note for one chosen highlight", () => {
  const h = harness();
  try {
    h.toolbox.show({
      rect: { left: 0, bottom: 0 },
      editing: [
        { id: "a", color: "yellow", anchor: { exact: "First passage" } },
        { id: "b", color: "green", anchor: { exact: "Second passage" } },
      ],
    });
    assert.equal(
      h.ui.querySelector(".remove span").textContent,
      "Remove 2 highlights",
    );
    const select = h.ui.querySelector(".organise-saved select");
    assert.equal(select.hidden, false);
    assert.deepEqual(
      [...select.querySelectorAll("option")].map((option) => option.textContent),
      ["Choose one highlight…", "First passage", "Second passage"],
    );
    select.value = "b";
    h.ui.querySelector(".organise-saved button").click();
    assert.equal(h.ui.querySelector(".note-panel").hidden, false);
  } finally {
    h.close();
  }
});

test("custom hex input validates before saving and normalises case", () => {
  const h = harness();
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    const hex = h.ui.querySelector('[aria-label="Custom colour hex code"]');
    hex.value = "#bad";
    h.ui.querySelector(".apply").click();
    assert.deepEqual(h.calls.save, []);
    assert.equal(hex.getAttribute("aria-invalid"), "true");
    assert.match(h.ui.querySelector(".status").textContent, /six-digit hex/);
    hex.value = "#AABBCC";
    h.ui.querySelector(".apply").click();
    assert.deepEqual(h.calls.save, ["#aabbcc"]);
  } finally {
    h.close();
  }
});

test("saved colours load on show and deleting happens through Edit mode", async () => {
  const h = harness({ colors: ["#123456"] });
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    await settle();
    const edit = h.ui.querySelector(".edit-colours");
    assert.equal(edit.hidden, false);
    assert.ok(h.ui.querySelector('.saved-swatch[data-color="#123456"]'));
    edit.click();
    assert.equal(edit.textContent, "Done");
    assert.ok(h.ui.querySelector(".palette-details").hasAttribute("data-editing"));
    assert.equal(h.ui.querySelector(".edit-hint").hidden, false);
    assert.equal(h.ui.querySelector(".add-colour").hidden, true);
    const button = h.ui.querySelector('[aria-label="Delete saved colour #123456"]');
    assert.ok(button);
    button.click();
    await settle();
    assert.deepEqual(h.getColors(), []);
    assert.equal(h.ui.querySelector(".saved-swatch"), null);
    // Edit stays available without saved colours: it also names colours.
    assert.equal(edit.hidden, false);
    assert.equal(h.ui.querySelector(".name-colour").hidden, false);
    edit.click();
    assert.equal(h.ui.querySelector(".palette-details").hasAttribute("data-editing"), false);
    assert.equal(h.ui.querySelector(".add-colour").hidden, false);
    assert.match(h.ui.querySelector(".status").textContent, /deleted/);
  } finally {
    h.close();
  }
});

const barColours = (h) =>
  [...h.ui.querySelectorAll(".toolbar .swatch")].map((b) => b.dataset.color);
const extraColours = (h) =>
  [...h.ui.querySelectorAll(".extra-swatches .swatch")].map(
    (b) => b.dataset.color,
  );

test("toolbar leads with yellow, then pinned, then saved, then preset colours", async () => {
  const h = harness({ colors: ["#111111", "#222222"] });
  try {
    assert.deepEqual(barColours(h), ["yellow", "blue", "green", "pink"]);
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    await settle();
    assert.deepEqual(barColours(h), ["yellow", "#111111", "#222222", "blue"]);
    assert.deepEqual(extraColours(h), [
      "orange",
      "pink",
      "purple",
      "teal",
      "green",
      "peach",
    ]);
    h.setColors(["#111111", "#222222", "#333333", "#444444"]);
    await h.toolbox.refreshSavedColors();
    assert.deepEqual(barColours(h), ["yellow", "#111111", "#222222", "#333333"]);
    // Presets stay reachable in the panel when custom colours fill the toolbar.
    assert.equal(extraColours(h).length, 7);
    assert.ok(!extraColours(h).includes("yellow"));
  } finally {
    h.close();
  }
});

test("Edit mode marks the toolbar colours and pins up to three", async () => {
  const h = harness({
    colors: ["#111111", "#222222", "#333333", "#444444"],
  });
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    await settle();
    h.ui.querySelector(".edit-colours").click();
    const saved = (color) =>
      h.ui.querySelector(`.saved-swatch[data-color="${color}"]`);
    const pinned = () =>
      [...h.ui.querySelectorAll('.saved-swatch[aria-pressed="true"]')].map(
        (b) => b.dataset.color,
      );
    // Before any choice, the first three saved colours are the toolbar's.
    assert.deepEqual(pinned(), ["#111111", "#222222", "#333333"]);
    assert.equal(saved("#444444").getAttribute("aria-label"), "Pin #444444 to toolbar");
    saved("#444444").click();
    await settle();
    assert.match(h.ui.querySelector(".status").textContent, /Unpin one first/);
    assert.equal(h.getPins(), null);
    assert.deepEqual(h.calls.save, [], "pinning does not apply a colour");
    saved("#222222").click();
    await settle();
    assert.deepEqual(h.getPins(), ["#111111", "#333333"]);
    assert.deepEqual(barColours(h), ["yellow", "#111111", "#333333", "blue"]);
    saved("#444444").click();
    await settle();
    assert.deepEqual(h.getPins(), ["#111111", "#333333", "#444444"]);
    assert.deepEqual(pinned(), ["#111111", "#333333", "#444444"]);
    assert.equal(saved("#444444").getAttribute("aria-label"), "Unpin #444444 from toolbar");
    assert.deepEqual(barColours(h), ["yellow", "#111111", "#333333", "#444444"]);
    // Leaving Edit mode restores ordinary highlight swatches.
    h.ui.querySelector(".edit-colours").click();
    saved("#222222").click();
    assert.deepEqual(h.calls.save, ["#222222"]);
    // Reopening the toolbox leaves Edit mode.
    h.toolbox.hide();
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    assert.equal(h.ui.querySelector(".palette-details").hasAttribute("data-editing"), false);
  } finally {
    h.close();
  }
});

test("a failed pin write restores the previous toolbar and reports the error", async () => {
  const h = harness({ colors: ["#111111", "#222222", "#333333", "#444444"], failPins: true });
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    await settle();
    h.ui.querySelector(".edit-colours").click();
    h.ui.querySelector('.saved-swatch[data-color="#111111"]').click();
    await settle();
    assert.deepEqual(barColours(h), ["yellow", "#111111", "#222222", "#333333"]);
    assert.equal(
      h.ui.querySelector('.saved-swatch[data-color="#111111"]').getAttribute("aria-pressed"),
      "true",
    );
    assert.match(h.calls.error[0]?.message, /pin write failed/);
  } finally {
    h.close();
  }
});

test("explicit pins are kept, stale ones ignored, and deletion unpins", async () => {
  const h = harness({
    colors: ["#111111", "#222222"],
    pins: ["#222222", "#999999"],
  });
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    await settle();
    assert.deepEqual(barColours(h), ["yellow", "#222222", "blue", "green"]);
    h.ui.querySelector(".edit-colours").click();
    h.ui.querySelector('[aria-label="Delete saved colour #222222"]').click();
    await settle();
    await settle();
    assert.deepEqual(h.getPins(), ["#999999"]);
    // An explicit choice is respected: #111111 is not pinned automatically.
    assert.deepEqual(barColours(h), ["yellow", "blue", "green", "pink"]);
  } finally {
    h.close();
  }
});

test("local saved colours shape the toolbar before the first show", async () => {
  const h = harness({ peek: ["#abcdef"] });
  try {
    await settle();
    assert.deepEqual(barColours(h), ["yellow", "#abcdef", "blue", "green"]);
  } finally {
    h.close();
  }
});

test("the + tile reveals the custom colour field and Apply saves it", () => {
  const h = harness();
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    const add = h.ui.querySelector(".add-colour");
    const field = h.ui.querySelector(".custom");
    assert.equal(field.hidden, true);
    add.click();
    assert.equal(field.hidden, false);
    assert.equal(add.getAttribute("aria-expanded"), "true");
    assert.equal(h.ui.activeElement, h.ui.querySelector('[aria-label="Custom colour hex code"]'));
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    assert.equal(field.hidden, true, "a new toolbox starts with the field closed");
  } finally {
    h.close();
  }
});

test("destroy deactivates the toolbox and suppresses further output", () => {
  const h = harness();
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    assert.equal(h.toolbox.isVisible(), true);
    h.toolbox.destroy();
    assert.equal(h.toolbox.isVisible(), false);
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    assert.equal(h.toolbox.isVisible(), false);
    h.toolbox.notify("should be ignored");
    assert.equal(h.ui.querySelector(".status").hidden, true);
  } finally {
    h.close();
  }
});

test("colour names show in swatch labels and can be set in Edit mode", async () => {
  const h = harness({ colors: ["#aabbcc"], labels: { "#ffd600": "Ideas" } });
  try {
    await settle();
    assert.equal(
      h.ui.querySelector('.toolbar .swatch[data-color="yellow"]').title,
      "Highlight yellow · Ideas",
    );
    h.toolbox.show({
      rect: { left: 0, bottom: 0 },
      editing: [{ id: "a", color: "#aabbcc", anchor: { exact: "Passage" } }],
    });
    await settle();
    h.ui.querySelector(".custom-toggle").click();
    const nameRow = h.ui.querySelector(".name-colour");
    assert.equal(nameRow.hidden, true, "naming lives in Edit mode");
    h.ui.querySelector(".edit-colours").click();
    assert.equal(nameRow.hidden, false);
    const target = nameRow.querySelector("select");
    assert.equal(target.value, "#aabbcc", "defaults to the edited highlight's colour");
    assert.equal(
      target.querySelector('option[value="yellow"]').textContent,
      "Yellow · Ideas",
    );
    const input = nameRow.querySelector("input");
    input.value = "Quotes";
    nameRow.querySelector(".save-name").click();
    await settle();
    assert.deepEqual(h.getLabels(), { "#ffd600": "Ideas", "#aabbcc": "Quotes" });
    assert.equal(
      target.querySelector('option[value="#aabbcc"]').textContent,
      "#aabbcc · Quotes",
    );
    assert.match(h.ui.querySelector(".status").textContent, /now “Quotes”/);
    // Clearing a name.
    target.value = "yellow";
    target.dispatchEvent(new h.w.Event("change"));
    assert.equal(input.value, "Ideas");
    input.value = "";
    nameRow.querySelector(".save-name").click();
    await settle();
    assert.deepEqual(h.getLabels(), { "#aabbcc": "Quotes" });
    assert.equal(
      h.ui.querySelector('.toolbar .swatch[data-color="yellow"]').title,
      "Highlight yellow",
    );
    // Names changed in another browser arrive through a refresh.
    h.setLabels({ "#2495ff": "Reference" });
    await h.toolbox.refreshSavedColors();
    assert.equal(
      h.ui.querySelector('.swatch[data-color="blue"]').title,
      "Highlight blue · Reference",
    );
  } finally {
    h.close();
  }
});

test("a failed name write keeps the typed name and reports the error", async () => {
  const h = harness({ failLabels: true });
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 } });
    await settle();
    h.ui.querySelector(".custom-toggle").click();
    h.ui.querySelector(".edit-colours").click();
    const nameRow = h.ui.querySelector(".name-colour");
    assert.equal(nameRow.querySelector("select").value, "yellow");
    nameRow.querySelector("input").value = "Ideas";
    nameRow.querySelector(".save-name").click();
    await settle();
    assert.equal(nameRow.querySelector("input").value, "Ideas");
    assert.match(h.calls.error[0].message, /name write failed/);
  } finally {
    h.close();
  }
});

test("pointing at a colour names it, a saved highlight shows its colour as a named pill, and Add a note opens its editor", async () => {
  const h = harness({ colors: ["#aabbcc"], labels: { "#ffd600": "Ideas" } });
  try {
    await settle();
    h.toolbox.show({ rect: { left: 0, bottom: 0 } });
    await settle();
    const tip = h.ui.querySelector(".name-tip");
    const yellow = h.ui.querySelector('.toolbar .swatch[data-color="yellow"]');
    yellow.dispatchEvent(new h.w.Event("pointerenter"));
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, "Ideas");
    yellow.dispatchEvent(new h.w.Event("pointerleave"));
    assert.equal(tip.hidden, true);
    h.ui.querySelector('.toolbar .swatch[data-color="blue"]').dispatchEvent(new h.w.Event("focus"));
    assert.equal(tip.textContent, "Blue", "an unnamed colour shows its own name");
    // New selection: no pill, no note button.
    assert.equal(h.ui.querySelector(".current-colour").hidden, true);
    assert.equal(h.ui.querySelector(".note-button").hidden, true);

    h.toolbox.show({
      rect: { left: 0, bottom: 0 },
      editing: [{ id: "a", color: "yellow", note: "", anchor: { exact: "Saved" } }],
    });
    await settle();
    const pill = h.ui.querySelector(".current-colour");
    assert.equal(pill.hidden, false);
    assert.equal(pill.textContent, "Ideas");
    assert.equal(yellow.hidden, true, "the pill replaces its own swatch");
    const note = h.ui.querySelector(".note-button");
    assert.equal(note.hidden, false);
    assert.equal(note.getAttribute("aria-label"), "Add a note");
    assert.equal(h.ui.querySelector(".organise-saved").hidden, true);
    // The note is written in the toolbox and saved without leaving the page.
    note.click();
    const panel = h.ui.querySelector(".note-panel");
    assert.equal(panel.hidden, false);
    assert.equal(note.getAttribute("aria-expanded"), "true");
    const field = panel.querySelector("textarea");
    assert.equal(h.ui.activeElement, field);
    let leaked = false;
    h.w.document.addEventListener("keydown", () => (leaked = true));
    field.value = "  Worth citing  ";
    field.dispatchEvent(new h.w.KeyboardEvent("keydown", { key: "a", bubbles: true, composed: true }));
    assert.equal(leaked, false, "keystrokes stay out of the page");
    field.dispatchEvent(new h.w.KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    await settle();
    assert.deepEqual(h.calls.note, [["a", "Worth citing"]]);
    assert.equal(panel.hidden, true);
    assert.match(h.ui.querySelector(".status").textContent, /Note saved/);
    assert.equal(note.getAttribute("aria-label"), "Edit note");

    h.toolbox.show({
      rect: { left: 0, bottom: 0 },
      editing: [{ id: "b", color: "#aabbcc", note: "Kept", anchor: { exact: "Other" } }],
    });
    await settle();
    assert.equal(pill.textContent, "#aabbcc");
    assert.equal(yellow.hidden, false);
    assert.equal(note.getAttribute("aria-label"), "Edit note");
  } finally {
    h.close();
  }
});

test("a failed note save keeps the note box open with the text", async () => {
  const h = harness({ failNote: true });
  try {
    h.toolbox.show({
      rect: { left: 0, bottom: 0 },
      editing: [{ id: "a", color: "yellow", note: "", anchor: { exact: "Saved" } }],
    });
    await settle();
    h.ui.querySelector(".note-button").click();
    const panel = h.ui.querySelector(".note-panel");
    panel.querySelector("textarea").value = "Keep me";
    panel.querySelector(".note-save").click();
    await settle();
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelector("textarea").value, "Keep me");
    assert.match(h.calls.error[0].message, /note write failed/);
    panel.querySelector(".note-cancel").click();
    assert.equal(panel.hidden, true);
  } finally {
    h.close();
  }
});

test("Copy sits between Note and Remove and copies one saved passage exactly", async () => {
  const h = harness();
  const fail = harness({ failCopy: true });
  try {
    const exact = "First line\n  second <b>line</b>";
    h.toolbox.show({ rect: { left: 10, bottom: 30 } });
    assert.equal(h.ui.querySelector(".copy-button").hidden, true, "not for a new selection");
    h.toolbox.show({
      rect: { left: 10, bottom: 30 },
      editing: [{ id: "a", color: "yellow", note: "mine", anchor: { exact } }],
    });
    const order = [...h.ui.querySelectorAll(".toolbar > button")]
      .filter((b) => !b.hidden)
      .map((b) => b.className);
    assert.deepEqual(order.slice(-3), ["note-button", "copy-button", "remove"]);
    const copy = h.ui.querySelector(".copy-button");
    assert.equal(copy.getAttribute("aria-label"), "Copy text");
    copy.click();
    await settle();
    assert.deepEqual(h.calls.copy, [exact]);
    assert.equal(h.ui.querySelector(".status").textContent, "Copied");
    assert.equal(h.toolbox.isVisible(), true, "toolbox stays open");

    h.toolbox.show({
      rect: { left: 10, bottom: 30 },
      editing: [
        { id: "a", color: "yellow", anchor: { exact: "One" } },
        { id: "b", color: "blue", anchor: { exact: "Two" } },
      ],
    });
    assert.equal(copy.hidden, true, "overlapping highlights: choose one first");

    fail.toolbox.show({
      rect: { left: 10, bottom: 30 },
      editing: [{ id: "a", color: "yellow", anchor: { exact } }],
    });
    fail.ui.querySelector(".copy-button").click();
    await settle();
    assert.equal(fail.ui.querySelector(".status").textContent, "Could not copy");
  } finally {
    h.close();
    fail.close();
  }
});
