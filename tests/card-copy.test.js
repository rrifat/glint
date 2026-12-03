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
function setup(writeText) {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" });
  const w = dom.window;
  w.browser = {
    runtime: { sendMessage: async () => ({ ok: true, colors: [] }) },
  };
  Object.defineProperty(w.navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  w.eval(code);
  return w;
}
const row = {
  id: "one",
  provider: "web",
  color: "yellow",
  note: "my note",
  anchor: { exact: "First line\n  second <b>line</b>" },
};
test("card copy button copies the saved passage exactly, without note or source", async () => {
  const written = [];
  const w = setup(async (text) => void written.push(text));
  try {
    const card = w.makeCard(row, {
      drafts: new Map(),
      change: async () => true,
      jump() {},
    });
    w.document.body.append(card.node);
    const button = card.node.querySelector(".card-copy");
    assert.equal(button.getAttribute("aria-label"), "Copy text");
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(written, [row.anchor.exact]);
    assert.equal(card.node.querySelector(".card-copied").textContent, "Copied");
    // After an update, the button copies the current text.
    card.update({ ...row, anchor: { exact: "Changed" } });
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(written, [row.anchor.exact, "Changed"]);
  } finally {
    w.close();
  }
});
test("card copy reports a clipboard failure", async () => {
  const w = setup(async () => {
    throw new Error("denied");
  });
  try {
    const card = w.makeCard(row, {
      drafts: new Map(),
      change: async () => true,
      jump() {},
    });
    w.document.body.append(card.node);
    card.node.querySelector(".card-copy").click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      card.node.querySelector(".card-copied").textContent,
      "Could not copy",
    );
  } finally {
    w.close();
  }
});
