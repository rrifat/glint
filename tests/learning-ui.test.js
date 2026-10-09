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
    assert.equal(ports[0].message.targetExpression, ports[0].message.quote);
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

const externalReply = (request, entries) => JSON.stringify({ version: 1,
  requestId: request.requestId, sourceRevision: request.sourceRevision,
  sheetRevision: request.sheetRevision, entries });
const externalEntry = (expression, extra = {}) => ({ entryId: "", expression,
  occurrence: 0, englishMeaning: "", banglaMeaning: "", example: "", notes: "", ...extra });
const requestJSON = (ui) => JSON.parse(ui.input("Learning request to copy").value.split("SOURCE JSON:\n")[1]);
function approveExternal(ui, fields) {
  for (const [expression, keys] of fields) for (const key of keys) {
    const input = ui.input(`Approve ${key} for ${expression}`);
    input.checked = true; input.dispatchEvent(new ui.w.Event("change"));
  }
}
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
    ui.button("Prepare learning request").click(); await settle();
    const request = requestJSON(ui);
    assert.equal(request.existingEntries.length, 3);
    const response = externalReply(request, request.existingEntries.map((entry, index) => externalEntry(entry.expression, {
      entryId: entry.entryId, englishMeaning: ["What tasks are still unfinished", "Make a feature function correctly", "A small model that uses few computing resources"][index],
      example: ["What remains to be done before we leave?", "I need to get a feature working before Friday.", "We used a lightweight model for the app."][index],
    })));
    ui.edit("AI assistant or model used", "My chosen assistant");
    ui.edit("AI assistant JSON response", response); await settle();
    ui.editor.dispose(); ui.w.close(); ui = f.open(); await settle();
    assert.equal(ui.input("Usage notes 2").value, "Keep my unsaved note");
    ui.editor.node.querySelector(".learning-exchange").open = true; await settle();
    assert.equal(ui.input("AI assistant JSON response").value, response);
    assert.equal(requestJSON(ui).requestId, request.requestId);
    ui.button("Preview assistant suggestions").click(); await settle();
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 3);
    assert.equal(ui.input("English meaning 2").value, "");
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal input:checked").length, 0);
    approveExternal(ui, request.existingEntries.map((entry) => [entry.expression, ["englishMeaning", "example"]]));
    ui.button("Apply approved changes").click(); await settle();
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
    await settle(); ui.button("Prepare learning request").click(); await settle();
    const request = requestJSON(ui);
    ui.edit("AI assistant JSON response", externalReply(request, [
      externalEntry("flat out", { englishMeaning: "extremely busy", banglaMeaning: "খুব ব্যস্ত", example: "I've been flat out all morning." }),
      externalEntry("give it a go", { englishMeaning: "try something", example: "I'll give it a go tomorrow.", notes: "<img src=x onerror=alert(1)>" }),
    ]));
    ui.button("Preview assistant suggestions").click(); await settle();
    assert.equal(ui.editor.node.querySelector("img"), null);
    assert.match(ui.editor.node.textContent, /<img src=x/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 0);
    approveExternal(ui, [["flat out", ["englishMeaning"]]]);
    ui.button("Apply approved changes").click(); await settle();
    assert.match(ui.editor.node.textContent, /Select the English expression/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-entry").length, 0);
    approveExternal(ui, [["flat out", ["expression", "englishMeaning", "banglaMeaning", "example"]], ["give it a go", ["expression", "englishMeaning"]]]);
    ui.button("Apply approved changes").click(); await settle();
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
    await settle(); ui.button("Prepare learning request").click(); await settle();
    const request = requestJSON(ui), entry = request.existingEntries[0];
    ui.edit("AI assistant JSON response", externalReply(request, [externalEntry(entry.expression, { entryId: entry.entryId, englishMeaning: "Unfinished tasks" })]));
    ui.edit("Usage notes 1", "My newer note");
    ui.button("Preview assistant suggestions").click(); await settle();
    assert.match(ui.editor.node.textContent, /changed after this request/);
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 0);
    ui.button("Prepare learning request").click(); await settle();
    const freshRequest = requestJSON(ui);
    ui.edit("AI assistant JSON response", externalReply(freshRequest, [externalEntry(entry.expression, { entryId: entry.entryId, englishMeaning: "Unfinished tasks" })]));
    ui.button("Preview assistant suggestions").click(); await settle();
    approveExternal(ui, [[entry.expression, ["englishMeaning"]]]);
    f.data[f.key][0].note = "Changed in another browser";
    ui.button("Apply approved changes").click(); await settle();
    assert.equal(ui.input("English meaning 1").value, "");
    assert.equal(ui.input("Usage notes 1").value, "My newer note");
    assert.equal(ui.editor.node.querySelectorAll(".learning-proposal").length, 1);
    ui.button("Clear assistant request and response").click(); await settle();
    assert.equal(ui.input("AI assistant JSON response").value, "");
    assert.equal(ui.input("Usage notes 1").value, "My newer note");
    ui.button("Apply approved changes").click(); await settle();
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
    ui.button("Prepare learning request").click(); await settle();
    assert.match(ui.editor.node.textContent, /saved sheet changed elsewhere/);
    assert.equal(ui.input("Learning request to copy").value, "");
    assert.equal(ui.input("Usage notes 1").value, "My unsaved work");
    assert.equal(f.data[f.key][0].learningSheet.entries[0].notes, "Saved elsewhere");
  } finally { ui.editor.dispose(); ui.w.close(); }
});

