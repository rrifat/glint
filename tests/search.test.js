import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import { searchHighlights } from "../src/highlight-search.js";

const bundle = async (path) =>
  (
    await build({
      entryPoints: [path],
      bundle: true,
      write: false,
      format: "iife",
    })
  ).outputFiles[0].text;
const sidebar = await bundle("src/sidebar.js");
const background = await bundle("src/background.js");
const wait = (ms = 220) => new Promise((resolve) => setTimeout(resolve, ms));
const event = () => ({ addListener() {} });
const row = (id, conversation, exact = `Passage ${id}`) => ({
  id: String(id),
  conversation,
  url: conversation,
  title: "Saved conversation",
  createdAt: Number(id),
  color: "yellow",
  note: "",
  anchor: { exact },
});

test("search scans saved conversations on demand and pages results without retaining rows", async () => {
  const first = "https://example.com/first";
  const second = "https://example.com/second";
  const data = {
    [first]: Array.from({ length: 30 }, (_, i) =>
      row(i + 1, first, `needle ${i + 1}`),
    ),
    [second]: [row(31, second, "another needle")],
  };
  const reads = [];
  const summaries = [
    { conversation: first, title: "First", url: first, updatedAt: 2 },
    { conversation: second, title: "Second", url: second, updatedAt: 1 },
  ];
  const readRows = async (key) => {
    reads.push(key);
    return data[key];
  };
  const page1 = await searchHighlights(summaries, readRows, "NEEDLE");
  assert.equal(page1.results.length, 25);
  assert.deepEqual(page1.next, [0, 25]);
  assert.deepEqual(reads, [first]);
  const page2 = await searchHighlights(
    summaries,
    readRows,
    "needle",
    page1.next,
  );
  assert.equal(page2.results.length, 6);
  assert.equal(page2.next, null);
  assert.deepEqual(reads, [first, first, second]);
  assert.equal(page2.results.at(-1).conversation, second);
  data[second][0].note = "An unusual margin thought";
  assert.equal(
    (await searchHighlights(summaries, readRows, "margin thought")).results[0]
      .id,
    "31",
  );
  assert.equal(
    (await searchHighlights(summaries, readRows, "Second")).results[0].id,
    "31",
  );
  data[second][0].anchor.exact = "The total is the sum of these amounts.";
  assert.equal(
    (await searchHighlights(summaries, readRows, "total sum of")).results[0].id,
    "31",
  );
  const close = await searchHighlights(summaries, readRows, "totl smu");
  assert.equal(close.results[0].id, "31");
  assert.equal(close.results[0].closeMatch, true);
  // Numbers never count as close spellings of other numbers.
  data[second][0].anchor.exact = "Revenue grew in 2024 and in section 51.";
  assert.equal(
    (await searchHighlights(summaries, readRows, "revenue 2023")).results.length,
    0,
  );
  assert.equal(
    (await searchHighlights(summaries, readRows, "section 501")).results.length,
    0,
  );
  assert.equal(
    (await searchHighlights(summaries, readRows, "revenu 2024")).results[0].id,
    "31",
  );
  assert.equal(
    (await searchHighlights(summaries, readRows, "unrelated phrase")).results
      .length,
    0,
  );
  assert.equal(
    (await searchHighlights(summaries, readRows, "  ")).results.length,
    0,
  );
  await assert.rejects(
    searchHighlights(summaries, readRows, "a".repeat(161)),
    /160/,
  );
  await assert.rejects(
    searchHighlights(summaries, readRows, "a", [0, -1]),
    /position/,
  );
});

