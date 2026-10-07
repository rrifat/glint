import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto } from "node:crypto";
import {
  LEGACY_RECALL_MODEL,
  RECALL_MODELS,
  recallSourceRevision,
} from "../src/recall-proposals.js";
const code = (
  await build({
    stdin: {
      contents:
        'import { makeReview } from "./src/review-ui.js"; globalThis.makeReview=makeReview;',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
const settle = () => new Promise((r) => setTimeout(r, 30));
test("review asks before reveal, saves one action, and practice skip leaves the schedule unchanged", async () => {
  const dom = new JSDOM("<body></body>", {
      runScripts: "outside-only",
      url: "https://extension.example/",
    }),
    w = dom.window;
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  const conversation = "web:https://example.com/",
    row = {
      id: "h",
      conversation,
      createdAt: 1,
      title: "Test source",
      url: "https://example.com/",
      anchor: { exact: "The exact original passage" },
      note: "",
      review: {
        enabled: true,
        enabledAt: 1,
        updatedAt: 1,
        question: "What should you remember?",
        answer: "My answer",
      },
    };
  row.review.generated = {
    model: LEGACY_RECALL_MODEL,
    sourceRevision: await recallSourceRevision(row, LEGACY_RECALL_MODEL),
    at: 1,
  };
  const data = {
    "highlight-library-v1": [{ conversation, updatedAt: 1 }],
    [`annotations:${conversation}`]: [row],
    "glint-review-events-v1": [],
  };
  let saves = 0;
  w.browser = {
    storage: {
      local: {
        get: async (keys) =>
          structuredClone(
            Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map((k) => [k, data[k]]),
            ),
          ),
      },
    },
    runtime: {
      sendMessage: async (msg) => {
        if (msg.type === "background-features")
          return { ok: true, capabilities: { review: 1 } };
        saves++;
        data["glint-review-events-v1"].push({
          id: msg.eventId,
          conversation,
          highlightId: "h",
          at: msg.at,
          action: msg.result,
        });
        return { ok: true };
      },
    },
  };
  try {
    w.eval(code);
    const review = w.makeReview({ showError: assert.fail, jump() {} });
    w.document.body.append(review.node);
    review.show(true);
    await settle();
    const button = (text) =>
      [...review.node.querySelectorAll("button")].find(
        (b) => b.textContent === text,
      );
    button("Review up to 5 due highlights").click();
    await settle();
    assert.match(
      review.node.querySelector(".recall-question").textContent,
      /remember/,
    );
    assert.ok(button("Remembered").closest("[hidden]"));
    button("Reveal passage and answer").click();
    await settle();
    assert.equal(button("Remembered").closest("[hidden]"), null);
    assert.doesNotMatch(review.node.textContent, /The source has changed/);
    button("Remembered").click();
    await settle();
    assert.equal(saves, 1);
    assert.match(review.node.textContent, /Next review/);
    row.review.generated.model = RECALL_MODELS["qwen2.5-0.5b-q8"].reviewModel;
    row.review.generated.sourceRevision = await recallSourceRevision(
      row,
      row.review.generated.model,
    );
    button("Practise enabled highlights").click();
    await settle();
    assert.doesNotMatch(review.node.textContent, /The source has changed/);
    button("Next without changing schedule").click();
    await settle();
    assert.equal(saves, 1);
    row.review.generated.model = "Qwen3-0.6B Q8_0 / expression-v1";
    row.context = { after: "কাউকে মন্তব্য দিয়ে উসকে দেওয়া" };
    row.review.generated.sourceRevision = await recallSourceRevision(
      row,
      row.review.generated.model,
    );
    button("Practise enabled highlights").click();
    await settle();
    assert.doesNotMatch(review.node.textContent, /The source has changed/);
    button("Next without changing schedule").click();
    await settle();
    row.context.after = "অন্য ব্যাখ্যা";
    button("Practise enabled highlights").click();
    await settle();
    assert.match(review.node.textContent, /The source has changed/);
  } finally {
    w.close();
  }
});
