import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { randomUUID } from "node:crypto";
import { organisationChanges } from "../src/organisation-service.js";
import { reviewChanges } from "../src/review-service.js";
import { COLLECTIONS_KEY, MEMBERSHIPS_KEY } from "../src/organisation-data.js";

const code = (
  await build({
    stdin: {
      contents:
        'import { makeReview } from "./src/review-ui.js"; import { requireBackgroundFeature } from "./src/background-features.js"; Object.assign(globalThis,{makeReview,requireBackgroundFeature});',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
const conversation = "web:https://example.com/";
const row = {
  id: "highlight",
  conversation,
  url: "https://example.com/",
  title: "Example",
  provider: "web",
  scope: "page",
  messageId: null,
  color: "yellow",
  note: "",
  createdAt: 1,
  anchor: { exact: "Saved passage", prefix: "", suffix: "", start: 0, end: 13 },
};
function fixture() {
  const data = {
    [`annotations:${conversation}`]: [structuredClone(row)],
    [COLLECTIONS_KEY]: [
      {
        id: "existing",
        name: "Existing",
        description: "",
        deleted: false,
        updatedAt: 1,
      },
    ],
    [MEMBERSHIPS_KEY]: [],
    "highlight-library-v1": [{ conversation, updatedAt: 1 }],
  };
  const store = {
    get: async (keys) =>
      structuredClone(
        Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).map((key) => [key, data[key]]),
        ),
      ),
    set: async (changes) => Object.assign(data, structuredClone(changes)),
    remove: async (key) => {
      delete data[key];
    },
  };
  let updated = false,
    legacy = false;
  const calls = [];
  const runtime = {
    sendMessage: async (msg) => {
      calls.push(msg);
      if (msg.type === "background-features")
        return updated
          ? { ok: true, capabilities: { saveHighlight: 2, review: 1 } }
          : legacy
            ? { ok: true, capabilities: { saveHighlight: 1, review: 1 } }
            : undefined;
      if (msg.type === "organisation") {
        if (!updated && msg.action === "read")
          return {
            ok: true,
            collections: structuredClone(data[COLLECTIONS_KEY]),
            memberships: structuredClone(data[MEMBERSHIPS_KEY]),
          };
        if (!updated && msg.action === "save-highlight")
          return { ok: false, error: "Unknown collection operation." };
        const { changes, ...result } = await organisationChanges(store, msg);
        await store.set(changes);
        return { ok: true, ...result };
      }
      if (msg.type === "review") {
        if (!updated) return undefined;
        await store.set(await reviewChanges(store, msg));
        return { ok: true };
      }
      throw new Error(`Unexpected request ${msg.type}`);
    },
  };
  function open() {
    const dom = new JSDOM("<body></body>", {
      runScripts: "outside-only",
      url: "https://extension.example/",
    });
    Object.defineProperty(dom.window.crypto, "randomUUID", {
      value: randomUUID,
    });
    dom.window.browser = { storage: { local: store }, runtime };
    dom.window.eval(code);
    return dom;
  }
  return {
    data,
    store,
    calls,
    open,
    legacy() {
      legacy = true;
    },
    update() {
      updated = true;
    },
  };
}

test("an older background is detected before saving; saving a note leaves earlier topic memberships untouched", async () => {
  const f = fixture();
  f.data[MEMBERSHIPS_KEY] = [
    {
      id: "membership",
      conversation,
      highlightId: row.id,
      collectionId: "existing",
      active: true,
      updatedAt: 1,
    },
  ];
  const dom = f.open(),
    w = dom.window;
  try {
    await assert.rejects(
      w.requireBackgroundFeature("saveHighlight"),
      /Reload the extension/,
    );
    f.legacy();
    await assert.rejects(
      w.requireBackgroundFeature("saveHighlight"),
      /Reload the extension/,
      "a background that still expects topic IDs is refused",
    );
    f.update();
    await w.requireBackgroundFeature("saveHighlight");
    const before = structuredClone(f.data[MEMBERSHIPS_KEY]);
    const { changes } = await organisationChanges(f.store, {
      action: "save-highlight",
      conversation,
      highlightId: row.id,
      note: "New note",
      review: {
        enabled: true,
        enabledAt: 1,
        updatedAt: 1,
        question: "What matters?",
        answer: "",
      },
    });
    assert.equal(Object.hasOwn(changes, MEMBERSHIPS_KEY), false);
    await f.store.set(changes);
    assert.equal(f.data[`annotations:${conversation}`][0].note, "New note");
    assert.equal(f.data[`annotations:${conversation}`][0].review.enabled, true);
    assert.deepEqual(f.data[MEMBERSHIPS_KEY], before);
  } finally {
    w.close();
  }
});

test("Review later detects an older background before writing and can retry after reload", async () => {
  const f = fixture(),
    dom = f.open(),
    w = dom.window,
    errors = [];
  try {
    const review = w.makeReview({
      showError: (error) => errors.push(error.message),
      jump() {},
    });
    w.document.body.append(review.node);
    review.show(true);
    await settle();
    const enable = [...review.node.querySelectorAll("button")].find(
      (button) => button.textContent === "Review later",
    );
    enable.click();
    await settle();
    assert.match(errors[0], /Reload the extension/);
    assert.equal(
      f.calls.some((msg) => msg.type === "review"),
      false,
    );
    assert.equal(f.data[`annotations:${conversation}`][0].review, undefined);
    assert.equal(enable.disabled, false);
    f.update();
    enable.click();
    await settle();
    assert.equal(f.data[`annotations:${conversation}`][0].review.enabled, true);
  } finally {
    w.close();
  }
});
