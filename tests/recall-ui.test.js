import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto } from "node:crypto";
import { recallSource } from "../src/recall-source.js";
import { RECALL_ENABLED_KEY, RECALL_MODEL } from "../src/recall-proposals.js";
const code = (
  await build({
    stdin: {
      contents:
        'import {makeReviewEditor} from "./src/review-ui.js"; globalThis.makeReviewEditor=makeReviewEditor;',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((resolve) => setTimeout(resolve, 35));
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
              ? { localRecall: 1, review: 1 }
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
          },
          reply: (choice) =>
            port.onMessage.emit({
              id: port.message.id,
              ok: true,
              protocol: 1,
              taskVersion: 1,
              choice: choice ?? 0,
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
      button("Generate recall draft").click();
      await settle();
      return ports.at(-1);
    },
    setRow: (value) => {
      row = value;
      data[key] = value ? [value] : [];
    },
    row: () => row,
    close: () => {
      editor.dispose();
      w.close();
    },
  };
}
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
      assert.equal(f.ports.length, options.optionalPermission ? 1 : 0);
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
    assert.equal(f.ports.length, 0);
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
