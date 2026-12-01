import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "esbuild";

const bundle = async (path) =>
  (await build({ entryPoints: [path], bundle: true, write: false, format: "iife" }))
    .outputFiles[0].text;
const contentCode = await bundle("src/content.js");
const backgroundCode = await bundle("src/background.js");
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const event = () => {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1),
    emit: (...args) => listeners.forEach((fn) => fn(...args)),
  };
};

// Split view: two tabs on one page whose URLs differ only by fragment and
// whose titles differ. Both map to the same conversation identity.
test("two tabs of the same page with different URLs or titles do not rewrite each other in a loop", async () => {
  const conversation = "web:https://example.com/page";
  const key = `annotations:${conversation}`;
  const data = {
    "identity-schema-version": 1,
    [key]: [
      {
        id: "saved",
        conversation,
        provider: "web",
        scope: "page",
        url: "https://example.com/page",
        title: "Original",
        note: "",
        color: "yellow",
        messageId: null,
        createdAt: 1,
        anchor: { exact: "Hello world", prefix: "", suffix: "", start: 0, end: 11 },
      },
    ],
  };
  const changed = event();
  let sets = 0,
    loads = 0;
  const storage = {
    async get(keys) {
      return structuredClone(
        keys === null
          ? data
          : Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map((k) => [k, data[k]]),
            ),
      );
    },
    async set(changes) {
      sets++;
      const notice = Object.fromEntries(
        Object.entries(changes).map(([k, v]) => [
          k,
          { oldValue: structuredClone(data[k]), newValue: structuredClone(v) },
        ]),
      );
      Object.assign(data, structuredClone(changes));
      // Every open page hears every storage change, as in the browser.
      setTimeout(() => changed.emit(notice, "local"), 0);
    },
    async remove(keys) {
      for (const k of [keys].flat()) delete data[k];
    },
    async getKeys() {
      return Object.keys(data);
    },
  };
  const background = new JSDOM("", {
    url: "https://extension.example/background.html",
    runScripts: "outside-only",
  }).window;
  let handle;
  background.browser = {
    storage: { local: storage, onChanged: changed },
    runtime: {
      getURL: (file) => `https://extension.example/${file}`,
      onMessage: { addListener: (fn) => (handle ||= fn) },
      onInstalled: event(),
      onStartup: event(),
      sendMessage: async () => ({ ok: true }),
    },
    tabs: { onActivated: event(), onUpdated: event(), onRemoved: event() },
    windows: { onFocusChanged: event() },
    commands: { onCommand: event() },
    contextMenus: { onClicked: event(), create() {} },
    webNavigation: { onHistoryStateUpdated: event() },
  };
  background.eval(backgroundCode);
  const observers = [];
  const tabs = ["https://example.com/page#one", "https://example.com/page#two"].map(
    (url, index) => {
      const w = new JSDOM(
        `<title>Tab ${index}</title><body><p>Hello world</p></body>`,
        { url, runScripts: "outside-only", pretendToBeVisual: true },
      ).window;
      const Observer = w.MutationObserver;
      w.MutationObserver = class extends Observer {
        constructor(callback) {
          super(callback);
          observers.push(this);
        }
      };
      w.CSS = { highlights: new Map() };
      w.Highlight = class extends Set {
        constructor(...ranges) {
          super(ranges);
        }
      };
      w.Range.prototype.getBoundingClientRect = () => ({ left: 0, bottom: 0 });
      w.Range.prototype.getClientRects = () => [];
      w.browser = {
        storage: { local: storage, onChanged: changed },
        runtime: {
          onMessage: { addListener() {} },
          async sendMessage(message) {
            if (message.type === "load") loads++;
            return handle(message, { tab: { id: index + 1, url } });
          },
        },
      };
      return w;
    },
  );
  try {
    for (const w of tabs) w.eval(contentCode);
    await settle(400);
    // Each tab may record its own URL/title once; nothing may keep ping-ponging.
    assert.ok(sets <= 4, `expected a bounded number of writes, saw ${sets}`);
    assert.ok(loads <= 4, `expected a bounded number of loads, saw ${loads}`);
    const before = sets;
    console.log(`writes ${sets}, loads ${loads}`);
    await settle(300);
    assert.equal(sets, before, "writes stopped");
    for (const w of tabs) assert.equal(w.CSS.highlights.get("ph-yellow").size, 1);
    // A real change (a new colour) still reaches both tabs.
    await handle(
      { type: "update", conversation, id: "saved", color: "blue" },
      { tab: { id: 1, url: tabs[0].location.href } },
    );
    await settle(200);
    for (const w of tabs) assert.equal(w.CSS.highlights.get("ph-blue")?.size, 1);
  } finally {
    for (const observer of observers) observer.disconnect();
    await settle();
    for (const w of [...tabs, background]) w.close();
  }
});
