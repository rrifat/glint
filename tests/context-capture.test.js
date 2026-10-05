import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { captureContext } from "../src/context-capture.js";
import { validateContext } from "../src/organisation-data.js";
function capture(markup, options = {}) {
  const dom = new JSDOM(markup);
  const root = dom.window.document.querySelector("main");
  const range = dom.window.document.createRange();
  range.selectNodeContents(root.querySelector("#quote"));
  const result = captureContext({ root, range, scope: "page", ...options });
  dom.window.close();
  return result;
}
test("context captures neighbouring paragraphs and heading, excluding hidden and editable content", () => {
  const result = capture(
    '<main><h2>Heading</h2><p>Before</p><p hidden>Secret</p><p id="quote">Exact quote</p><p contenteditable="true">Draft</p><p style="display:none">Hidden</p><p>After</p></main>',
  );
  assert.equal(result.before, "Before");
  assert.equal(result.after, "After");
  assert.equal(result.heading, "Heading");
  assert.equal(result.status, "complete");
  validateContext(result);
});
test("context stays in source scope and bounds Unicode without splitting characters", () => {
  const result = capture(
    `<main><p>${"😀".repeat(1100)}</p><p id="quote">Quote</p></main>`,
    { scope: "document", source: { name: "report.md" }, provider: "chatgpt" },
  );
  assert.equal(Array.from(result.before).length, 1000);
  assert.deepEqual(result.truncated, ["before"]);
  assert.equal(result.location, "report.md");
  assert.equal(result.status, "partial");
  assert.equal(result.method, "document");
  validateContext(result);
});
test("document context remains readable inside a provider side panel", () => {
  const result = capture(
    '<aside><main><p>Before</p><p id="quote">Quote</p><p>After</p></main></aside>',
    { scope: "document", source: { name: "notes.md" }, provider: "chatgpt" },
  );
  assert.equal(result.before, "Before");
  assert.equal(result.after, "After");
  assert.equal(result.location, "notes.md");
  assert.equal(result.status, "complete");
});
test("missing context remains usable and never invents a related question", () => {
  const result = capture('<main><p id="quote">Quote</p></main>', {
    provider: "chatgpt",
    scope: "message",
  });
  assert.equal(result.status, "missing");
  assert.equal(result.question, undefined);
  validateContext(result);
});
test("anonymous provider scope cannot borrow surrounding messages", () => {
  const result = capture(
    '<main><p>Other user message</p><p id="quote">Quote</p><p>Other answer</p></main>',
    { provider: "chatgpt", scope: "conversation" },
  );
  assert.equal(result.status, "missing");
  assert.equal(result.before, undefined);
});
test("snapshot failure cannot prevent capture", () => {
  const result = captureContext({ root: null, range: null, scope: "page" });
  assert.equal(result.status, "missing");
  validateContext(result);
});
