import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
const code = (
  await build({
    stdin: {
      contents:
        'import { makeSearch } from "./src/sidebar-search.js"; import { makeReuse } from "./src/selected-reuse.js"; Object.assign(globalThis,{makeSearch,makeReuse});',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const wait = () => new Promise((resolve) => setTimeout(resolve, 240));
const row = (id, conversation = "web:https://example.com/") => ({
  id,
  conversation,
  url: "https://example.com/",
  title: "Same source",
  createdAt: 1,
  color: "green",
  note: "",
  anchor: { exact: "Same saved quotation" },
});

test("shared search card removes one exact ID, retains failed results and preserves editors on refresh", async () => {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" }),
    w = dom.window;
  let rows = [row("one"), row("two")],
    calls = 0,
    succeed = false;
  rows[0].note = "A complete saved note. ".repeat(20);
  rows[0].anchor.exact = "Same saved quotation. ".repeat(30);
  const originalNote = rows[0].note,
    originalQuote = rows[0].anchor.exact;
  w.browser = {
    runtime: { sendMessage: async () => ({ ok: true, colors: [] }) },
    storage: {
      local: {
        get: async (key) => ({
          [key]:
            key === "highlight-library-v1"
              ? [
                  {
                    conversation:
                      rows[0]?.conversation || row("one").conversation,
                  },
                ]
              : structuredClone(rows),
        }),
      },
    },
  };
  try {
    w.eval(code);
    const reuse = w.makeReuse({ showError: assert.fail });
    const search = w.makeSearch({
      browser: w.browser,
      onActive() {},
      selection: reuse,
      handlers: {
        drafts: new Map(),
        jump: assert.fail,
        change: async (target) => {
          calls++;
          if (!succeed) return false;
          rows = rows.filter((r) => r.id !== target.id);
          reuse.forget(target);
          search.refresh();
          return true;
        },
      },
    });
    w.document.body.append(search.field, search.node, reuse.node);
    const input = search.field.querySelector("input[type=search]");
    input.value = "same";
    input.dispatchEvent(new w.Event("input"));
    await wait();
    search.node.querySelector(".select-search-results").click();
    assert.match(reuse.node.textContent, /2 selected/);
    const first = search.node.querySelector(".search-result"),
      editor = first.querySelector(".editor");
    editor.open = true;
    await wait();
    assert.equal(first.querySelector(".quote").textContent, originalQuote);
    const note = editor.querySelector("textarea");
    assert.equal(note.value, originalNote);
    note.value = "Unsaved full note";
    note.dispatchEvent(new w.Event("input"));
    note.focus();
    note.setSelectionRange(3, 8);
    search.refresh();
    await wait();
    assert.equal(search.node.querySelector(".search-result"), first);
    assert.equal(w.document.activeElement, note);
    assert.equal(note.value, "Unsaved full note");
    assert.equal(note.selectionStart, 3);
    assert.ok(first.querySelector(".saved-context"));
    const del = first.querySelector(".remove");
    del.click();
    await wait();
    assert.equal(calls, 1);
    assert.equal(rows.length, 2);
    succeed = true;
    del.click();
    await wait();
    assert.equal(calls, 2);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "two");
    assert.equal(search.node.querySelectorAll(".search-result").length, 1);
    assert.match(reuse.node.textContent, /1 selected/);
  } finally {
    w.close();
  }
});

test("bulk deletion includes outside-view IDs, supports cancel and retains only unfinished selections on failure", async () => {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" }),
    w = dom.window;
  const one = row("same-id"),
    two = row("same-id", "web:https://other.example/"),
    three = row("third");
  let calls = 0,
    targets;
  w.browser = {};
  try {
    w.eval(code);
    const reuse = w.makeReuse({
      showError: assert.fail,
      deleteHighlights: async (rows) => {
        calls++;
        targets = rows;
        return calls === 1
          ? { deleted: [rows[0]], error: "Storage unavailable" }
          : { deleted: rows };
      },
    });
    w.document.body.append(reuse.node, reuse.checkbox(one));
    reuse.select([one, two, three]);
    const del = reuse.node.querySelector(".delete-highlight");
    del.click();
    assert.equal(calls, 0);
    assert.match(reuse.node.textContent, /outside the current search/);
    [...reuse.node.querySelectorAll("button")]
      .find((b) => b.textContent === "Cancel deletion")
      .click();
    assert.equal(calls, 0);
    del.click();
    del.click();
    await wait();
    assert.equal(calls, 1);
    assert.equal(targets.length, 3);
    assert.match(reuse.node.textContent, /1 deleted.*Storage unavailable/);
    assert.match(reuse.node.textContent, /2 selected/);
    assert.equal(
      w.document.querySelector("input[type=checkbox]").checked,
      false,
    );
    del.click();
    del.click();
    await wait();
    assert.equal(calls, 2);
    assert.equal(targets.length, 2);
    assert.equal(targets[0].conversation, two.conversation);
    assert.match(reuse.node.textContent, /0 selected/);
    assert.match(reuse.node.textContent, /2 highlights deleted/);
  } finally {
    w.close();
  }
});
