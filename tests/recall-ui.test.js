import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto } from "node:crypto";
import { recallSource } from "../src/recall-source.js";
import {
  RECALL_ENABLED_KEY,
  RECALL_MODEL,
  RECALL_MODEL_KEY,
  RECALL_MODELS,
} from "../src/recall-proposals.js";
const code = (
  await build({
    stdin: {
      contents:
        'import {makeReviewEditor} from "./src/review-ui.js"; import {makeRecallControls} from "./src/recall-ui.js"; Object.assign(globalThis,{makeReviewEditor,makeRecallControls});',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((resolve) => setTimeout(resolve, 35));
const expressionDraft = {
  expression: "take a jab at",
  meaning: "Make a pointed remark to provoke someone.",
  question:
    "Which expression describes provoking someone with a pointed remark?",
  example: "He took a jab at me about being late.",
};
function event() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (...args) => {
      for (const fn of [...listeners]) fn(...args);
    },
  };
}
async function fixture({
  enabled = false,
  compatible = true,
  optionalPermission,
  helperError,
  modelManager = true,
  expressionHelper = true,
} = {}) {
  const dom = new JSDOM("<body></body>", {
      runScripts: "outside-only",
      url: "https://extension.example/",
    }),
    w = dom.window;
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  let row = {
    id: "h",
    conversation: "web:https://example.com/",
    url: "https://example.com/",
    scope: "page",
    note: "Keep my note",
    anchor: {
      exact:
        "The visitor pass is valid for seven days. It can be extended once, but an extension requires approval from the reception desk.",
    },
    review: {
      enabled: false,
      question: "My saved question",
      answer: "My saved answer",
      enabledAt: 1,
      updatedAt: 1,
    },
  };
  const key = `annotations:${row.conversation}`,
    data = { [key]: [row], [RECALL_ENABLED_KEY]: enabled },
    ports = [],
    writes = [],
    onChanged = event();
  const storage = {
    get: async (keys) =>
      Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map((k) => [
          k,
          structuredClone(data[k]),
        ]),
      ),
    set: async (changes) => {
      writes.push(structuredClone(changes));
      Object.assign(data, changes);
    },
    remove: async (key) => {
      delete data[key];
    },
  };
  const permissions = [];
  w.browser = {
    permissions: {
      request: async (value) => {
        permissions.push(value);
        return optionalPermission;
      },
    },
    storage: { local: storage, onChanged },
    runtime: {
      getPlatformInfo: async () => ({ os: "mac" }),
      getManifest: () => ({
        permissions:
          optionalPermission === undefined ? ["nativeMessaging"] : [],
      }),
      sendMessage: async (message) => {
        if (message.type === "background-features")
          return {
            ok: true,
            capabilities: compatible
              ? { localRecall: 1, expressionRecall: 1, review: 1 }
              : { review: 1 },
          };
        if (message.type === "recall-source") {
          try {
            return { ok: true, source: await recallSource(storage, message) };
          } catch (e) {
            return { ok: false, error: e.message };
          }
        }
        throw new Error("Unexpected message");
      },
      connectNative: (name) => {
        assert.equal(name, "com.glint.recall");
        const port = {
          onMessage: event(),
          onDisconnect: event(),
          disconnected: false,
          postMessage: (message) => {
            port.message = message;
            if (message.type === "status")
              queueMicrotask(() =>
                helperError
                  ? port.onMessage.emit({
                      id: message.id,
                      ok: false,
                      error: helperError,
                    })
                  : port.reply(),
              );
            if (message.type === "models")
              queueMicrotask(() =>
                port.onMessage.emit({
                  id: message.id,
                  ok: true,
                  protocol: 1,
                  taskVersion: 1,
                  ...(modelManager
                    ? {
                        modelManager: 1,
                        selectedModel: "qwen3-0.6b-q8",
                        models: Object.entries(RECALL_MODELS).map(
                          ([id, model]) => ({
                            id,
                            ...model,
                            ready: true,
                            installed: true,
                          }),
                        ),
                      }
                    : {}),
                }),
              );
          },
          reply: (choice, modelId = port.message.modelId || "qwen3-0.6b-q8") =>
            port.onMessage.emit({
              id: port.message.id,
              ok: true,
              protocol: 1,
              taskVersion: port.message.taskVersion || 1,
              choice: choice ?? 0,
              ...(expressionHelper ? { expressionRecall: 1 } : {}),
              ...(port.message.taskVersion === 2 ? { draft: choice } : {}),
              ...(modelManager
                ? {
                    modelId,
                    reviewModel: RECALL_MODELS[modelId].reviewModel.replace(
                      "source-gap-v2",
                      port.message.taskVersion === 2
                        ? "expression-v1"
                        : "source-gap-v2",
                    ),
                  }
                : {}),
            }),
          disconnect: () => {
            port.disconnected = true;
          },
        };
        ports.push(port);
        return port;
      },
    },
  };
  w.eval(code);
  const editor = w.makeReviewEditor(row, () => {});
  let displayedRow = row;
  // Retained prototype contracts are tested directly; these controls no longer
  // appear in the production highlight editor after failing usefulness gates.
  const prototype = w.makeRecallControls({
    row: () => row || displayedRow,
    fields: () => JSON.stringify([editor.question.value, editor.answer.value]),
    accept: (draft) => editor.acceptDraft(draft),
  });
  editor.node.append(prototype.node);
  w.document.body.append(editor.node);
  const section = editor.node.querySelector(".local-recall");
  section.open = true;
  await settle();
  const button = (text) =>
    [...editor.node.querySelectorAll("button")].find(
      (b) => b.textContent === text,
    );
  return {
    dom,
    w,
    editor,
    ports,
    data,
    writes,
    key,
    button,
    onChanged,
    permissions,
    generate: async () => {
      (button("Generate recall draft") || button("Regenerate draft")).click();
      await settle();
      return ports.at(-1);
    },
    setRow: (value) => {
      row = value;
      if (value) displayedRow = value;
      data[key] = value ? [value] : [];
    },
    row: () => row,
    close: () => {
      prototype.dispose();
      editor.dispose();
      w.close();
    },
  };
}
test("expression mode uses Bengali context, keeps original/manual data and accepts edited answers into an independent draft", async () => {
  const f = await fixture({ enabled: true });
  try {
    const original = {
      ...f.row(),
      anchor: { exact: "needle or take a jab at" },
      context: {
        after: "ওই মন্তব্যগুলো দিয়ে সে আমাকে উসকে দেওয়ার চেষ্টা করছিল।",
      },
    };
    f.setRow(original);
    f.editor.update(original);
    const choose = (label, value) => {
      const select = f.editor.node.querySelector(`[aria-label="${label}"]`);
      select.value = value;
      select.dispatchEvent(new f.w.Event("change", { bubbles: true }));
    };
    choose("Exercise", "expression");
    choose("Answer detail", "example");
    let port = await f.generate();
    assert.equal(port.message.taskVersion, 2);
    assert.equal(port.message.context.after, original.context.after);
    assert.equal(port.message.quote, original.anchor.exact);
    port.reply(expressionDraft);
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, false);
    assert.equal(f.editor.question.value, "My saved question");
    assert.match(
      f.editor.node.querySelector(".recall-expression-source").textContent,
      /ওই মন্তব্য/,
    );
    const answer = f.editor.node.querySelector(
      '[aria-label="Proposed recall answer"]',
    );
    answer.value += "\nMy own memory cue.";
    f.button("Accept draft").click();
    await settle();
    assert.match(f.editor.answer.value, /My own memory cue/);
    assert.equal(
      f.editor.value().generated.model,
      "Qwen3-0.6B Q8_0 / expression-v1",
    );
    assert.equal(f.editor.value().enabled, false);
    assert.equal(f.data[f.key][0].review.answer, "My saved answer");
    assert.deepEqual(f.data[f.key][0].anchor, original.anchor);
    assert.deepEqual(f.data[f.key][0].context, original.context);
    // Settings changes cancel native work; reset preserves saved/manual review.
    port = await f.generate();
    choose("Response variation", "0.7");
    assert.equal(port.disconnected, true);
    port.reply(expressionDraft);
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    f.button("Reset response settings").click();
    assert.equal(
      f.editor.node.querySelector('[aria-label="Response variation"]').value,
      "0.4",
    );
    assert.match(f.editor.answer.value, /My own memory cue/);
  } finally {
    f.close();
  }
});
test("expression refusal, wrong source and changed Bengali clues cannot overwrite review material", async () => {
  const f = await fixture({ enabled: true });
  try {
    const original = {
      ...f.row(),
      anchor: { exact: "take a jab at" },
      context: { after: "কাউকে মন্তব্য দিয়ে উসকে দেওয়া" },
    };
    f.setRow(original);
    f.editor.update(original);
    const select = f.editor.node.querySelector('[aria-label="Exercise"]');
    select.value = "expression";
    select.dispatchEvent(new f.w.Event("change", { bubbles: true }));
    let port = await f.generate();
    port.reply({ status: "unavailable" });
    await settle();
    assert.match(
      f.editor.node.textContent,
      /could not find a useful expression/,
    );
    assert.equal(f.editor.question.value, "My saved question");
    port = await f.generate();
    port.reply({ ...expressionDraft, expression: "needle someone" });
    await settle();
    assert.match(f.editor.node.textContent, /not copied exactly/);
    port = await f.generate();
    port.reply(expressionDraft);
    await settle();
    f.setRow({
      ...original,
      context: { after: "এটি সম্পূর্ণ ভিন্ন ব্যাখ্যা" },
    });
    f.button("Accept draft").click();
    await settle();
    assert.match(f.editor.node.textContent, /current edits are preserved/);
    assert.equal(f.editor.answer.value, "My saved answer");
  } finally {
    f.close();
  }
});
test("paired recall bypasses models, preserves the exact English/Bengali mapping and focuses AI on a complete target", async () => {
  const f = await fixture({ enabled: true });
  try {
    const original = {
      ...f.row(),
      anchor: {
        exact:
          "What remains to be done?= আর কী কী করা বাকি?get a feature working=feature-টাকে কার্যকরভাবে চালু করাa lightweight model= কম resource ব্যবহার করা ছোট model",
      },
    };
    f.setRow(original);
    f.editor.update(original);
    const choose = (label, value) => {
      const select = f.editor.node.querySelector(`[aria-label="${label}"]`);
      select.value = value;
      select.dispatchEvent(new f.w.Event("change", { bubbles: true }));
      return select;
    };
    choose("Exercise", "expression");
    const targets = f.editor.node.querySelector(
      '[aria-label="Expression to practise"]',
    );
    assert.deepEqual(
      [...targets.options].map((option) => option.textContent),
      [
        "What remains to be done?",
        "get a feature working",
        "a lightweight model",
      ],
    );
    const generateCount = () =>
      f.ports.filter((port) => port.message?.type === "generate").length;
    const before = generateCount();
    choose("Expression to practise", targets.options[1].value);
    await f.generate();
    assert.equal(generateCount(), before);
    assert.match(
      f.editor.node.querySelector('[aria-label="Proposed recall question"]')
        .value,
      /feature-টাকে কার্যকরভাবে চালু করা/,
    );
    assert.equal(
      f.editor.node.querySelector('[aria-label="Proposed recall answer"]')
        .value,
      "get a feature working",
    );
    assert.match(
      f.editor.node.querySelector(".recall-status").textContent,
      /No model used/,
    );
    f.button("Accept draft").click();
    await settle();
    assert.equal(f.editor.answer.value, "get a feature working");
    assert.equal(f.editor.value().generated, undefined);
    assert.equal(f.data[f.key][0].review.answer, "My saved answer");
    assert.deepEqual(f.data[f.key][0].anchor, original.anchor);
    choose("Exercise", "meaning");
    choose("Expression to practise", targets.options[2].value);
    const port = await f.generate();
    assert.equal(port.message.quote, "a lightweight model");
    assert.equal(
      port.message.context.after,
      "কম resource ব্যবহার করা ছোট model",
    );
    port.reply({ ...expressionDraft, expression: "model" });
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    assert.match(
      f.editor.node.querySelector(".recall-status").textContent,
      /fragment/,
    );
    const next = await f.generate();
    choose("Expression to practise", targets.options[0].value);
    assert.equal(next.disconnected, true);
    next.reply({ ...expressionDraft, expression: "a lightweight model" });
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    choose("Exercise", "expression");
    await f.generate();
    f.setRow({
      ...original,
      anchor: {
        exact: original.anchor.exact.replace("আর কী কী করা বাকি?", "অন্য অর্থ"),
      },
    });
    f.button("Accept draft").click();
    await settle();
    assert.match(
      f.editor.node.querySelector(".recall-status").textContent,
      /current edits are preserved/,
    );
    assert.equal(f.editor.answer.value, "get a feature working");
  } finally {
    f.close();
  }
});
test("older helpers reject expression generation before inference but keep existing gap recall available", async () => {
  const f = await fixture({ enabled: true, expressionHelper: false });
  try {
    const select = f.editor.node.querySelector('[aria-label="Exercise"]');
    select.value = "meaning";
    select.dispatchEvent(new f.w.Event("change", { bubbles: true }));
    await f.generate();
    assert.match(f.editor.node.textContent, /Update Glint for Mac and repair/);
    assert.equal(
      f.ports.some((p) => p.message.type === "generate"),
      false,
    );
    select.value = "gap";
    select.dispatchEvent(new f.w.Event("change", { bubbles: true }));
    const port = await f.generate();
    port.reply();
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, false);
  } finally {
    f.close();
  }
});
test("local recall requires explicit enable and accepts editable source-based proposals only into the local draft", async () => {
  const f = await fixture();
  try {
    assert.equal(f.ports.length, 0);
    f.button("Enable local recall").click();
    await settle();
    assert.equal(f.data[RECALL_ENABLED_KEY], true);
    assert.equal(f.editor.question.value, "My saved question");
    const port = await f.generate();
    assert.equal(port.message.passage, f.row().anchor.exact);
    assert.equal(JSON.stringify(port.message).includes("Keep my note"), false);
    port.reply();
    await settle();
    assert.equal(f.editor.question.value, "My saved question");
    const proposed = f.editor.node.querySelector(
      '[aria-label="Proposed recall question"]',
    );
    proposed.value = "My edited exercise";
    f.button("Accept draft").click();
    await settle();
    assert.equal(f.editor.question.value, "My edited exercise");
    assert.equal(f.editor.answer.value, f.row().anchor.exact);
    assert.equal(f.editor.value().enabled, false);
    assert.equal(f.editor.value().generated.model, RECALL_MODEL);
    assert.equal(f.editor.changed(), true);
    assert.equal(f.data[f.key][0].review.question, "My saved question");
    assert.ok(
      f.writes.some((w) =>
        Object.keys(w).some((k) => k.startsWith("glint-editor-draft:")),
      ),
    );
    assert.equal(
      f.writes.some((w) => Object.hasOwn(w, f.key)),
      false,
    );
    assert.ok(f.ports.every((p) => p.disconnected));
  } finally {
    f.close();
  }
});
test("generation preserves manual edits and rejects a stale/deleted source at generation and acceptance", async () => {
  const f = await fixture({ enabled: true });
  try {
    let port = await f.generate();
    f.editor.question.value = "Typing while it runs";
    f.editor.question.dispatchEvent(new f.w.Event("input"));
    port.reply();
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    assert.equal(f.editor.question.value, "Typing while it runs");
    port = await f.generate();
    port.reply();
    await settle();
    f.setRow({
      ...f.row(),
      review: { ...f.row().review, question: "New edit from another browser" },
    });
    f.button("Accept draft").click();
    await settle();
    assert.equal(f.editor.question.value, "Typing while it runs");
    assert.match(f.editor.node.textContent, /current edits are preserved/);
    f.button("Discard draft").click();
    port = await f.generate();
    f.setRow(null);
    port.reply();
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    assert.match(f.editor.node.textContent, /removed or archived/);
  } finally {
    f.close();
  }
});
test("cancellation, profile disable and card removal disconnect native work without changing review fields", async () => {
  const f = await fixture({ enabled: true });
  try {
    let port = await f.generate();
    f.button("Cancel generation").click();
    await settle();
    assert.equal(port.disconnected, true);
    port.reply();
    await settle();
    assert.equal(f.editor.question.value, "My saved question");
    port = await f.generate();
    f.data[RECALL_ENABLED_KEY] = false;
    f.onChanged.emit({ [RECALL_ENABLED_KEY]: { newValue: false } }, "local");
    await settle();
    assert.equal(port.disconnected, true);
    f.button("Enable local recall").click();
    await settle();
    port = await f.generate();
    f.editor.node.remove();
    await settle();
    assert.equal(port.disconnected, true);
  } finally {
    f.close();
  }
});
test("older backgrounds are rejected before a model request and metadata-only draft changes remain saveable", async () => {
  const f = await fixture({ enabled: true, compatible: false });
  try {
    await f.generate();
    assert.equal(f.ports.length, 0);
    assert.match(f.editor.node.textContent, /background needs an update/);
    f.editor.acceptDraft({
      question: f.editor.question.value,
      answer: f.editor.answer.value,
      generated: {
        model: RECALL_MODEL,
        sourceRevision: "a".repeat(64),
        generatedAt: 123,
      },
    });
    assert.equal(f.editor.changed(), true);
  } finally {
    f.close();
  }
});
test("Firefox optional permission denial and missing setup cannot enable recall or alter manual material", async () => {
  for (const options of [
    { optionalPermission: false },
    {
      optionalPermission: true,
      helperError: "Run Set up English recall in Glint for Mac.",
    },
    { optionalPermission: true },
  ]) {
    const f = await fixture(options);
    try {
      f.button("Enable local recall").click();
      await settle();
      assert.equal(f.permissions.length, 1);
      assert.deepEqual(Array.from(f.permissions[0].permissions), [
        "nativeMessaging",
      ]);
      assert.equal(
        f.ports.filter((p) => p.message.type === "status").length,
        options.optionalPermission ? 1 : 0,
      );
      assert.equal(
        f.data[RECALL_ENABLED_KEY],
        !!(options.optionalPermission && !options.helperError),
      );
      assert.equal(f.editor.question.value, "My saved question");
      if (!options.optionalPermission)
        assert.match(f.editor.node.textContent, /permission was not granted/);
      if (options.helperError)
        assert.match(f.editor.node.textContent, /Set up English recall/);
    } finally {
      f.close();
    }
  }
});
test("short highlights refuse normally without context, generate with English context, and reject stale context", async () => {
  const f = await fixture({ enabled: true });
  try {
    const short = { ...f.row(), anchor: { exact: "needle or take a jab at" } };
    f.setRow(short);
    await f.generate();
    assert.equal(
      f.ports.filter((p) => p.message.type === "generate").length,
      0,
    );
    assert.match(
      f.editor.node.textContent,
      /saved English before\/after context/,
    );
    assert.equal(f.button("Generate recall draft").disabled, false);
    assert.equal(f.button("Cancel generation").hidden, true);
    assert.equal(f.editor.question.value, "My saved question");
    const supported = {
      ...short,
      context: {
        before: "For example, instead of:",
        after:
          "He was trying to provoke me with those comments.ওই মন্তব্যগুলো দিয়ে সে আমাকে উসকে দেওয়ার চেষ্টা করছিল।",
      },
    };
    f.setRow(supported);
    f.editor.update(supported);
    const port = await f.generate();
    assert.match(port.message.passage, /He was trying to provoke me/);
    assert.doesNotMatch(port.message.passage, /[\p{Script=Bengali}]/u);
    port.reply();
    await settle();
    assert.equal(
      f.editor.node.querySelector(".recall-source-answer").textContent,
      short.anchor.exact,
    );
    f.setRow({
      ...supported,
      context: {
        after: "Different surrounding text was saved in another browser.",
      },
    });
    f.button("Accept draft").click();
    await settle();
    assert.equal(f.editor.question.value, "My saved question");
    assert.match(f.editor.node.textContent, /current edits are preserved/);
    f.button("Discard draft").click();
    const retry = await f.generate();
    retry.reply();
    await settle();
    f.button("Accept draft").click();
    await settle();
    assert.equal(f.editor.answer.value, short.anchor.exact);
    assert.match(f.editor.question.value, /Different surrounding text/);
    assert.equal(f.editor.value().enabled, false);
  } finally {
    f.close();
  }
});

