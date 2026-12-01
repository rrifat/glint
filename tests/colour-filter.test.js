import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { randomUUID, webcrypto } from "node:crypto";
import {
  countColours,
  matchesColour,
  summaryCount,
  colourCaption,
  normaliseColourLabels,
  COLOUR_LABELS_KEY,
  inScope,
  clipLabel,
  colourTitle,
} from "../src/colour-filter.js";
import { summarize } from "../src/storage.js";

test("colour filtering uses visual colour identity and combines with archive and source", () => {
  const row = { id: "one", conversation: "web:one", color: "green" };
  assert.equal(matchesColour(row, "#20CF55"), true);
  assert.equal(matchesColour({ ...row, color: "#20cf55" }, "green"), true);
  assert.equal(matchesColour(row, "blue"), false);
  assert.equal(matchesColour(row, "bad"), false);
  assert.equal(inScope(row, { colour: "green", source: "web:one" }), true);
  assert.equal(inScope(row, { colour: "green", source: "web:two" }), false);
  assert.equal(inScope(row, { colour: "blue" }), false);
  assert.equal(inScope({ ...row, archived: true }, { colour: "green" }), false);
  assert.equal(
    inScope({ ...row, archived: true }, { archive: "archived", colour: "green" }),
    true,
  );
  const counts = countColours([
    row,
    { ...row, color: "#20CF55" },
    { ...row, archived: true },
    { ...row, color: "#123456" },
  ]);
  assert.deepEqual(counts["#20cf55"], { active: 2, archived: 1 });
  const summary = {
    count: 4,
    activeCount: 3,
    archivedCount: 1,
    colourCounts: counts,
  };
  assert.equal(summaryCount(summary, "active", "green"), 2);
  assert.equal(summaryCount(summary, "archived", "#20CF55"), 1);
  assert.equal(summaryCount(summary, "all", "green"), 3);
  assert.equal(summaryCount(summary, "active", "blue"), 0);
});

test("optional colour purposes are bounded text labels and never change matching", () => {
  const labels = normaliseColourLabels({
    green: "  To try  ",
    "#20CF55": "Ideas",
    "#123456": "<script>Reading</script>",
    bad: "ignored",
    blue: "x".repeat(80),
    yellow: "",
  });
  assert.equal(labels["#20cf55"], "Ideas");
  assert.equal(labels["#2495ff"].length, 64);
  assert.equal(Object.hasOwn(labels, "bad"), false);
  assert.equal(colourCaption("green", labels), "Green · Ideas");
  assert.equal(colourCaption("#20CF55", labels), "Green · Ideas");
  assert.equal(matchesColour({ color: "green" }, "#20cf55"), true);
  assert.equal(colourTitle("green", labels), "Ideas");
  assert.equal(colourTitle("#abcdef", labels), "Custom #abcdef");
  // The 64-unit limit never splits a character (the Mac helper checks it too).
  const clipped = clipLabel("a" + "😀".repeat(40));
  assert.ok(clipped.length <= 64);
  assert.equal(clipped, "a" + "😀".repeat(31));
});

const bundle = async (path) =>
  (
    await build({
      entryPoints: [path],
      bundle: true,
      write: false,
      format: "iife",
    })
  ).outputFiles[0].text;
const sidebarCode = await bundle("src/sidebar.js");
const backgroundCode = await bundle("src/background.js");
const event = () => {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1),
    emit: (...args) => listeners.forEach((fn) => fn(...args)),
  };
};
const settle = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));

