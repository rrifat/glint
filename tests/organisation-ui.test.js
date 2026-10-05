import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
const code = (
  await build({
    stdin: {
      contents:
        'import { makeReuse, formatSelection } from "./src/selected-reuse.js"; import { inScope } from "./src/topic-browser.js"; Object.assign(globalThis,{makeReuse,formatSelection,inScope});',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const row = {
  id: "one",
  conversation: "web:https://example.com/",
  url: "https://example.com/",
  title: "<unsafe>",
  note: "User note",
  color: "yellow",
  createdAt: 1,
  anchor: { exact: "Line one\n```code```\n😀" },
  context: { before: "Earlier paragraph" },
};
test("scope filters archives and multi-membership before reuse and formatting preserves full source text", () => {
  const dom = new JSDOM("", { runScripts: "outside-only" });
  const w = dom.window;
  try {
    w.eval(code);
    const memberships = [
      { ...row, highlightId: row.id, collectionId: "topic", active: true },
    ];
    assert.equal(w.inScope(row, { topic: "topic" }, memberships), true);
    assert.equal(w.inScope(row, { topic: "unsorted" }, memberships), false);
    assert.equal(
      w.inScope({ ...row, archived: true }, { topic: "topic" }, memberships),
      false,
    );
    assert.equal(
      w.inScope(
        { ...row, archived: true },
        { archive: "archived", topic: "topic" },
        memberships,
      ),
      true,
    );
    const output = w.formatSelection([row], {
      mode: "markdown",
      notes: true,
      context: true,
    });
    assert.match(output, /````text/);
    assert.ok(output.includes(row.anchor.exact));
    assert.match(output, /User note/);
    assert.match(output, /Earlier paragraph/);
  } finally {
    dom.window.close();
  }
});
test("selected output rechecks edits and deletions and retains selection on clipboard failure", async () => {
  const dom = new JSDOM("<body></body>", {
    runScripts: "outside-only",
    url: "https://extension.example/",
  });
  const w = dom.window;
  let saved = structuredClone(row),
    writes = 0;
  w.browser = {
    storage: {
      local: {
        get: async (key) => ({ [key]: saved ? structuredClone([saved]) : [] }),
      },
    },
  };
  Object.defineProperty(w.navigator, "clipboard", {
    value: {
      writeText: async () => {
        writes++;
        throw new Error("Clipboard unavailable");
      },
    },
  });
  try {
    w.eval(code);
    const reuse = w.makeReuse({ showError: assert.fail });
    w.document.body.append(reuse.node, reuse.checkbox(row));
    const input = w.document.querySelector("[type=checkbox]");
    input.checked = true;
    input.dispatchEvent(new w.Event("change"));
    [...reuse.node.querySelectorAll("button")]
      .find((b) => b.textContent === "Preview selected highlights")
      .click();
    await settle();
    assert.equal(w.document.querySelector("img"), null);
    saved.note = "Changed note";
    const copy = () =>
      [...reuse.node.querySelectorAll("button")].find(
        (b) => b.textContent === "Copy",
      );
    copy().click();
    await settle();
    assert.equal(writes, 0);
    assert.match(reuse.node.textContent, /material changed/);
    assert.match(
      reuse.node.querySelector('[aria-label="Exact output preview"]').value,
      /Changed note/,
    );
    copy().click();
    await settle();
    assert.equal(writes, 1);
    assert.match(reuse.node.textContent, /Clipboard unavailable/);
    assert.equal(input.checked, true);
    saved = null;
    copy().click();
    await settle();
    assert.match(reuse.node.textContent, /Deleted highlight/);
    assert.equal(writes, 1);
  } finally {
    w.close();
  }
});
