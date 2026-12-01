import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto, randomUUID } from "node:crypto";
import { organisationChanges } from "../src/organisation-service.js";
import { buildLearningSheet } from "../src/learning-data.js";

const code = (
  await build({
    stdin: {
      contents:
        'import {makeCard} from "./src/sidebar-ui.js"; globalThis.makeCard=makeCard;',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
function fixture(initial) {
  const dom = new JSDOM("<body></body>", {
    runScripts: "outside-only",
    url: "https://extension.example/",
  });
  const w = dom.window,
    key = `annotations:${initial.conversation}`;
  const data = {
    [key]: [structuredClone(initial)],
    "glint-collections-v1": [
      {
        id: "research",
        name: "Research",
        description: "",
        updatedAt: 1,
        deleted: false,
      },
    ],
    // An earlier Glint version put this highlight in a topic.
    "glint-memberships-v1": [
      {
        id: "membership",
        conversation: initial.conversation,
        highlightId: initial.id,
        collectionId: "research",
        active: true,
        updatedAt: 1,
      },
    ],
  };
  const messages = [],
    jumps = [];
  const storage = {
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
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  Object.defineProperty(w.crypto, "randomUUID", { value: randomUUID });
  w.browser = {
    storage: { local: storage },
    runtime: {
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === "saved-colors") return { ok: true, colors: [] };
        if (message.type === "background-features")
          return {
            ok: true,
            capabilities: { saveHighlight: 2, review: 1 },
          };
        if (message.type === "organisation") {
          const result = await organisationChanges(storage, message);
          await storage.set(result.changes);
          return { ok: true, ...result };
        }
        assert.fail(`Unexpected request ${message.type}`);
      },
    },
  };
  w.eval(code);
  const card = w.makeCard(initial, {
    drafts: new Map(),
    jump: (row) => jumps.push(row),
    change: async () => true,
    organisationSaved: async () => card.update(data[key][0]),
  });
  w.document.body.append(card.node);
  const editor = card.node.querySelector(".editor");
  editor.open = true;
  editor.dispatchEvent(new w.Event("toggle"));
  const edit = (label, value) => {
    const input = card.node.querySelector(`[aria-label="${label}"]`);
    input.value = value;
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  return {
    w,
    card,
    editor,
    data,
    key,
    messages,
    jumps,
    edit,
    close() {
      card.dispose();
      w.close();
    },
  };
}
const row = {
  id: "research",
  conversation: "web:https://example.com/",
  provider: "web",
  url: "https://example.com/",
  title: "Transaction guide",
  color: "green",
  note: "",
  createdAt: 1,
  anchor: {
    exact:
      "A rollback cancels every pending change in an interrupted transaction.",
    prefix: "",
    suffix: "",
    start: 0,
    end: 70,
  },
  context: {
    before: "Transactions group related changes.",
    capturedAt: 1,
    method: "generic",
    status: "partial",
    truncated: [],
  },
};
test("editor tabs separate workflows and preserve source, notes, review and earlier topic memberships", async () => {
  const f = fixture(row);
  try {
    await settle();
    assert.equal(f.card.node.querySelector(".learning-editor"), null);
    const panels = [...f.editor.querySelectorAll("[role=tabpanel]")];
    assert.deepEqual(panels.map((panel) => panel.dataset.section), ["note", "review"]);
    assert.equal(panels.filter((panel) => !panel.hidden).length, 1);
    assert.equal(f.card.node.querySelector(".local-recall"), null);
    assert.equal(f.card.node.querySelector(".learning-ai"), null);
    assert.equal(f.card.node.querySelector(".language-discovery"), null);
    assert.doesNotMatch(f.card.node.textContent, /Legacy review/);
    const context = f.card.node.querySelector(".saved-context");
    context.open = true;
    context.dispatchEvent(new f.w.Event("toggle"));
    assert.match(context.textContent, /Transaction guide/);
    context.querySelector("button").click();
    assert.equal(f.jumps[0].id, row.id);
    f.edit("Highlight note", "Use this when designing import recovery.");
    const reviewTab = f.editor.querySelector('[role=tab][data-section="review"]');
    reviewTab.click();
    assert.equal(f.editor.querySelector('[role=tabpanel][data-section="note"]').hidden, true);
    assert.equal(f.editor.querySelector('[role=tabpanel][data-section="review"]').hidden, false);
    assert.equal(f.card.node.querySelector('[aria-label="Highlight note"]').value, "Use this when designing import recovery.");
    reviewTab.dispatchEvent(new f.w.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    assert.equal(f.w.document.activeElement.dataset.section, "note");
    assert.equal(f.editor.querySelector('[role=tabpanel][data-section="note"]').hidden, false);
    assert.equal(f.editor.querySelector('[role=tab][aria-selected="true"]').dataset.section, "note");
    assert.doesNotMatch(f.editor.textContent, /Topic/);
    reviewTab.click();
    f.edit("Recall question", "What does rollback do?");
    f.edit("Recall answer", "It cancels pending changes together.");
    const enabled = f.card.node.querySelector(
      ".review-editor > .review-toggle input",
    );
    enabled.checked = true;
    enabled.dispatchEvent(new f.w.Event("input"));
    f.card.node.querySelector(".save-note").click();
    await settle();
    const saved = f.data[f.key][0];
    assert.equal(saved.review.question, "What does rollback do?");
    assert.equal(saved.review.enabled, true);
    assert.equal(saved.note, "Use this when designing import recovery.");
    assert.deepEqual(saved.anchor, row.anchor);
    assert.deepEqual(saved.context, row.context);
    assert.equal(saved.learningSheet, undefined);
    assert.deepEqual(f.data["glint-memberships-v1"], [
      {
        id: "membership",
        conversation: row.conversation,
        highlightId: row.id,
        collectionId: "research",
        active: true,
        updatedAt: 1,
      },
    ]);
    assert.equal(
      f.messages.some((message) => message.type === "learning-sheet"),
      false,
    );
  } finally {
    f.close();
  }
});
test("saving notes and review leaves an existing study sheet untouched", async () => {
  const initial = {
    ...row,
    id: "english",
    anchor: { ...row.anchor, exact: "a piece of cake = একটি সহজ কাজ" },
    review: {
      enabled: true,
      enabledAt: 1,
      updatedAt: 1,
      question: "Existing general question",
      answer: "Existing answer",
    },
  };
  initial.learningSheet = await buildLearningSheet(initial);
  assert.equal(initial.learningSheet.entries.length, 1);
  const f = fixture(initial);
  try {
    await settle();
    assert.equal(f.card.node.querySelector(".learning-editor"), null);
    assert.equal(
      f.editor.querySelector('[role=tab][data-section="english"]'),
      null,
    );
    f.edit("Highlight note", "New general note");
    f.editor.querySelector('[role=tab][data-section="review"]').click();
    f.edit("Recall answer", "Updated answer");
    f.card.node.querySelector(".save-note").click();
    await settle();
    const saved = f.data[f.key][0];
    assert.equal(saved.note, "New general note");
    assert.equal(saved.review.answer, "Updated answer");
    assert.deepEqual(saved.learningSheet, initial.learningSheet);
  } finally {
    f.close();
  }
});