test("sidebar colours apply before paging across Sources, saved groups, the Colours view and search; names and failed saves preserve original records", async () => {
  const dom = new JSDOM('<div id="app"></div>', {
    url: "https://extension.example/sidebar.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  Object.defineProperty(w.crypto, "randomUUID", { value: randomUUID });
  const current = "web:https://example.com/current",
    other = "web:https://elsewhere.example/saved";
  const row = (id, conversation, color, extra = {}) => ({
    id,
    conversation,
    url: conversation.slice(4),
    title: "Fixture",
    provider: "web",
    scope: "page",
    note: "",
    color,
    createdAt: Number(id) || 1,
    anchor: {
      exact: `Kept passage ${id}`,
      prefix: "",
      suffix: "",
      start: 0,
      end: 15,
    },
    ...extra,
  });
  const currentRows = [
    ...Array.from({ length: 30 }, (_, i) =>
      row(String(i + 1), current, i < 27 ? "blue" : "green"),
    ),
    row("31", current, "#20CF55"),
    row("32", current, "green", { archived: true }),
  ];
  const otherRows = [row("40", other, "#123456"), row("41", other, "green")];
  const data = {
    "identity-schema-version": 1,
    [`annotations:${current}`]: currentRows,
    [`annotations:${other}`]: otherRows,
    "highlight-library-v1": [
      summarize(current, currentRows),
      summarize(other, otherRows),
    ].map(({ colourCounts: ignored, ...summary }) => summary),
    "glint-collections-v1": [
      {
        id: "ideas",
        name: "Ideas",
        description: "",
        updatedAt: 1,
        deleted: false,
      },
    ],
    "glint-memberships-v1": [
      {
        id: "membership",
        conversation: current,
        highlightId: "30",
        collectionId: "ideas",
        active: true,
        updatedAt: 1,
      },
    ],
  };
  const original = structuredClone({ current: currentRows, other: otherRows });
  const storageChanged = event(),
    messages = [],
    reads = [];
  let backgroundListener,
    failLabels = false;
  const storage = {
    async get(keys) {
      reads.push(keys);
      return structuredClone(
        keys === null
          ? data
          : Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map((key) => [
                key,
                data[key],
              ]),
            ),
      );
    },
    async set(changes) {
      if (failLabels && changes[COLOUR_LABELS_KEY])
        throw new Error("storage unavailable");
      const changeEvent = Object.fromEntries(
        Object.entries(changes).map(([key, value]) => [
          key,
          { oldValue: data[key], newValue: value },
        ]),
      );
      Object.assign(data, structuredClone(changes));
      storageChanged.emit(changeEvent, "local");
    },
    async remove(key) {
      delete data[key];
    },
  };
  w.browser = {
    storage: { local: storage, onChanged: storageChanged },
    tabs: {
      query: async () => [
        { id: 1, windowId: 1, url: current.slice(4), title: "Fixture" },
      ],
      sendMessage: async () => ({
        conversation: current,
        title: "Fixture",
        supported: true,
      }),
      onActivated: event(),
      onUpdated: event(),
    },
    runtime: {
      getURL: (file) => `https://extension.example/${file}`,
      onMessage: {
        addListener: (fn) => {
          backgroundListener ||= fn;
        },
      },
      onInstalled: event(),
      sendMessage: async (message) => {
        messages.push(message);
        return backgroundListener(message, {
          url: "https://extension.example/sidebar.html",
        });
      },
    },
    commands: { onCommand: event() },
    contextMenus: { onClicked: event() },
    webNavigation: { onHistoryStateUpdated: event() },
  };
  const choose = (label, value) => {
    const select = w.document.querySelector(`[aria-label="${label}"]`);
    select.value = value;
    select.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  const click = (text) =>
    [...w.document.querySelectorAll("button")]
      .find((button) => button.textContent === text)
      .click();
  try {
    w.eval(backgroundCode);
    w.eval(sidebarCode);
    await settle();
    assert.equal(
      w.document.querySelectorAll(".current .highlight-card").length,
      25,
    );
    assert.equal(
      messages.some((m) => m.type === "library"),
      false,
    );
    assert.equal(reads.includes(`annotations:${other}`), false);
    const filter = w.document.querySelector(
      '[aria-label="Filter highlights by colour"]',
    );
    filter.focus();
    await settle();
    assert.ok(
      data["highlight-library-v1"].every((summary) => summary.colourCounts),
    );
    assert.equal(
      filter.querySelector('option[value="#123456"]').textContent,
      "Custom #123456",
    );
    choose("Filter highlights by colour", "#20cf55");
    await settle();
    assert.equal(
      w.document.querySelectorAll(".current .highlight-card").length,
      4,
    );
    assert.equal(w.document.querySelector(".current .count").textContent, "4");
    w.document.querySelector(".current .select-highlight input").click();
    choose("Filter highlights by colour", "#2495ff");
    await settle();
    assert.match(
      w.document.querySelector(".selected-reuse").textContent,
      /1 selected.*1 outside current view/,
    );
    choose("Filter highlights by colour", "#123456");
    await settle();
    assert.equal(
      w.document.querySelectorAll(".current .highlight-card").length,
      0,
    );
    assert.match(
      w.document.querySelector(".current .empty").textContent,
      /No highlights match this colour/,
    );
    w.document.querySelector(".library").open = true;
    await settle();
    assert.equal(w.document.querySelectorAll(".conversation").length, 1);
    assert.equal(
      w.document.querySelector(".conversation .count").textContent,
      "1",
    );
    w.document.querySelector(".website").open = true;
    w.document.querySelector(".conversation").open = true;
    await settle();
    assert.equal(
      w.document.querySelectorAll(".conversation .highlight-card").length,
      1,
    );
    const search = w.document.querySelector(
      "[type=search][id=highlight-search]",
    );
    search.value = "Kept passage";
    search.dispatchEvent(new w.Event("input"));
    await settle(300);
    assert.equal(
      w.document.querySelectorAll(".search-list .highlight-card").length,
      1,
    );
    assert.match(
      w.document.querySelector(".search-list .quote").textContent,
      /40/,
    );
    assert.equal(
      w.document.querySelector(".search-list .archive-highlight").textContent,
      "Archive highlight",
    );
    click("Clear");
    choose("Filter highlights by colour", "#20cf55");
    click("Colours");
    await settle();
    const coloursView = w.document.querySelector(".colours-view");
    const row = (name) =>
      [...coloursView.querySelectorAll(".colour-row")].find((item) =>
        item.querySelector(".colour-choice").textContent.startsWith(name),
      );
    assert.equal(
      row("Green").querySelector(".colour-choice").getAttribute("aria-pressed"),
      "true",
    );
    assert.match(row("Green").textContent, /5 highlights/);
    assert.match(row("Blue").textContent, /27 highlights/);
    assert.ok(row("Custom #123456"), "every colour in use is listed");
    // Green across every saved page, including the unopened conversation.
    assert.deepEqual(
      [...coloursView.querySelectorAll(".quote")].map((q) => q.textContent),
      [
        "Kept passage 41",
        "Kept passage 31",
        "Kept passage 30",
        "Kept passage 29",
        "Kept passage 28",
      ],
    );
    row("Blue").querySelector(".colour-choice").click();
    await settle();
    assert.equal(filter.value, "#2495ff");
    assert.equal(coloursView.querySelectorAll(".highlight-card").length, 25);
    assert.equal(coloursView.querySelector(".show-more").hidden, false);
    row("Green").querySelector(".colour-choice").click();
    await settle();
    search.value = "Kept passage";
    search.dispatchEvent(new w.Event("input"));
    await settle(300);
    assert.equal(
      w.document.querySelectorAll(".search-list .highlight-card").length,
      5,
    );
    click("Clear");
    click("Colours");
    await settle();
    row("Green").querySelector(".rename-colour").click();
    const purpose = w.document.querySelector('[aria-label="Name for Green"]');
    purpose.value = "Ideas";
    // Another open panel names a different colour while this one is open.
    await storage.set({ [COLOUR_LABELS_KEY]: { "#2495ff": "Reference" } });
    await settle();
    failLabels = true;
    row("Green").querySelector(".colour-rename button[type=submit]").click();
    await settle();
    assert.equal(purpose.value, "Ideas");
    assert.match(row("Green").textContent, /Not saved: storage unavailable/);
    failLabels = false;
    row("Green").querySelector(".colour-rename button[type=submit]").click();
    await settle();
    assert.equal(data[COLOUR_LABELS_KEY]["#20cf55"], "Ideas");
    assert.equal(data[COLOUR_LABELS_KEY]["#2495ff"], "Reference");
    assert.ok(row("Ideas"), "the name replaces the plain colour name");
    assert.match(row("Ideas").textContent, /Green · 5 highlights/);
    assert.equal(row("Ideas").querySelector(".colour-rename").hidden, true);
    assert.equal(filter.selectedOptions[0].textContent, "Green · Ideas");
    assert.equal(
      coloursView.querySelector(".card-colour-name").textContent,
      "Ideas",
    );
    click("Sources");
    choose("Archive filter", "archived");
    await settle();
    assert.equal(
      w.document.querySelector(".current .quote").textContent,
      "Kept passage 32",
    );
    click("Review");
    assert.equal(w.document.querySelector(".highlight-filters").hidden, true);
    click("Sources");
    choose("Archive filter", "active");
    choose("Filter highlights by colour", "#20cf55");
    await settle();
    assert.equal(
      w.document.querySelector(".current .card-colour-name").textContent,
      "Ideas",
    );
    const editor = w.document.querySelector(".current .editor");
    editor.open = true;
    editor.dispatchEvent(new w.Event("toggle"));
    await settle();
    assert.equal(
      editor.querySelector('option[value="green"]').textContent,
      "Green · Ideas",
    );
    assert.deepEqual(data[`annotations:${current}`], original.current);
    assert.deepEqual(data[`annotations:${other}`], original.other);
  } finally {
    w.close();
  }
});
