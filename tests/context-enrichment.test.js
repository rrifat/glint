import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import { webcrypto } from "node:crypto";
const code = (
  await build({
    stdin: {
      contents:
        'import { enrichContext } from "./src/context-enrichment.js"; globalThis.enrichContext=enrichContext;',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
test("context preview and confirmation preserve identities and refuse stale row, page or document data", async () => {
  const dom = new JSDOM("", { runScripts: "outside-only" }),
    w = dom.window;
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  const conversation = "web:https://example.com/",
    target = { tabId: 1, url: "https://example.com/", conversation };
  let row = {
      id: "h",
      conversation,
      anchor: { exact: "Saved" },
      note: "Keep",
      color: "yellow",
    },
    nonce = "one",
    url = target.url,
    writes = 0;
  let context = {
    capturedAt: 10,
    method: "generic",
    status: "partial",
    before: "Before",
    truncated: [],
  };
  w.browser = {
    runtime: { getURL: (path) => `moz-extension://test/${path}` },
    storage: {
      local: { get: async (key) => ({ [key]: [structuredClone(row)] }) },
    },
    tabs: {
      get: async () => ({ url }),
      sendMessage: async () => ({
        ok: true,
        document: nonce,
        context: structuredClone(context),
      }),
    },
  };
  w.eval(code);
  const sender = { url: "moz-extension://test/sidebar.html?popup" },
    commit = async (changes) => {
      writes++;
      row = changes[`annotations:${conversation}`][0];
    };
  const request = { type: "context-preview", id: "h", target };
  try {
    const preview = await w.enrichContext(request, sender, commit);
    assert.equal(writes, 0);
    await assert.rejects(
      w.enrichContext(request, { url: "https://foreign/" }, commit),
      /Glint/,
    );
    nonce = "two";
    await assert.rejects(
      w.enrichContext(
        { ...request, type: "context-confirm", stamp: preview.stamp },
        sender,
        commit,
      ),
      /changed/,
    );
    assert.equal(writes, 0);
    nonce = "one";
    row.note = "Changed note";
    await assert.rejects(
      w.enrichContext(
        { ...request, type: "context-confirm", stamp: preview.stamp },
        sender,
        commit,
      ),
      /changed/,
    );
    const fresh = await w.enrichContext(request, sender, commit);
    context.capturedAt = 20;
    await w.enrichContext(
      { ...request, type: "context-confirm", stamp: fresh.stamp },
      sender,
      commit,
    );
    assert.equal(writes, 1);
    assert.equal(row.id, "h");
    assert.equal(row.note, "Changed note");
    assert.equal(row.context.before, "Before");
    url = "https://elsewhere/";
    await assert.rejects(w.enrichContext(request, sender, commit), /changed/);
  } finally {
    w.close();
  }
});
