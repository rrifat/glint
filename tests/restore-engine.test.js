import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRestoreEngine } from "../src/restore-engine.js";

class FakeHighlight {
  constructor(...ranges) {
    this.ranges = ranges;
  }
  get size() {
    return this.ranges.length;
  }
}

function makeAdapter(doc, overrides = {}) {
  return {
    name: "web",
    previewSelector: "",
    documentRoot: () => null,
    documentRoots: () => [],
    source: () => null,
    root: (node) =>
      node.parentElement?.closest("[data-message-id]") || doc.body,
    messageId: (root) => root?.getAttribute?.("data-message-id") ?? null,
    roots: () => [...doc.querySelectorAll("[data-message-id]")],
    ...overrides,
  };
}

function makeEngine(html, adapterOverrides = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: "https://example.com/",
  });
  const doc = dom.window.document;
  const highlights = new Map();
  const adapter = makeAdapter(doc, adapterOverrides);
  const state = {
    adapter,
    conversation: "web:page",
    annotations: [],
    byMessage: new Map(),
    ranges: new Map(),
    fallbackIds: new Set(),
    fallbackStatuses: new Map(),
    sourceStatuses: new Map(),
    recoveryStatuses: new Map(),
    supported: true,
    extensionActive: true,
    sendStatus() {},
  };
  const engine = createRestoreEngine(state, {
    document: doc,
    CSS: { highlights },
    Highlight: FakeHighlight,
  });
  return { dom, doc, state, engine, highlights, close: () => dom.window.close() };
}

function rangeOver(node) {
  const range = node.ownerDocument.createRange();
  range.selectNodeContents(node);
  return range;
}

test("register renders a valid message range as a named highlight and releases it", () => {
  const h = makeEngine("<div data-message-id='m1'>Hello world</div>");
  try {
    const message = h.doc.querySelector("[data-message-id]");
    const anchor = h.engine.captureAnchor(message, rangeOver(message));
    const row = { id: "a1", scope: "message", color: "yellow", anchor };
    h.state.annotations = [row];
    h.state.byMessage = new Map([["m1", [row]]]);
    h.state.ranges.set("a1", rangeOver(message));

    h.engine.register();
    const highlight = h.highlights.get("ph-yellow");
    assert.ok(highlight instanceof FakeHighlight);
    assert.equal(highlight.size, 1);

    h.state.annotations = [];
    h.engine.register();
    assert.equal(h.highlights.get("ph-yellow").size, 0);

    h.engine.releaseRendering();
    assert.equal(h.highlights.size, 0);
  } finally {
    h.close();
  }
});

test("restore resolves a saved anchor into a rebuilt message", () => {
  const h = makeEngine("<div data-message-id='m1'>Hello world</div>");
  try {
    const original = h.doc.querySelector("[data-message-id]");
    const anchor = h.engine.captureAnchor(original, rangeOver(original));
    const row = { id: "a1", scope: "message", color: "yellow", anchor };
    h.state.annotations = [row];
    h.state.byMessage = new Map([["m1", [row]]]);

    original.textContent = "Hello world once more";
    const rebuilt = h.doc.querySelector("[data-message-id]");
    h.engine.restore(rebuilt);
    const range = h.state.ranges.get("a1");
    assert.ok(range);
    assert.equal(range.toString(), "Hello world");
  } finally {
    h.close();
  }
});

test("linkSource matches a conversation quote and rejects ambiguous or missing text", () => {
  const h = makeEngine("A unique passage sits here.");
  try {
    const match = h.engine.linkSource({
      destination: "conversation",
      anchor: { exact: "unique passage" },
    });
    assert.equal(match.scope, "conversation");
    assert.equal(match.anchor.exact, "unique passage");
    assert.equal(match.source, undefined);

    const missing = h.engine.linkSource({
      destination: "conversation",
      anchor: { exact: "absent" },
    });
    assert.match(missing.reason, /not found/);
  } finally {
    h.close();
  }
});

test("linkSource reports ambiguity and an invalid destination", () => {
  const h = makeEngine("Repeat Repeat");
  try {
    const ambiguous = h.engine.linkSource({
      destination: "conversation",
      anchor: { exact: "Repeat" },
    });
    assert.match(ambiguous.reason, /more than once/);

    const invalid = h.engine.linkSource({
      destination: "elsewhere",
      anchor: { exact: "Repeat" },
    });
    assert.match(invalid.reason, /Choose a source/);
  } finally {
    h.close();
  }
});

test("linkSource binds to a unique open document source", () => {
  const panelHtml =
    "<section data-tab-id='chatgpt-file:abc'><div>Unique quote in file</div></section>";
  const h = makeEngine(panelHtml, {
    documentRoots: () => [...h.doc.querySelectorAll("[data-tab-id]")],
  });
  try {
    const panel = h.doc.querySelector("[data-tab-id]");
    h.state.adapter.source = (root) =>
      root === panel
        ? { kind: "file", key: "chatgpt-file:abc", name: "notes.md" }
        : null;
    const bound = h.engine.linkSource({
      destination: "document",
      anchor: { exact: "Unique quote" },
    });
    assert.equal(bound.scope, "document");
    assert.equal(bound.source.key, "chatgpt-file:abc");
    assert.equal(bound.anchor.exact, "Unique quote");

    h.state.adapter.documentRoots = () => [];
    const closed = h.engine.linkSource({
      destination: "document",
      anchor: { exact: "Unique quote" },
    });
    assert.match(closed.reason, /exactly one supported file preview/);
  } finally {
    h.close();
  }
});

test("previewRecovery reports a status per row", () => {
  const h = makeEngine("Some unique passage here.");
  try {
    const results = h.engine.previewRecovery([
      {
        id: "r1",
        anchor: { exact: "unique passage", prefix: "Some ", suffix: " here" },
      },
      { id: "r2", anchor: { exact: "absent" } },
    ]);
    assert.deepEqual(results, [
      { id: "r1", status: "matched", start: 5, end: 19 },
      { id: "r2", status: "missing" },
    ]);
  } finally {
    h.close();
  }
});

test("captureAnchor extracts exact text and surrounding context", () => {
  const h = makeEngine("");
  try {
    const div = h.doc.createElement("div");
    div.textContent = "The needle or take a jab at it phrase";
    h.doc.body.append(div);
    const needle = div.firstChild;
    const text = needle.data;
    const start = text.indexOf("needle");
    const end = start + "needle or take a jab at".length;
    const range = h.doc.createRange();
    range.setStart(needle, start);
    range.setEnd(needle, end);
    const anchor = h.engine.captureAnchor(div, range);
    assert.equal(anchor.exact, "needle or take a jab at");
    assert.equal(anchor.prefix, "The ");
  } finally {
    h.close();
  }
});
