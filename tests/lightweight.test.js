import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "esbuild";

const code = (
  await build({ entryPoints: ["src/content.js"], bundle: true, write: false, format: "iife" })
).outputFiles[0].text;
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const url = "https://example.com/article";
const conversation = `web:${url}`;
const key = `annotations:${conversation}`;

function page(stored = []) {
  const dom = new JSDOM(
    "<title>Article</title><body><main><h1>Article</h1><p>Hello world. A saved passage.</p><p>Other text.</p></main></body>",
    { url, runScripts: "outside-only", pretendToBeVisual: true },
  );
  const w = dom.window;
  const data = { "identity-schema-version": 1, [key]: structuredClone(stored) };
  const messages = [],
    observers = [],
    observing = [],
    registrations = [];
  let changed;
  const Observer = w.MutationObserver;
  w.MutationObserver = class extends Observer {
    constructor(callback) {
      super(callback);
      observers.push(this);
    }
    observe(...args) {
      observing.push(true);
      super.observe(...args);
    }
    disconnect() {
      observing.push(false);
      super.disconnect();
    }
  };
  const highlights = new Map();
  w.CSS = {
    highlights: {
      set: (name, value) => (registrations.push(name), highlights.set(name, value)),
      get: (name) => highlights.get(name),
      delete: (name) => highlights.delete(name),
      has: (name) => highlights.has(name),
      values: () => highlights.values(),
    },
  };
  w.Highlight = class extends Set {
    constructor(...ranges) {
      super(ranges);
    }
  };
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, bottom: 0 });
  w.Range.prototype.getClientRects = () => [];
  w.browser = {
    storage: {
      local: {
        async get(keys) {
          return structuredClone(
            Object.fromEntries([keys].flat().map((k) => [k, data[k]])),
          );
        },
      },
      onChanged: { addListener: (fn) => (changed = fn) },
    },
    runtime: {
      onMessage: { addListener() {} },
      async sendMessage(message) {
        messages.push(message.type);
        if (message.type === "load") return { ok: true, rows: structuredClone(data[key]) };
        if (message.type === "save") {
          data[key] = [...data[key], message.annotation];
          return { ok: true };
        }
        return { ok: true, colors: [] };
      },
    },
  };
  w.eval(code);
  return {
    w,
    data,
    messages,
    registrations,
    watching: () => observing.at(-1) === true,
    change: (newValue, oldValue = []) =>
      changed({ [key]: { oldValue, newValue } }, "local"),
    close() {
      for (const observer of observers) Observer.prototype.disconnect.call(observer);
      w.close();
    },
  };
}

test("a page without highlights is not watched, does not wake the background and has no toolbox", async () => {
  const p = page();
  try {
    await settle();
    assert.equal(p.watching(), false);
    assert.deepEqual(p.messages, [], "no background message on load");
    assert.equal(p.w.document.querySelector("div[data-ph-ui]"), null);
    // Page activity costs nothing.
    for (let i = 0; i < 20; i++) p.w.document.querySelector("main").append(p.w.document.createElement("p"));
    await settle(250);
    assert.deepEqual(p.registrations, []);
    // Starting a selection builds the toolbox before it is shown.
    const range = p.w.document.createRange();
    range.selectNodeContents(p.w.document.querySelector("p"));
    p.w.getSelection().addRange(range);
    p.w.document.dispatchEvent(new p.w.Event("selectionchange"));
    assert.ok(p.w.document.querySelector("div[data-ph-ui]"));
  } finally {
    p.close();
  }
});

test("the first highlight starts watching; unrelated page changes do not redraw", async () => {
  const p = page();
  try {
    await settle();
    const text = p.w.document.querySelector("p").firstChild;
    const row = {
      id: "first",
      conversation,
      provider: "web",
      scope: "page",
      url,
      title: "Article",
      note: "",
      color: "yellow",
      messageId: null,
      createdAt: 1,
      anchor: { exact: "Hello world", prefix: "Article", suffix: ". A saved passage.Other text.", start: 7, end: 18 },
    };
    // A highlight arriving (saved here or synced from another browser).
    p.data[key] = [row];
    p.change([row]);
    await settle();
    assert.equal(p.watching(), true);
    assert.equal(p.w.CSS.highlights.get("ph-yellow").size, 1);
    assert.equal(text.isConnected, true);
    const drawn = p.registrations.length;
    for (let i = 0; i < 20; i++) p.w.document.querySelector("main").append(p.w.document.createElement("p"));
    await settle(250);
    assert.equal(p.registrations.length, drawn, "no redraw when no highlight changed");
    // Removing the highlighted text does redraw.
    p.w.document.querySelector("p").remove();
    await settle(250);
    assert.ok(p.registrations.length > drawn);
    assert.equal(p.w.CSS.highlights.get("ph-yellow").size, 0);
    // Removing the last highlight stops watching.
    p.data[key] = [];
    p.change([], [row]);
    await settle();
    assert.equal(p.watching(), false);
  } finally {
    p.close();
  }
});

test("the background is asked only when the stored URL or title needs updating", async () => {
  const stored = {
    id: "old",
    conversation,
    provider: "web",
    scope: "page",
    url,
    title: "Old title",
    note: "",
    color: "yellow",
    messageId: null,
    createdAt: 1,
    anchor: { exact: "Hello world", prefix: "", suffix: "", start: 0, end: 11 },
  };
  const p = page([stored]);
  try {
    await settle();
    assert.deepEqual(p.messages, ["load"], "title changed, so the background updates it");
  } finally {
    p.close();
  }
  const q = page([{ ...stored, title: "Article" }]);
  try {
    await settle();
    assert.deepEqual(q.messages, [], "nothing to update, background stays asleep");
    assert.equal(q.w.CSS.highlights.get("ph-yellow")?.size, 1);
  } finally {
    q.close();
  }
});
