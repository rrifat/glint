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
        'import { makeCollectionPicker } from "./src/collection-picker.js"; import { makeReview } from "./src/review-ui.js"; import { makeTopics } from "./src/topic-browser.js"; import { writeDraft, readDraft } from "./src/editor-drafts.js"; Object.assign(globalThis,{makeCollectionPicker,makeReview,makeTopics,writeDraft,readDraft});',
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
  let updated = false;
  const calls = [];
  const runtime = {
    sendMessage: async (msg) => {
      calls.push(msg);
      if (msg.type === "background-features")
        return updated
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
    calls,
    open,
    update() {
      updated = true;
    },
  };
}

test("older background rejects combined saves clearly; draft topics survive reload and saved counts update together", async () => {
  const f = fixture();
  let dom = f.open();
  try {
    let w = dom.window,
      picker = w.makeCollectionPicker(row, () => {});
    w.document.body.append(picker.node);
    await settle();
    const checkbox = picker.node.querySelector("input[type=checkbox]");
    checkbox.checked = true;
    checkbox.dispatchEvent(new w.Event("change"));
    picker.node.querySelector('[aria-label="New topic name"]').value = "New";
    [...picker.node.querySelectorAll("button")]
      .find((button) => button.textContent === "Create topic")
      .click();
    await settle();
    assert.match(picker.node.textContent, /Unsaved topic changes/);
    await w.writeDraft(row, "note", "Draft note");
    await assert.rejects(picker.save("Draft note"), /Reload the extension/);
    assert.equal(
      f.calls.some((msg) => msg.action === "save-highlight"),
      false,
    );
    assert.equal(f.data[MEMBERSHIPS_KEY].length, 0);
    const topicOptions = () =>
      [...w.document.querySelector('[aria-label="Topic"]').options].map(
        (option) => option.textContent,
      );
    let topics = w.makeTopics({
      handlers: { drafts: new Map(), change() {}, jump() {} },
      onScope() {},
      showError: assert.fail,
    });
    w.document.body.append(topics.node);
    topics.show(true);
    await settle();
    assert.deepEqual(topicOptions(), [
      "All (1)",
      "Unsorted (1)",
      "Existing (0)",
      "New (0)",
    ]);
    dom.window.close();
    f.update();
    dom = f.open();
    w = dom.window;
    picker = w.makeCollectionPicker(row, () => {});
    w.document.body.append(picker.node);
    await settle();
    assert.equal(
      picker.node.querySelectorAll("input[type=checkbox]:checked").length,
      2,
    );
    assert.equal((await w.readDraft(row)).note, "Draft note");
    await picker.save("Draft note", {
      enabled: true,
      enabledAt: 1,
      updatedAt: 1,
      question: "What matters?",
      answer: "",
    });
    assert.equal(
      f.data[MEMBERSHIPS_KEY].filter((member) => member.active).length,
      2,
    );
    assert.equal(f.data[`annotations:${conversation}`][0].review.enabled, true);
    assert.equal((await w.readDraft(row)).collections, undefined);
    topics = w.makeTopics({
      handlers: { drafts: new Map(), change() {}, jump() {} },
      onScope() {},
      showError: assert.fail,
    });
    w.document.body.append(topics.node);
    topics.show(true);
    await settle();
    assert.deepEqual(topicOptions(), [
      "All (1)",
      "Unsorted (0)",
      "Existing (1)",
      "New (1)",
    ]);
  } finally {
    dom.window.close();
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

test("topic deletion is visible for a named topic, supports cancellation and preserves highlights", async () => {
  const f = fixture();
  f.update();
  const dom = f.open(),
    w = dom.window;
  try {
    const topics = w.makeTopics({
      handlers: { drafts: new Map(), change() {}, jump() {} },
      onScope() {},
      showError: assert.fail,
    });
    w.document.body.append(topics.node);
    topics.show(true);
    await settle();
    assert.equal(
      topics.node.querySelector(".topic-actions").closest("[hidden]"),
      null,
    );
    assert.equal(topics.node.querySelector(".delete-topic").disabled, true);
    assert.match(
      topics.node.querySelector(".topic-actions").textContent,
      /Select a named topic/,
    );
    const chooser = topics.node.querySelector('[aria-label="Topic"]');
    chooser.value = "existing";
    chooser.dispatchEvent(new w.Event("change"));
    await settle();
    const remove = topics.node.querySelector(".delete-topic");
    assert.equal(remove.closest("[hidden]"), null);
    assert.equal(topics.node.querySelector(".topic-management").open, false);
    remove.click();
    await settle();
    assert.equal(f.calls.filter((msg) => msg.action === "delete").length, 0);
    [...topics.node.querySelectorAll("button")]
      .find((button) => button.textContent === "Cancel deletion")
      .click();
    assert.equal(remove.textContent, "Delete topic");
    remove.click();
    remove.click();
    await settle();
    assert.equal(f.data[COLLECTIONS_KEY][0].deleted, true);
    assert.equal(f.data[`annotations:${conversation}`].length, 1);
    assert.equal(chooser.value, "all");
    assert.ok(
      ![...chooser.options].some((option) => option.value === "existing"),
    );
  } finally {
    w.close();
  }
});