function discoveryPorts(f, { capable = true } = {}) {
  const pending = [];
  f.data['glint-local-recall-enabled-v1'] = true;
  f.runtime.connectNative = () => {
    const listeners = new Set(), disconnects = new Set();
    const port = { disconnected:false, onMessage:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}, onDisconnect:{addListener:fn=>disconnects.add(fn),removeListener:fn=>disconnects.delete(fn)}, disconnect(){port.disconnected=true;}, postMessage(message){
      port.message=message;
      if(message.type==='status') queueMicrotask(()=>port.reply({languageDiscovery:capable?1:undefined}));
      else if(message.type==='models') queueMicrotask(()=>port.reply({modelManager:1,models:[],selectedModel:'qwen3-0.6b-q8'}));
      else pending.push(port);
    }, reply(extra){for(const fn of [...listeners]) fn({id:port.message.id,ok:true,protocol:1,taskVersion:port.message.taskVersion||1,...extra});} };
    return port;
  };
  const finish = (port,chunks)=>port.reply({modelId:'qwen3-0.6b-q8',reviewModel:'Qwen3-0.6B Q8_0 / discovery-v1',discoveries:{chunks}});
  return {pending,finish};
}
test('discovery adds several selected source chunks to an existing edited sheet, retains IDs and leaves review off', async()=>{
  const f=fixture();
  f.data[f.key][0].anchor.exact="catch up = meet and talk.\nI'm flat out, but I'll give it a go.";
  f.data[f.key][0].learningSheet=await buildLearningSheet(f.data[f.key][0]);
  const original=structuredClone(f.data[f.key][0]), ports=discoveryPorts(f), ui=f.open();
  try{
    ui.editor.node.open=true; await settle();
    ui.edit('English meaning 1','My edited meaning');
    ui.button('Find useful language').click(); await settle();
    assert.equal(ports.pending[0].message.taskVersion,3);
    const reordered = Object.fromEntries(Object.entries(f.data[f.key][0].learningSheet).reverse());
    ui.editor.update({...f.data[f.key][0],learningSheet:reordered});
    assert.equal(ports.pending[0].disconnected,false);
    ports.finish(ports.pending[0],['catch up','flat out','give it a go']); await settle();
    assert.equal(ui.editor.node.querySelectorAll('.discovery-candidate').length,3);
    assert.equal(ui.editor.node.querySelectorAll('.discovery-candidate input:disabled').length,1);
    assert.equal(ui.editor.node.querySelectorAll('.learning-entry').length,1);
    // Chromium may return object keys in a different order after a write.
    f.data[f.key][0].learningSheet=reordered;
    ui.button('Select all new suggestions').click(); ui.button('Add selected to sheet').click(); await settle();
    assert.equal(ui.editor.node.querySelectorAll('.learning-entry').length,3);
    assert.equal(ui.input('English meaning 1').value,'My edited meaning');
    assert.equal(ui.input('English meaning 2').value,'');
    assert.match(ui.editor.node.textContent,/Review remains off/);
    assert.equal(f.messages.some(m=>m.type==='learning-sheet'),false);
    ui.button('Save study sheet').click(); await settle();
    const saved=f.data[f.key][0];
    assert.equal(saved.learningSheet.entries[0].id,original.learningSheet.entries[0].id);
    assert.equal(saved.learningSheet.entries[0].card.id,original.learningSheet.entries[0].card.id);
    assert.equal(saved.learningSheet.entries[1].card.enabled,false);
    assert.equal(saved.note,original.note); assert.deepEqual(saved.review,original.review); assert.deepEqual(saved.anchor,original.anchor);
  }finally{ui.editor.dispose();ui.w.close();}
});
test('discovery refuses old helpers, cancels on collapse and rejects stale source/manual edits before adding', async()=>{
  const f=fixture(); f.data[f.key][0].anchor.exact="I'm flat out, but I'll give it a go.";
  let ports=discoveryPorts(f,{capable:false}), ui=f.open();
  try{
    ui.editor.node.open=true; await settle(); ui.button('Find useful language').click(); await settle();
    assert.equal(ports.pending.length,0); assert.match(ui.editor.node.textContent,/repair a model/);
    ports=discoveryPorts(f);
    ui.button('Find useful language').click(); await settle();
    ui.editor.node.open=false; await settle(); assert.equal(ports.pending[0].disconnected,true);
    ports.finish(ports.pending[0],['flat out']); await settle();
    assert.equal(ui.editor.node.querySelectorAll('.discovery-candidate').length,0);
    ui.editor.node.open=true; await settle(); ui.button('Find useful language').click(); await settle();
    ports.finish(ports.pending[1],['flat out','give it a go']); await settle();
    ui.button('Select all new suggestions').click();
    f.data[f.key][0].note='Changed elsewhere';
    ui.button('Add selected to sheet').click(); await settle();
    assert.match(ui.editor.node.textContent,/saved source or sheet changed/);
    assert.equal(ui.editor.node.querySelectorAll('.learning-entry').length,0);
    ui.editor.update(f.data[f.key][0]); ui.button('Find useful language').click(); await settle();
    ports.finish(ports.pending[2],['flat out']); await settle();
    ui.button('Select all new suggestions').click(); ui.button('Add expression').click(); await settle();
    ui.edit('English expression 1','My manual entry');
    ui.button('Add selected to sheet').click(); await settle();
    assert.equal(ui.editor.node.querySelectorAll('.learning-entry').length,1);
    assert.equal(ui.input('English expression 1').value,'My manual entry');
    assert.match(ui.editor.node.textContent,/sheet or source changed after discovery/);
  }finally{ui.editor.dispose();ui.w.close();}
});