test("sidebar search is bounded, safe, and restores browsing on clear", async () => {
  const dom = new JSDOM('<div id="app"></div>', {
    url: "https://extension.local/sidebar.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const current = "https://example.com/current";
  const other = "https://example.com/other";
  const unsafe = "<img src=x onerror=alert(1)>";
  const all = Array.from({ length: 30 }, (_, i) => ({
    ...row(i + 1, current, `needle ${i + 1}`),
    title: unsafe,
  }));
  const calls = [];
  const reads = [];
  const openedUrls = [];
  const data = {
    [`annotations:${current}`]: all,
    [`annotations:${other}`]: [row(99, other, "A legacy target passage")],
  };
  w.browser = {
    tabs: {
      query: async () => [{ id: 1, url: current }],
      create: async ({ url }) => openedUrls.push(url),
      sendMessage: async () => ({ conversation: current, title: "Current" }),
      onActivated: event(),
      onUpdated: event(),
    },
    storage: {
      local: {
        get: async (key) => {
          reads.push(key);
          return { [key]: structuredClone(data[key]) };
        },
      },
      onChanged: event(),
    },
    runtime: {
      sendMessage: async (msg) => {
        calls.push(msg.type);
        if (msg.type === "load") return { ok: true, rows: all };
        if (msg.type === "saved-colors") return { ok: true, colors: [] };
        if (msg.type === "library")
          return {
            ok: true,
            summaries: [
              {
                conversation: current,
                title: unsafe,
                url: current,
                updatedAt: 30,
              },
              { conversation: other, title: "Other", url: other, updatedAt: 1 },
            ],
          };
        if (msg.type === "open-highlight") return undefined;
        return { ok: true };
      },
    },
  };
  try {
    w.eval(sidebar);
    await wait(80);
    assert.equal(reads.includes("highlight-library-v1"), false);
    const editor = w.document.querySelector(".current .editor");
    editor.open = true;
    await wait(30);
    const draft = editor.querySelector("textarea");
    draft.value = "Keep this draft";
    draft.dispatchEvent(new w.Event("input"));
    const input = w.document.querySelector("#highlight-search");
    input.value = "needle";
    input.dispatchEvent(new w.Event("input"));
    await wait();
    assert.equal(w.document.querySelectorAll(".search-result").length, 25);
    assert.equal(calls.includes("search-highlights"), false);
    assert.equal(calls.includes("library"), true);
    assert.equal(w.document.querySelectorAll(".search-result img").length, 0);
    assert.equal(w.document.querySelector(".current").hidden, true);
    w.document.querySelector(".search-results .show-more").click();
    await wait(60);
    assert.equal(w.document.querySelectorAll(".search-result").length, 30);
    assert.equal(
      reads.filter((key) => key === `annotations:${current}`).length,
      2,
    );
    w.document.querySelector(".search-clear").click();
    assert.equal(w.document.querySelector(".current").hidden, false);
    assert.equal(w.document.querySelectorAll(".search-result").length, 0);
    assert.equal(w.document.activeElement, input);
    assert.equal(editor.querySelector("textarea").value, "Keep this draft");
    input.value = "legacy target";
    input.dispatchEvent(new w.Event("input"));
    await wait();
    assert.equal(w.document.querySelectorAll(".search-result").length, 1);
    w.document.querySelector(".search-result .quote").click();
    await wait(30);
    assert.deepEqual(openedUrls, [other]);
  } finally {
    w.close();
  }
});

test("opening a saved result waits for its page and asks that page to scroll", async () => {
  const dom = new JSDOM("", { runScripts: "outside-only" });
  const url = "https://example.com/saved";
  const data = { [`annotations:${url}`]: [row(1, url)] };
  let listener;
  let updated;
  let attempts = 0;
  let removedUpdate = false;
  dom.window.browser = {
    storage: {
      local: {
        get: async (key) => ({ [key]: structuredClone(data[key]) }),
        set: async (changes) => Object.assign(data, structuredClone(changes)),
      },
    },
    runtime: {
      getURL: (path) => `moz-extension://glint/${path}`,
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      onInstalled: event(),
    },
    tabs: {
      create: async ({ url: opened }) => {
        assert.equal(opened, url);
        setTimeout(() => updated(9, { status: "complete" }), 10);
        return { id: 9 };
      },
      sendMessage: async (id, msg) => {
        assert.equal(id, 9);
        assert.equal(msg.type, "scroll");
        assert.equal(msg.id, "1");
        assert.equal(msg.notify, true);
        if (++attempts === 1) throw new Error("Content script not ready");
        return { ok: true };
      },
      onUpdated: {
        addListener(fn) {
          updated = fn;
        },
        removeListener(fn) {
          removedUpdate = fn === updated;
        },
      },
      onRemoved: { addListener() {}, removeListener() {} },
    },
    commands: { onCommand: event() },
    contextMenus: { onClicked: event() },
    webNavigation: { onHistoryStateUpdated: event() },
  };
  try {
    dom.window.eval(background);
    const result = await listener(
      { type: "open-highlight", conversation: url, id: "1" },
      { url: "moz-extension://glint/sidebar.html?popup" },
    );
    assert.equal(result.jumped, true);
    assert.equal(attempts, 2);
    assert.equal(removedUpdate, true);
    await assert.rejects(
      listener(
        { type: "open-highlight", conversation: url, id: "missing" },
        { url: "moz-extension://glint/sidebar.html" },
      ),
      /no longer exists/,
    );
  } finally {
    dom.window.close();
  }
});
