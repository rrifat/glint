import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto, randomUUID } from "node:crypto";
import { organisationChanges } from "../src/organisation-service.js";
import { learningChanges } from "../src/learning-service.js";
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
    "glint-memberships-v1": [],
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
            capabilities: { saveHighlight: 1, learningSheet: 1 },
          };
        if (message.type === "organisation") {
          const result = await organisationChanges(storage, message);
          await storage.set(result.changes);
          return { ok: true, ...result };
        }
        if (message.type === "learning-sheet") {
          await storage.set(await learningChanges(storage, message));
          return { ok: true };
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
test("editor tabs separate workflows and preserve source, notes, topics, review and independent sheet saving", async () => {
  const f = fixture(row);
  try {
    await settle();
    const learning = f.card.node.querySelector(".learning-editor");
    assert.equal(learning.closest("[role=tabpanel]").hidden, true);
    assert.equal(
      f.card.node.querySelector(".review-editor").contains(learning),
      false,
    );
    const panels = [...f.editor.querySelectorAll("[role=tabpanel]")];
    assert.deepEqual(panels.map((panel) => panel.dataset.section), ["note", "topics", "review", "english"]);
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
    assert.equal(f.w.document.activeElement.dataset.section, "topics");
    assert.equal(f.editor.querySelector('[role=tabpanel][data-section="topics"]').hidden, false);
    assert.equal(f.editor.querySelector('[role=tab][aria-selected="true"]').dataset.section, "topics");
    reviewTab.click();
    f.edit("Recall question", "What does rollback do?");
    f.edit("Recall answer", "It cancels pending changes together.");
    const topic = f.card.node.querySelector(".collection-options input");
    topic.checked = true;
    topic.dispatchEvent(new f.w.Event("change"));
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
    assert.equal(f.data["glint-memberships-v1"][0].collectionId, "research");
    assert.equal(learning.closest("[role=tabpanel]").hidden, true);
    assert.equal(
      f.messages.some((message) => message.type === "learning-sheet"),
      false,
    );
  } finally {
    f.close();
  }
});
test("switching English and note tabs preserves unsaved sheets and their independent save rules", async () => {
  const initial = {
    ...row,
    id: "english",
    anchor: { ...row.anchor, exact: "a piece of cake = an easy task" },
    review: {
      enabled: true,
      enabledAt: 1,
      updatedAt: 1,
      question: "Existing general question",
      answer: "Existing answer",
    },
  };
  initial.learningSheet = await buildLearningSheet(initial);
  const f = fixture(initial);
  try {
    await settle();
    const learning = f.card.node.querySelector(".learning-editor"),
      state = learning.querySelector(".learning-summary-state");
    assert.equal(learning.closest("[role=tabpanel]").hidden, true);
    assert.equal(state.textContent, "1 expression");
    f.editor.querySelector('[role=tab][data-section="english"]').click();
    f.edit("Usage notes 1", "Try this in conversation.");
    f.editor.querySelector('[role=tab][data-section="note"]').click();
    await settle();
    assert.match(state.textContent, /1 expression · Unsaved/);
    f.edit("Highlight note", "New general note");
    f.card.node.querySelector(".save-note").click();
    await settle();
    assert.equal(f.data[f.key][0].learningSheet.entries[0].notes, "");
    assert.match(
      f.card.node.textContent,
      /Note, topics and review saved · Unsaved expression sheet/,
    );
    f.editor.querySelector('[role=tab][data-section="english"]').click();
    const click = (text) =>
      [...learning.querySelectorAll("button")]
        .find((button) => button.textContent === text)
        .click();
    click("Save study sheet");
    await settle();
    assert.match(learning.textContent, /source or study sheet changed/);
    assert.equal(
      learning.querySelector('[aria-label="Usage notes 1"]').value,
      "Try this in conversation.",
    );
    click("Rebuild study sheet");
    await settle();
    click("Apply approved changes");
    click("Save study sheet");
    await settle();
    assert.equal(
      f.data[f.key][0].learningSheet.entries[0].notes,
      "Try this in conversation.",
    );
    assert.equal(f.data[f.key][0].note, "New general note");
    assert.equal(f.data[f.key][0].review.question, "Existing general question");
    assert.equal(state.textContent, "1 expression");
  } finally {
    f.close();
  }
});
