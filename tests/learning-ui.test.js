import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto, randomUUID } from "node:crypto";
import { learningChanges } from "../src/learning-service.js";
import { reviewChanges } from "../src/review-service.js";
import { buildLearningSheet } from "../src/learning-data.js";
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
const until = async (condition, describe = () => "") => {
  for (let attempts = 0; attempts < 100; attempts++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Assistant step did not finish: ${describe()}`);
};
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
            languageDiscovery: 1,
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
    w.structuredClone = structuredClone;
    Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
    Object.defineProperty(w.crypto, "randomUUID", { value: randomUUID });
    w.browser = { storage: { local: store }, runtime };
    const copied = [];
    Object.defineProperty(w.navigator, "clipboard", { value: {
      writeText: async (text) => { copied.push(text); },
    } });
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
    return { w, editor, button, input, edit, copied };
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

test("study tools preserve saved material without offering failed local AI actions or making a native connection", async () => {
  const f = fixture();
  f.data[f.key][0].learningSheet = await buildLearningSheet(f.data[f.key][0]);
  const original = structuredClone(f.data[f.key][0]);
  f.data["glint-local-recall-enabled-v1"] = true;
  f.runtime.connectNative = () => assert.fail("Opening reliable study tools must not start a native experiment");
  const ui = f.open();
  try {
    await settle();
    assert.equal(ui.editor.node.querySelector(".learning-ai"), null);
    assert.equal(ui.editor.node.querySelector(".language-discovery"), null);
    assert.equal(ui.button("Suggest meanings and examples for all entries"), undefined);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 3);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry[open]").length, 1);
    const second = ui.editor.node.querySelectorAll(".learning-entry")[1];
    second.open = true;
    await settle();
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry[open]").length, 1);
    assert.equal(second.querySelector(".learning-card-settings").open, false);
    assert.deepEqual(f.data[f.key][0], original);
    assert.equal(ui.editor.node.querySelector(".learning-exchange").open, false);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

const externalReply = (request, entries) => JSON.stringify({ version: 1,
  requestId: request.requestId, sourceRevision: request.sourceRevision,
  sheetRevision: request.sheetRevision, entries });
const externalEntry = (expression, extra = {}) => ({ entryId: "", expression,
  occurrence: 0, englishMeaning: "", banglaMeaning: "", example: "", notes: "", ...extra });
const requestJSON = (ui) => JSON.parse(ui.input("Learning request to copy").value.split("SOURCE JSON:\n")[1]);
const exchangeStep = (ui) => ui.editor.node.querySelector(".exchange-step:not([hidden])").dataset.step;
function approveExternal(ui, fields) {
  for (const [expression, keys] of fields) for (const key of keys) {
    const input = ui.input(`Approve ${key} for ${expression}`);
    input.checked = true; input.dispatchEvent(new ui.w.Event("change"));
  }
}
test("guided assistant flow copies one request, displays readable approvals in place and leads to an independent save", async () => {
  const f = fixture();
  f.data[f.key][0].anchor.exact = "I'm flat out, but I'll give it a go.";
  const original = structuredClone(f.data[f.key][0]), ui = f.open();
  try {
    await settle();
    const assistant = ui.editor.node.querySelector(".learning-exchange");
    assistant.open = true;
    await settle();
    assert.equal(exchangeStep(ui), "1");
    assert.equal(assistant.querySelector(".exchange-options").open, false);
    assert.equal(ui.button("Review suggestions").disabled, true);
    ui.button("Copy request").click(); await until(() => !ui.button("Copy request").disabled);
    assert.equal(ui.copied.length, 1);
    assert.equal(ui.copied[0], ui.input("Learning request to copy").value);
    assert.match(ui.copied[0], /ONE complete JSON object for ALL entries together/);
    assert.equal(exchangeStep(ui), "2");
    assert.equal(ui.w.document.activeElement.textContent, "2. Paste the reply");
    const request = requestJSON(ui);
    ui.edit("Assistant reply", externalReply(request, [externalEntry("flat out", {
      englishMeaning: "extremely busy", example: "I've been flat out all morning.",
    })]));
    ui.button("Review suggestions").click(); await settle();
    assert.equal(exchangeStep(ui), "3");
    assert.equal(ui.w.document.activeElement.textContent, "3. Review suggestions");
    assert.equal(assistant.querySelectorAll(".exchange-suggestions .learning-proposal").length, 1);
    assert.equal(ui.input("Assistant reply").closest(".exchange-step").hidden, true);
    assert.match(assistant.querySelector(".learning-proposal").textContent, /English meaningextremely busy/);
    assert.doesNotMatch(assistant.querySelector(".learning-proposal").textContent, /Not filled|→/);
    assert.equal(ui.button("Add approved suggestions to sheet").disabled, true);
    assert.deepEqual(f.data[f.key][0], original);
    approveExternal(ui, [["flat out", ["expression", "englishMeaning"]]]);
    ui.button("Add approved suggestions to sheet").click(); await settle();
    assert.equal(assistant.open, false);
    assert.equal(ui.w.document.activeElement, ui.button("Save study sheet"));
    assert.equal(ui.input("English meaning 1").value, "extremely busy");
    assert.equal(ui.input("Usage example 1").value, "");
    assert.deepEqual(f.data[f.key][0], original);
    ui.button("Save study sheet").click(); await settle();
    assert.equal(f.data[f.key][0].learningSheet.entries[0].expression, "flat out");
    assert.equal(f.data[f.key][0].learningSheet.entries[0].card.enabled, false);
    assert.deepEqual(f.data[f.key][0].review, original.review);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("clipboard failure offers selected text and an explicit manual-copy continuation without losing the request", async () => {
  const f = fixture(), ui = f.open();
  try {
    await settle();
    ui.w.navigator.clipboard.writeText = async () => { throw new Error("Clipboard denied"); };
    ui.editor.node.querySelector(".learning-exchange").open = true;
    ui.button("Copy request").click(); await until(() => !ui.button("Copy request").disabled);
    assert.equal(exchangeStep(ui), "1");
    assert.equal(ui.input("Learning request to copy").parentElement.open, true);
    assert.equal(ui.input("Learning request to copy").selectionEnd, ui.input("Learning request to copy").value.length);
    assert.equal(ui.button("I've copied the request").hidden, false);
    assert.match(ui.editor.node.textContent, /Copy wasn't available/);
    const request = requestJSON(ui);
    ui.button("I've copied the request").click();
    await until(() => exchangeStep(ui) === "2", () => ui.editor.node.querySelector(".exchange-status").textContent);
    assert.equal(exchangeStep(ui), "2");
    ui.button("Back to request").click();
    ui.button("Copy request").click(); await until(() => !ui.button("Copy request").disabled);
    assert.equal(requestJSON(ui).requestId, request.requestId);
    assert.equal(f.data[f.key][0].learningSheet, undefined);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("incomplete replies explain how to recover; editing a reviewed reply cannot apply obsolete suggestions", async () => {
  const f = fixture();
  f.data[f.key][0].anchor.exact = "I'm flat out, but I'll give it a go.";
  const original = structuredClone(f.data[f.key][0]), ui = f.open();
  try {
    await settle();
    ui.editor.node.querySelector(".learning-exchange").open = true;
    ui.button("Copy request").click(); await settle();
    const request = requestJSON(ui), response = externalReply(request, [externalEntry("flat out", { englishMeaning: "extremely busy" })]);
    ui.edit("Assistant reply", response + '\n{"unfinished":');
    ui.button("Review suggestions").click(); await settle();
    assert.equal(exchangeStep(ui), "2");
    assert.match(ui.editor.node.textContent, /reply looks cut off/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
    ui.edit("Assistant reply", response);
    ui.button("Review suggestions").click(); await settle();
    approveExternal(ui, [["flat out", ["expression", "englishMeaning"]]]);
    ui.edit("Assistant reply", externalReply(request, []));
    ui.button("Add approved suggestions to sheet").click(); await settle();
    assert.equal(exchangeStep(ui), "3");
    assert.match(ui.w.document.activeElement.textContent, /assistant reply changed/);
    assert.deepEqual(f.data[f.key][0], original);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 0);
    ui.button("Back to reply").click();
    assert.equal(exchangeStep(ui), "2");
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
    assert.equal(ui.input("Assistant reply").value, externalReply(request, []));
    ui.button("Discard assistant draft").click(); await settle();
    assert.equal(exchangeStep(ui), "1");
    assert.equal(ui.button("Discard assistant draft").hidden, true);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("discarding while clipboard work is pending cannot reopen the paste step or restore a discarded receipt", async () => {
  const f = fixture(), ui = f.open();
  let finishCopy;
  try {
    await settle();
    ui.w.navigator.clipboard.writeText = () => new Promise((resolve) => { finishCopy = resolve; });
    ui.editor.node.querySelector(".learning-exchange").open = true;
    ui.button("Copy request").click(); await settle();
    assert.equal(typeof finishCopy, "function");
    ui.button("Discard assistant draft").click(); await settle();
    finishCopy(); await settle();
    assert.equal(exchangeStep(ui), "1");
    assert.equal(ui.input("Learning request to copy").value, "");
    assert.equal(ui.input("Assistant reply").value, "");
    assert.match(ui.editor.node.textContent, /Assistant draft discarded/);
    assert.equal(f.data[f.key][0].learningSheet, undefined);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("an unchanged assistant reply stays in the paste step and explains that there is nothing to add", async () => {
  const f = fixture();
  f.data[f.key][0].learningSheet = await buildLearningSheet(f.data[f.key][0]);
  const original = structuredClone(f.data[f.key][0]), ui = f.open();
  try {
    await settle();
    ui.editor.node.querySelector(".learning-exchange").open = true;
    ui.button("Copy request").click(); await settle();
    const request = requestJSON(ui);
    ui.edit("Assistant reply", externalReply(request, request.existingEntries.map((entry) => externalEntry(entry.expression, {
      entryId: entry.entryId, englishMeaning: entry.englishMeaning, banglaMeaning: entry.banglaMeaning, example: entry.example,
    }))));
    ui.button("Review suggestions").click(); await settle();
    assert.equal(exchangeStep(ui), "2");
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
    assert.equal(ui.button("Add approved suggestions to sheet"), undefined);
    assert.match(ui.editor.node.textContent, /There are no changes to add/);
    assert.deepEqual(f.data[f.key][0], original);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("pasting Glint's request or ordinary text explains which assistant reply is needed and preserves the paste", async () => {
  const f = fixture(), original = structuredClone(f.data[f.key][0]), ui = f.open();
  try {
    await settle();
    ui.editor.node.querySelector(".learning-exchange").open = true;
    ui.button("Copy request").click(); await until(() => !ui.button("Copy request").disabled);
    const request = ui.input("Learning request to copy").value;
    for (const [pasted, message] of [[request, /Glint's request, not the assistant's reply/], [quote, /No Glint study-sheet result/]]) {
      ui.edit("Assistant reply", pasted);
      ui.button("Review suggestions").click(); await until(() => !ui.button("Review suggestions").disabled);
      assert.equal(exchangeStep(ui), "2");
      assert.match(ui.editor.node.querySelector(".exchange-status").textContent, message);
      assert.equal(ui.input("Assistant reply").value, pasted);
      assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
      assert.deepEqual(f.data[f.key][0], original);
    }
    assert.equal(f.messages.some((message) => message.type === "learning-sheet"), false);
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("returning to the request while reply validation is pending suppresses obsolete results and errors", async () => {
  const f = fixture(), ui = f.open();
  let finishRead;
  try {
    await settle();
    ui.editor.node.querySelector(".learning-exchange").open = true;
    ui.button("Copy request").click(); await settle();
    const request = requestJSON(ui);
    ui.edit("Assistant reply", externalReply(request, []));
    const originalGet = ui.w.browser.storage.local.get;
    ui.w.browser.storage.local.get = async (keys) => {
      if ((Array.isArray(keys) ? keys : [keys]).includes(f.key))
        await new Promise((resolve) => { finishRead = resolve; });
      return originalGet(keys);
    };
    ui.button("Review suggestions").click(); await settle();
    assert.equal(typeof finishRead, "function");
    ui.button("Back to request").click();
    finishRead(); await settle();
    assert.equal(exchangeStep(ui), "1");
    assert.equal(ui.button("Copy request").disabled, false);
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
    assert.doesNotMatch(ui.editor.node.querySelector(".exchange-status").textContent, /changed|no suggestions/);
    assert.equal(ui.input("Assistant reply").value, externalReply(request, []));
  } finally { ui.editor.dispose(); ui.w.close(); }
});
test("external assistant request/response survives closing the popup, enriches several entries with field approval and keeps manual work/cards", async () => {
  const f = fixture();
  f.data[f.key][0].learningSheet = await buildLearningSheet(f.data[f.key][0]);
  const original = structuredClone(f.data[f.key][0]);
  let ui = f.open();
  try {
    await settle();
    ui.edit("Usage notes 2", "Keep my unsaved note");
    await settle();
    ui.editor.node.querySelector(".learning-exchange").open = true;
    await settle();
    ui.button("Copy request").click(); await settle();
    const request = requestJSON(ui);
    assert.equal(request.existingEntries.length, 3);
    const entries = request.existingEntries.map((entry, index) => externalEntry(entry.expression, {
      entryId: entry.entryId, englishMeaning: ["What tasks are still unfinished", "Make a feature function correctly", "A small model that uses few computing resources"][index],
      example: ["What remains to be done before we leave?", "I need to get a feature working before Friday.", "We used a lightweight model for the app."][index],
    }));
    const response = "Here are the updated expressions:\n" + entries.map((entry) =>
      "```json\n" + externalReply(request, [entry]) + "\n```").join("\n\n") + "\nHope this helps.";
    ui.edit("AI assistant or model used", "My chosen assistant");
    ui.edit("Assistant reply", response); await settle();
    ui.editor.dispose(); ui.w.close(); ui = f.open(); await settle();
    assert.equal(ui.input("Usage notes 2").value, "Keep my unsaved note");
    ui.editor.node.querySelector(".learning-exchange").open = true; await settle();
    assert.equal(ui.input("Assistant reply").value, response);
    assert.equal(requestJSON(ui).requestId, request.requestId);
    ui.button("Review suggestions").click(); await settle();
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 3);
    assert.equal(ui.input("English meaning 2").value, "");
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal input:checked").length, 0);
    approveExternal(ui, request.existingEntries.map((entry) => [entry.expression, ["englishMeaning", "example"]]));
    ui.button("Add approved suggestions to sheet").click(); await settle();
    assert.equal(ui.input("English meaning 2").value, "Make a feature function correctly");
    assert.equal(ui.input("Usage notes 2").value, "Keep my unsaved note");
    ui.button("Save study sheet").click(); await settle();
    const saved = f.data[f.key][0];
    assert.equal(saved.learningSheet.entries.length, 3);
    assert.deepEqual(Array.from(saved.learningSheet.entries, (entry) => entry.card.id), original.learningSheet.entries.map((entry) => entry.card.id));
    assert.equal(saved.learningSheet.entries[2].provenance.englishMeaning.model, "External AI (unverified): My chosen assistant");
    assert.equal(saved.learningSheet.entries[1].provenance.banglaMeaning.kind, "source");
    assert.deepEqual(saved.review, original.review); assert.equal(saved.note, original.note);
    assert.deepEqual(saved.anchor, original.anchor);
  } finally { ui.editor.dispose(); ui.w.close(); }
});
test("external assistant creates several new source-bound entries with review off; no model setup, permission or remote connection", async () => {
  const f = fixture(); f.data[f.key][0].anchor.exact = "I'm flat out, but I'll give it a go.";
  const ui = f.open();
  try {
    await settle(); ui.button("Copy request").click(); await settle();
    const request = requestJSON(ui);
    ui.edit("Assistant reply", externalReply(request, [
      externalEntry("flat out", { englishMeaning: "extremely busy", banglaMeaning: "খুব ব্যস্ত", example: "I've been flat out all morning." }),
      externalEntry("give it a go", { englishMeaning: "try something", example: "I'll give it a go tomorrow.", notes: "<img src=x onerror=alert(1)>" }),
    ]));
    ui.button("Review suggestions").click(); await settle();
    assert.equal(ui.editor.node.querySelector("img"), null);
    assert.match(ui.editor.node.textContent, /<img src=x/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 0);
    approveExternal(ui, [["flat out", ["englishMeaning"]]]);
    ui.button("Add approved suggestions to sheet").click(); await settle();
    assert.match(ui.editor.node.textContent, /Select the English expression/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 0);
    approveExternal(ui, [["flat out", ["expression", "englishMeaning", "banglaMeaning", "example"]], ["give it a go", ["expression", "englishMeaning"]]]);
    ui.button("Add approved suggestions to sheet").click(); await settle();
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 2);
    assert.equal(ui.input("Usage example 2").value, "");
    ui.button("Save study sheet").click(); await settle();
    const entries = f.data[f.key][0].learningSheet.entries;
    assert.equal(entries.every((entry) => !entry.card.enabled), true);
    assert.equal(entries[0].source.quote, "flat out");
    assert.equal(f.data[f.key][0].anchor.exact.slice(entries[0].source.start, entries[0].source.end), "flat out");
    assert.equal(f.data["glint-local-recall-enabled-v1"], undefined);
    assert.equal(f.messages.some((message) => message.type === "background-features" && message.capabilities?.localRecall), false);
  } finally { ui.editor.dispose(); ui.w.close(); }
});
test("stale assistant responses and changes after preview cannot overwrite a source or manual study edits", async () => {
  const f = fixture(); f.data[f.key][0].learningSheet = await buildLearningSheet(f.data[f.key][0]);
  const ui = f.open();
  try {
    await settle(); ui.button("Copy request").click(); await settle();
    const request = requestJSON(ui), entry = request.existingEntries[0];
    ui.edit("Assistant reply", externalReply(request, [externalEntry(entry.expression, { entryId: entry.entryId, englishMeaning: "Unfinished tasks" })]));
    ui.edit("Usage notes 1", "My newer note");
    ui.button("Review suggestions").click(); await settle();
    assert.match(ui.editor.node.textContent, /changed after this request/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
    ui.button("Copy request").click(); await settle();
    const freshRequest = requestJSON(ui);
    ui.edit("Assistant reply", externalReply(freshRequest, [externalEntry(entry.expression, { entryId: entry.entryId, englishMeaning: "Unfinished tasks" })]));
    ui.button("Review suggestions").click(); await settle();
    approveExternal(ui, [[entry.expression, ["englishMeaning"]]]);
    f.data[f.key][0].note = "Changed in another browser";
    ui.button("Add approved suggestions to sheet").click(); await settle();
    assert.equal(ui.input("English meaning 1").value, "");
    assert.equal(ui.input("Usage notes 1").value, "My newer note");
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 1);
    ui.button("Discard assistant draft").click(); await settle();
    assert.equal(ui.input("Assistant reply").value, "");
    assert.equal(ui.input("Usage notes 1").value, "My newer note");
    assert.equal(ui.button("Add approved suggestions to sheet"), undefined);
    assert.equal(ui.input("English meaning 1").value, "");
  } finally { ui.editor.dispose(); ui.w.close(); }
});

test("assistant preparation refuses a recovered older draft after a saved sheet refresh", async () => {
  const f = fixture(); f.data[f.key][0].learningSheet = await buildLearningSheet(f.data[f.key][0]);
  const ui = f.open();
  try {
    await settle(); ui.edit("Usage notes 1", "My unsaved work");
    f.data[f.key][0].learningSheet.entries[0].notes = "Saved elsewhere";
    ui.editor.update(f.data[f.key][0]);
    ui.button("Copy request").click(); await settle();
    assert.match(ui.editor.node.textContent, /saved sheet changed elsewhere/);
    assert.equal(ui.input("Learning request to copy").value, "");
    assert.equal(ui.input("Usage notes 1").value, "My unsaved work");
    assert.equal(f.data[f.key][0].learningSheet.entries[0].notes, "Saved elsewhere");
  } finally { ui.editor.dispose(); ui.w.close(); }
});