test("model selection persists per profile, cancels old generation and records the actual model without changing manual fields", async () => {
  const f = await fixture({ enabled: true });
  try {
    const select = f.editor.node.querySelector(
      '[aria-label="Local recall model"]',
    );
    f.button("Refresh models").click();
    await settle();
    assert.equal(select.options.length, 3);
    assert.equal(select.value, "");
    let port = await f.generate();
    select.value = "qwen2.5-0.5b-q8";
    select.dispatchEvent(new f.w.Event("change"));
    await settle();
    assert.equal(port.disconnected, true);
    assert.equal(f.data[RECALL_MODEL_KEY], "qwen2.5-0.5b-q8");
    assert.equal(f.editor.question.value, "My saved question");
    port.reply();
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    port = await f.generate();
    assert.equal(port.message.modelId, "qwen2.5-0.5b-q8");
    port.reply();
    await settle();
    assert.match(f.editor.node.textContent, /Draft ready · Qwen2.5/);
    f.button("Accept draft").click();
    await settle();
    assert.equal(
      f.editor.value().generated.model,
      RECALL_MODELS["qwen2.5-0.5b-q8"].reviewModel,
    );
    assert.equal(f.editor.answer.value, f.row().anchor.exact);
    assert.equal(f.data[f.key][0].review.question, "My saved question");
    port = await f.generate();
    port.reply(0, "qwen3-0.6b-q8");
    await settle();
    assert.match(f.editor.node.textContent, /did not use the selected model/);
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    port = await f.generate();
    port.reply();
    await settle();
    f.data[RECALL_MODEL_KEY] = "";
    f.button("Accept draft").click();
    await settle();
    assert.match(f.editor.node.textContent, /current edits are preserved/);
  } finally {
    f.close();
  }
});

test("an older helper retains Qwen3 recall and cannot silently satisfy a request for another model", async () => {
  const f = await fixture({ enabled: true, modelManager: false });
  try {
    f.button("Refresh models").click();
    await settle();
    assert.match(
      f.editor.node.textContent,
      /Update Glint for Mac to manage models/,
    );
    let port = await f.generate();
    port.reply();
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, false);
    f.data[RECALL_MODEL_KEY] = "qwen2.5-0.5b-q8";
    port = await f.generate();
    port.reply();
    await settle();
    assert.equal(f.editor.node.querySelector(".recall-proposal").hidden, true);
    assert.match(f.editor.node.textContent, /did not use the selected model/);
    assert.equal(f.editor.question.value, "My saved question");
  } finally {
    f.close();
  }
});
