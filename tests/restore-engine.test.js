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

// RMIT's project finder (an embedded Caspio app) shows every project at the
// same URL, so all its highlights share one page identity. Projects share the
// platform name and much of the text around it.
const project = ({ title, leader, extra = "", codes }) =>
  `<section><h2>${title}</h2><p><b>Project Team/Leader:</b> ${leader}</p>${extra}` +
  `<p><b>Enabling Capability Platform</b> <span>Sustainable Technologies and Systems Platform</span></p>` +
  `<p><b>FoR Code(s):</b> ${codes}</p></section>`;
const solar = {
  title: "Distributed trust AI for solar energy sustainability",
  leader: "Fengling Han, Feng Xia",
  extra: "<p><b>Funded Project:</b> Yes</p>",
  codes: "400804 Electrical energy storage 50% 460803 Collaborative and social computing 30%",
};
const privacy = {
  title: "Privacy-Preserving Machine Learning",
  leader: "Fengling Han, Huo Chong Ling (RMIT Vietnam)",
  codes: "460403 Data security and protection 330204 Building information modelling",
};
// Same leaders and funding line as solar, so the text before the platform name
// is identical; only the title and codes differ.
const twin = {
  ...solar,
  title: "Federated energy forecasting for microgrids",
  codes: "400803 Electrical energy generation 40% 460207 Modelling and simulation 60%",
};

test("page highlights restore only in their own project at a shared URL, tolerating an edit on one side", async () => {
  const { captureContext } = await import("../src/context-capture.js");
  const h = makeEngine(project(solar));
  try {
    const phrase = h.doc.querySelector("span");
    const range = rangeOver(phrase);
    const anchor = h.engine.captureAnchor(h.doc.body, range);
    const context = captureContext({ root: h.doc.body, range, scope: "page", exclude: "" });
    assert.equal(context.heading, solar.title);
    const row = { id: "solar", scope: "page", color: "yellow", anchor, context };
    h.state.annotations = [row];
    const show = (...projects) => {
      h.doc.body.innerHTML = projects.map(project).join("");
      h.engine.restore(h.doc.body);
      const range = h.state.ranges.get("solar");
      return range ? range.startContainer.parentElement.closest("section").querySelector("h2").textContent : null;
    };

    assert.equal(show(privacy), null, "a different project is never highlighted");
    assert.equal(show(solar), solar.title, "the original project is highlighted");
    assert.equal(show(privacy, solar), solar.title, "the right project among several");
    // RMIT later added a closing date just before the platform line.
    const edited = { ...solar, extra: solar.extra + "<p><b>Closing date:</b> 28/02/2030</p>" };
    assert.equal(show(edited), solar.title, "an edit on one side keeps the highlight");
    assert.equal(show(twin), null, "identical text before it, but a different project");
    assert.equal(show(twin, solar), solar.title);
    assert.equal(show(solar, solar), null, "two identical copies are ambiguous");

    // Older highlights without a saved heading need both sides to match.
    row.context = undefined;
    assert.equal(show(edited), null);
    assert.equal(show(solar), solar.title);
  } finally {
    h.close();
  }
});
