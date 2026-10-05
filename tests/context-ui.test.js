import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
const code = (
  await build({
    stdin: {
      contents:
        'import { makeCard } from "./src/sidebar-ui.js"; globalThis.makeCard=makeCard;',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
test("context disclosure renders safe saved snapshots and updates without replacing note drafts", async () => {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" });
  const w = dom.window;
  w.browser = {
    runtime: { sendMessage: async () => ({ ok: true, colors: [] }) },
  };
  try {
    w.eval(code);
    const row = {
      id: "one",
      provider: "web",
      color: "yellow",
      note: "saved note",
      anchor: { exact: "Quote" },
      context: {
        capturedAt: 1,
        method: "generic",
        status: "partial",
        before: "<img src=x onerror=alert(1)>",
        truncated: ["before"],
      },
    };
    const card = w.makeCard(row, {
      drafts: new Map(),
      change: async () => true,
      jump() {},
    });
    w.document.body.append(card.node);
    const context = card.node.querySelector(".saved-context");
    assert.equal(context.querySelector(".context-body").children.length, 0);
    context.open = true;
    context.dispatchEvent(new w.Event("toggle"));
    assert.match(context.textContent, /Some text shortened/);
    assert.equal(context.querySelector("img"), null);
    const editor = card.node.querySelector(".editor");
    editor.open = true;
    editor.dispatchEvent(new w.Event("toggle"));
    const note = card.node.querySelector("textarea");
    note.value = "unsaved";
    note.dispatchEvent(new w.Event("input"));
    card.update({
      ...row,
      context: { ...row.context, before: "Updated snapshot" },
    });
    assert.match(context.textContent, /Updated snapshot/);
    assert.equal(note.value, "unsaved");
    card.update({ ...row, context: undefined });
    assert.match(context.textContent, /No context was captured/);
  } finally {
    w.close();
  }
});
