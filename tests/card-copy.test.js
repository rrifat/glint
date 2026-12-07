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

test("popup highlights grouped by colour are full cards with copy and menu", async () => {
  const sidebar = (
    await build({
      entryPoints: ["src/sidebar.js"],
      bundle: true,
      write: false,
      format: "iife",
    })
  ).outputFiles[0].text;
  const dom = new JSDOM('<div id="app"></div>', {
    url: "https://extension.local/sidebar.html?popup",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const page = "https://example.com/page";
  const rows = [
    { ...row, id: "a", conversation: page, url: page, createdAt: 2 },
    {
      ...row,
      id: "b",
      conversation: page,
      url: page,
      createdAt: 1,
      color: "#123456",
      anchor: { exact: "Second passage" },
    },
  ];
  const event = () => ({ addListener() {} });
  const written = [];
  w.browser = {
    tabs: {
      query: async () => [{ id: 1, url: page }],
      sendMessage: async () => ({ conversation: page, title: "Page" }),
      onActivated: event(),
      onUpdated: event(),
    },
    storage: {
      local: {
        get: async (key) => ({
          [key]: key === `annotations:${page}` ? structuredClone(rows) : undefined,
        }),
      },
      onChanged: event(),
    },
    runtime: {
      sendMessage: async (msg) => {
        if (msg.type === "background-features")
          return { ok: true, capabilities: { saveHighlight: 2 } };
        if (msg.type === "load")
          return { ok: true, rows: structuredClone(rows) };
        return { ok: true, colors: [], labels: {}, collections: [], memberships: [] };
      },
    },
  };
  Object.defineProperty(w.navigator, "clipboard", {
    value: { writeText: async (text) => void written.push(text) },
    configurable: true,
  });
  try {
    w.eval(sidebar);
    await new Promise((r) => setTimeout(r, 100));
    const groups = [...w.document.querySelectorAll(".colour-group")];
    assert.equal(groups.length, 2);
    const cards = [...w.document.querySelectorAll(".colour-group .highlight-card")];
    assert.equal(cards.length, 2);
    for (const card of cards) {
      assert.ok(card.querySelector(".card-copy"));
      assert.ok(card.querySelector(".menu-button"));
    }
    const second = cards.find((c) => c.textContent.includes("Second passage"));
    second.querySelector(".card-copy").click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(written, ["Second passage"]);
    assert.equal(second.querySelector(".card-copied").textContent, "Copied");
    // The menu opens with the usual actions.
    second.querySelector(".menu-button").click();
    assert.match(second.textContent, /Remove highlight/);
  } finally {
    w.close();
  }
});
