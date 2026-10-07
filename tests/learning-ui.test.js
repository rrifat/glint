import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto, randomUUID } from "node:crypto";
import { learningChanges } from "../src/learning-service.js";
import { reviewChanges } from "../src/review-service.js";
const code = (
  await build({
    stdin: {
      contents:
        'import { makeLearningEditor } from "./src/learning-ui.js"; import { makeReview } from "./src/review-ui.js"; Object.assign(globalThis,{makeLearningEditor,makeReview});',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((r) => setTimeout(r, 35));
const quote =
  "What remains to be done?= আর কী কী করা বাকি?get a feature working=feature-টাকে কার্যকরভাবে চালু করাa lightweight model= কম resource ব্যবহার করা ছোট model";
function fixture() {
  const row = {
    id: "bank",
    conversation: "web:https://example.com/",
    title: "Bank",
    note: "Original note",
    url: "https://example.com/",
    anchor: { exact: quote },
    createdAt: 1,
    review: {
      enabled: true,
      enabledAt: 1,
      updatedAt: 1,
      question: "Legacy",
      answer: "Legacy answer",
    },
  };
  const key = `annotations:${row.conversation}`,
    data = {
      [key]: [structuredClone(row)],
      "highlight-library-v1": [{ conversation: row.conversation }],
      "glint-review-events-v1": [],
    };
  const store = {
    get: async (keys) =>
      structuredClone(
        Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).map((k) => [k, data[k]]),
        ),
      ),
    set: async (changes) => Object.assign(data, structuredClone(changes)),
    remove: async (key) => {
      delete data[key];
    },
  };
  let fail = false;
  const errors = [],
    messages = [];
  const runtime = {
    sendMessage: async (m) => {
      messages.push(m);
      if (m.type === "background-features")
        return {
          ok: true,
          capabilities: {
            learningSheet: 1,
            review: 1,
            localRecall: 1,
            expressionRecall: 1,
          },
        };
      try {
        if (fail) throw new Error("storage unavailable");
        Object.assign(
          data,
          await (m.type === "learning-sheet"
            ? learningChanges(store, m)
            : reviewChanges(store, m)),
        );
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
  };
  function open() {
    const dom = new JSDOM("<body></body>", {
        runScripts: "outside-only",
        url: "https://extension.example/",
      }),
      w = dom.window;
    w.TextEncoder = TextEncoder;
    Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
    Object.defineProperty(w.crypto, "randomUUID", { value: randomUUID });
    w.browser = { storage: { local: store }, runtime };
    w.eval(code);
    const editor = w.makeLearningEditor(data[key][0], () => {});
    w.document.body.append(editor.node);
    const button = (text) =>
      [...editor.node.querySelectorAll("button")].find(
        (b) => b.textContent === text,
      );
    const input = (label) =>
      editor.node.querySelector(`[aria-label="${label}"]`);
    const edit = (label, value) => {
      input(label).value = value;
      input(label).dispatchEvent(new w.Event("input", { bubbles: true }));
    };
    return { w, editor, button, input, edit };
  }
  return {
    data,
    key,
    row,
    messages,
    errors,
    open,
    runtime,
    fail(value) {
      fail = value;
    },
  };
}
test("combined editor builds/saves all entries, regeneration preserves edits, independent review cards coexist with legacy", async () => {
  const f = fixture(),
    ui = f.open(),
    { w, editor, button, edit } = ui;
  try {
    await settle();
    button("Build study sheet").click();
    await settle();
    assert.equal(editor.node.querySelectorAll(".learning-entry").length, 3);
    assert.equal(
      f.messages.some((m) => m.type === "learning-sheet"),
      false,
    );
    edit("Usage notes 2", "My usage note");
    button("Enable selected cards for review").click();
    button("Save study sheet").click();
    await settle();
    assert.equal(f.data[f.key][0].learningSheet.entries.length, 3);
    const ids = f.data[f.key][0].learningSheet.entries.map((e) => e.card.id);
    assert.equal(f.data[f.key][0].note, "Original note");
    assert.equal(f.data[f.key][0].review.question, "Legacy");
    button("Rebuild study sheet").click();
    await settle();
    button("Apply approved changes").click();
    button("Save study sheet").click();
    await settle();
    assert.equal(
      f.data[f.key][0].learningSheet.entries[1].notes,
      "My usage note",
    );
    assert.deepEqual(
      f.data[f.key][0].learningSheet.entries.map((e) => e.card.id),
      ids,
    );
    const review = w.makeReview({
      showError: (e) => f.errors.push(e.message),
      jump() {},
    });
    w.document.body.append(review.node);
    review.show(true);
    await settle();
    const rb = (text) =>
      [...review.node.querySelectorAll("button")].find(
        (b) => b.textContent === text,
      );
    rb("Practise enabled highlights").click();
    await settle();
    assert.equal(
      review.node.querySelector(".recall-question").textContent,
      "Legacy",
    );
    rb("Next without changing schedule").click();
    await settle();
    assert.match(
      review.node.querySelector(".recall-question").textContent,
      /আর কী কী/,
    );
    rb("Reveal passage and answer").click();
    await settle();
    assert.match(review.node.textContent, /View combined study sheet/);
    rb("Remembered (update schedule)").click();
    await settle();
    const events = f.data["glint-review-events-v1"];
    assert.equal(events.length, 1);
    assert.equal(events[0].cardId, ids[0]);
    assert.deepEqual(f.errors, []);
  } finally {
    editor.dispose();
    w.close();
  }
});
test("unsaved combined draft survives reopening, storage failure and stale saves retain local edits", async () => {
  const f = fixture();
  let ui = f.open();
  try {
    await settle();
    ui.button("Build study sheet").click();
    await settle();
    ui.edit("Usage notes 3", "Keep this draft");
    await settle();
    ui.editor.dispose();
    ui.w.close();
    ui = f.open();
    await settle();
    assert.equal(ui.input("Usage notes 3").value, "Keep this draft");
    f.fail(true);
    ui.button("Save study sheet").click();
    await settle();
    assert.match(ui.editor.node.textContent, /storage unavailable/);
    assert.equal(ui.input("Usage notes 3").value, "Keep this draft");
    f.fail(false);
    f.data[f.key][0].note = "Edited elsewhere";
    ui.button("Save study sheet").click();
    await settle();
    assert.match(ui.editor.node.textContent, /source or study sheet changed/);
    assert.equal(f.data[f.key][0].learningSheet, undefined);
    ui.editor.update(f.data[f.key][0]);
    ui.button("Rebuild study sheet").click();
    await settle();
    ui.button("Apply approved changes").click();
    ui.button("Save study sheet").click();
    await settle();
    assert.equal(
      f.data[f.key][0].learningSheet.entries[2].notes,
      "Keep this draft",
    );
    ui.edit("Usage notes 1", "Not saved");
    ui.button("Discard study sheet changes").click();
    await settle();
    assert.equal(ui.input("Usage notes 1").value, "");
  } finally {
    ui.editor.dispose();
    ui.w.close();
  }
});

test("batch AI suggestions keep finished proposals on cancellation, require field approval and retain actual provenance", async () => {
  const f = fixture(),
    ports = [];
  f.data["glint-local-recall-enabled-v1"] = true;
  f.runtime.connectNative = () => {
    const listeners = new Set(),
      disconnects = new Set();
    const port = {
      disconnected: false,
      onMessage: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
      onDisconnect: {
        addListener: (fn) => disconnects.add(fn),
        removeListener: (fn) => disconnects.delete(fn),
      },
      disconnect() {
        port.disconnected = true;
      },
      postMessage(message) {
        port.message = message;
        if (message.type === "models")
          queueMicrotask(() =>
            port.reply({
              modelManager: 1,
              selectedModel: "qwen3-0.6b-q8",
              models: [{ id: "qwen3-0.6b-q8", ready: true }],
            }),
          );
        else ports.push(port);
      },
      reply(extra) {
        for (const fn of [...listeners])
          fn({
            id: port.message.id,
            ok: true,
            protocol: 1,
            taskVersion: port.message.taskVersion || 1,
            ...extra,
          });
      },
    };
    return port;
  };
  const ui = f.open();
  try {
    ui.editor.node.open = true;
    await settle();
    ui.button("Build study sheet").click();
    await settle();
    ui.editor.node.querySelector(".learning-ai").open = true;
    await settle();
    ui.button("Suggest meanings and examples for all entries").click();
    await settle();
    assert.equal(ports.length, 1);
    assert.equal(ports[0].message.quote, "What remains to be done?");
    ports[0].reply({
      modelId: "qwen3-0.6b-q8",
      reviewModel: "Qwen3-0.6B Q8_0 / expression-v1",
      draft: {
        expression: "What remains to be done?",
        meaning: "What tasks are still unfinished",
        question: "Ignored independent model question",
        example: "What remains to be done before we leave?",
      },
    });
    await settle();
    assert.equal(ports.length, 2);
    ui.editor.node.open = false;
    await settle();
    assert.equal(ports[1].disconnected, true);
    assert.equal(ui.editor.node.querySelector(".learning-ai").open, false);
    assert.equal(
      ui.editor.node.querySelectorAll(".learning-proposal").length,
      1,
    );
    assert.equal(ui.input("English meaning 1").value, "");
    const approval = ui.editor.node.querySelector(
      '[aria-label="Approve englishMeaning for What remains to be done?"]',
    );
    approval.checked = true;
    approval.dispatchEvent(new ui.w.Event("change"));
    ui.button("Apply approved changes").click();
    assert.equal(
      ui.input("English meaning 1").value,
      "What tasks are still unfinished",
    );
    assert.equal(ui.input("Usage example 1").value, "");
    ui.button("Save study sheet").click();
    await settle();
    const sheet = f.data[f.key][0].learningSheet;
    assert.equal(sheet.entries.length, 3);
    assert.equal(
      sheet.entries[0].provenance.englishMeaning.model,
      "Qwen3-0.6B Q8_0 / expression-v1",
    );
    assert.equal(sheet.entries[0].provenance.banglaMeaning.kind, "source");
    assert.equal(sheet.entries[0].card.answer, "What remains to be done?");
    assert.equal(f.data[f.key][0].review.question, "Legacy");
  } finally {
    ui.editor.dispose();
    ui.w.close();
  }
});
