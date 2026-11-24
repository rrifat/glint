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
  const calls = { save: [], remove: [], organise: [], error: [] };
  let colors = options.colors ?? [];
  const toolbox = createSelectionToolbox({
    onSave: (color) => calls.save.push(color),
    onRemove: () => calls.remove.push(true),
    onOrganise: (id) => calls.organise.push(id),
    onError: (error) => calls.error.push(error),
    onRequestDismiss: () => calls.dismiss?.push(true),
    loadColors: async () => [...colors],
    removeColor: async (color) => {
      colors = colors.filter((value) => value !== color);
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

test("labels multi-selection removal and offers one organise target per row", () => {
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
    assert.deepEqual(h.calls.organise, ["b"]);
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

test("saved colours load on show and deleting calls the injected remover", async () => {
  const h = harness({ colors: ["#123456"] });
  try {
    h.toolbox.show({ rect: { left: 0, bottom: 0 }, editing: [] });
    await settle();
    const section = h.ui.querySelector(".saved-section");
    assert.equal(section.hidden, false);
    const button = h.ui.querySelector('[aria-label="Delete saved colour #123456"]');
    assert.ok(button);
    button.click();
    await settle();
    assert.deepEqual(h.getColors(), []);
    assert.equal(h.ui.querySelector(".saved-section").hidden, true);
    assert.match(h.ui.querySelector(".status").textContent, /deleted/);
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
