import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  prepareLearningExchange,
  readLearningResponse,
  checkExchangeState,
} from "../src/learning-exchange.js";
import { buildLearningSheet } from "../src/learning-data.js";
globalThis.crypto ??= webcrypto;
const row = {
  id: "highlight",
  conversation: "web:private",
  url: "https://private.example/sensitive",
  note: "Private diary note",
  anchor: {
    exact:
      "turned down = rejected an offer\nShe turned down the music. Let's play it by ear.",
  },
  context: {
    heading: "Useful expressions",
    before: "ব্যাখ্যা",
    after: "The baby was sleeping, so she reduced the volume.",
  },
};
const item = (expression, extra = {}) => ({
  entryId: "",
  expression,
  occurrence: 0,
  englishMeaning: "a meaning",
  banglaMeaning: "",
  example: "",
  notes: "",
  ...extra,
});
const response = (receipt, entries) =>
  JSON.stringify({
    version: 1,
    requestId: receipt.requestId,
    sourceRevision: receipt.sourceRevision,
    sheetRevision: receipt.sheetRevision,
    entries,
  });
test("learning exchange includes one source/context and all entries, omits private notes/URLs, binds requests to source and sheet", async () => {
  const sheet = await buildLearningSheet(row);
  const { receipt, prompt } = await prepareLearningExchange(
    row,
    sheet,
    "Natural daily usage",
  );
  assert.ok(prompt.includes(row.anchor.exact.replaceAll("\n", "\\n")));
  assert.match(prompt, /ব্যাখ্যা/);
  assert.ok(prompt.includes(sheet.entries[0].id));
  assert.ok(!prompt.includes(row.note));
  assert.ok(!prompt.includes(row.url));
  await checkExchangeState(receipt, row, sheet);
  await assert.rejects(
    checkExchangeState(receipt, { ...row, note: "Edited" }, sheet),
    /changed/,
  );
  const edited = structuredClone(sheet);
  edited.entries[0].notes = "My edit";
  await assert.rejects(checkExchangeState(receipt, row, edited), /changed/);
  const reordered = Object.fromEntries(Object.entries(sheet).reverse());
  await checkExchangeState(receipt, row, reordered);
  const reopened = await prepareLearningExchange(row, reordered, "", receipt);
  assert.equal(reopened.prompt, prompt);
});
test("batch response preserves existing IDs and cards, binds repeated new expressions to the selected occurrence and marks unverified provenance", async () => {
  const sheet = await buildLearningSheet(row),
    original = structuredClone(sheet);
  sheet.entries[0].notes = "Keep my note";
  sheet.entries[0].card.enabled = true;
  const { receipt } = await prepareLearningExchange(row, sheet);
  const proposed = readLearningResponse(
    response(receipt, [
      item("turned down", {
        entryId: sheet.entries[0].id,
        englishMeaning: "refused an offer",
        example: "She turned down the offer.",
      }),
      item("turned down", {
        occurrence: 1,
        englishMeaning: "reduced the volume",
        example: "She turned down the radio.",
        banglaMeaning: "আওয়াজ কমিয়েছে",
      }),
      item("play it by ear", {
        englishMeaning: "decide as the situation develops",
        example: "We can play it by ear.",
      }),
    ]),
    receipt,
    row,
    sheet,
    "A model I chose",
  );
  assert.equal(proposed.length, 3);
  assert.equal(proposed[0].entry.id, sheet.entries[0].id);
  assert.equal(proposed[0].entry.card.id, original.entries[0].card.id);
  assert.equal(proposed[0].entry.card.enabled, true);
  assert.equal(proposed[0].entry.notes, "Keep my note");
  assert.equal(
    proposed[1].entry.source.start,
    row.anchor.exact.indexOf("turned down", 1),
  );
  assert.equal(proposed[1].entry.card.enabled, false);
  assert.equal(
    proposed[1].entry.provenance.englishMeaning.model,
    "External AI (unverified): A model I chose",
  );
  assert.equal(proposed[1].entry.provenance.expression.kind, "model");
  assert.deepEqual(
    sheet.entries[0].englishMeaning,
    original.entries[0].englishMeaning,
  );
});
test("invalid, mismatched, invented, duplicated and oversized assistant responses fail atomically", async () => {
  const sheet = await buildLearningSheet(row),
    { receipt } = await prepareLearningExchange(row, sheet);
  const original = structuredClone(sheet);
  const read = (entries) =>
    readLearningResponse(response(receipt, entries), receipt, row, sheet);
  assert.throws(
    () => read([item("play it by ear"), item("invented idiom")]),
    /not copied/,
  );
  assert.throws(
    () => read([item("play it by ear"), item("play it by ear")]),
    /repeats/,
  );
  assert.throws(() => read([item("turned down")]), /existing entry ID/);
  assert.throws(
    () => read([item("turned", { entryId: sheet.entries[0].id })]),
    /changed an existing/,
  );
  assert.throws(
    () => read([item("play it by ear", { entryId: "unknown" })]),
    /unknown ID/,
  );
  assert.throws(
    () => read([item("play it by ear", { occurrence: 1 })]),
    /no matching/,
  );
  assert.throws(
    () => read([item("play it by ear", { englishMeaning: "x".repeat(2001) })]),
    /invalid entry/,
  );
  assert.throws(
    () => read([item("play it by ear", { enabled: true })]),
    /invalid entry/,
  );
  const wrong = JSON.parse(response(receipt, []));
  wrong.requestId = crypto.randomUUID();
  assert.throws(
    () => readLearningResponse(JSON.stringify(wrong), receipt, row, sheet),
    /does not match/,
  );
  assert.throws(
    () => readLearningResponse("x".repeat(128 * 1024 + 1), receipt, row, sheet),
    /128 KiB/,
  );
  assert.throws(
    () =>
      readLearningResponse(
        "Ordinary explanation without a study-sheet result",
        receipt,
        row,
        sheet,
      ),
    /No Glint study-sheet result/,
  );
  assert.equal(
    readLearningResponse(
      "```json\n" + response(receipt, []) + "\n```",
      receipt,
      row,
      sheet,
    ).length,
    0,
  );
  assert.deepEqual(sheet, original);
});

test("assistant prose, code-copy labels and Markdown fences preserve exact JSON fields", async () => {
  const sheet = await buildLearningSheet(row), { receipt } = await prepareLearningExchange(row, sheet);
  const notes = 'Keep {braces}, [brackets], "quotes", a \\slash and\na new line unchanged.';
  const payload = response(receipt, [item("play it by ear", { notes, banglaMeaning: "পরিস্থিতি অনুযায়ী ঠিক করা" })]);
  for (const reply of [
    "Here is your result:\n" + payload + "\nHope this helps.",
    "json\nCopy code\n" + payload,
    "Here is [your sheet](https://example.com):\n" + payload,
    "Here you go:\r\n  ```JSON\r\n" + payload + "\r\n  ```\r\nAll done.",
    "Result:\n~~~~json\n" + payload + "\n~~~~\nCheck the suggestions.",
  ]) {
    const proposals = readLearningResponse(reply, receipt, row, sheet);
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].entry.expression, "play it by ear");
    assert.equal(proposals[0].entry.notes, notes);
    assert.equal(proposals[0].entry.banglaMeaning, "পরিস্থিতি অনুযায়ী ঠিক করা");
    assert.equal(proposals[0].entry.card.enabled, false);
  }
});

test("separate matching envelopes combine in order with every entry and request validated", async () => {
  const sheet = await buildLearningSheet(row), original = structuredClone(sheet);
  const { receipt } = await prepareLearningExchange(row, sheet);
  const first = response(receipt, [item("turned down", { entryId: sheet.entries[0].id, englishMeaning: "refused an offer" })]);
  const second = response(receipt, [item("play it by ear", { englishMeaning: "decide as the situation develops" })]);
  for (const reply of [
    first + "\n" + second,
    "Existing expression:\n```json\n" + first + "\n```\nNew expression:\n```json\n" + second + "\n```\nDone.",
    `[${first},${second}]`,
    `Here is the sheet:\n[${first},${second}]\nAll done.`,
  ]) {
    const proposals = readLearningResponse(reply, receipt, row, sheet);
    assert.equal(proposals.length, 2);
    assert.equal(proposals[0].existingId, sheet.entries[0].id);
    assert.equal(proposals[0].entry.card.id, sheet.entries[0].card.id);
    assert.equal(proposals[1].entry.expression, "play it by ear");
    assert.equal(proposals[1].entry.card.enabled, false);
  }
  assert.deepEqual(sheet, original);
  const wrong = JSON.parse(second);
  for (const key of ["requestId", "sourceRevision", "sheetRevision"])
    assert.throws(() => readLearningResponse(first + "\n" + JSON.stringify({ ...wrong, [key]: "wrong" }), receipt, row, sheet), /does not match/);
  assert.throws(() => readLearningResponse(second + "\n" + second, receipt, row, sheet), /repeats/);
  assert.throws(() => readLearningResponse(first + '\n{"entries":[]}', receipt, row, sheet), /does not match/);
  assert.deepEqual(sheet, original);
});

test("truncated or invalid sibling blocks are rejected rather than partially imported or repaired", async () => {
  const sheet = await buildLearningSheet(row), original = structuredClone(sheet);
  const { receipt } = await prepareLearningExchange(row, sheet);
  const valid = response(receipt, [item("play it by ear")]);
  for (const reply of [
    valid + '\n{"unfinished":',
    "```json\n" + valid,
    "Some prose:\n[" + valid,
    valid + "\n```json\n" + valid,
  ]) assert.throws(() => readLearningResponse(reply, receipt, row, sheet), /cut off/);
  for (const reply of [
    valid + '\n{"bad":true,}',
    "```json\n" + valid + "\n```\n```json\n{bad}\n```",
    "Here is the result:\n" + valid.replace('"entries":', '"entries"='),
    valid + "}",
  ]) assert.throws(() => readLearningResponse(reply, receipt, row, sheet), /invalid JSON/);
  assert.deepEqual(sheet, original);
});

test("copied requests and unbound entry lists give errors instead of borrowing the current request metadata", async () => {
  const sheet = await buildLearningSheet(row), { receipt, prompt } = await prepareLearningExchange(row, sheet);
  const request = prompt.split("SOURCE JSON:\n")[1];
  for (const pasted of [prompt, request, "You asked for this:\n```json\n" + request + "\n```"])
    assert.throws(() => readLearningResponse(pasted, receipt, row, sheet), /Glint's request, not the assistant's reply/);
  for (const pasted of [JSON.stringify([item("play it by ear")]), '```json\n' + JSON.stringify(item("play it by ear")) + '\n```'])
    assert.throws(() => readLearningResponse(pasted, receipt, row, sheet), /does not match/);
});

test("combined assistant results keep the existing byte, block and entry bounds", async () => {
  const sheet = await buildLearningSheet(row), { receipt } = await prepareLearningExchange(row, sheet);
  assert.throws(() => readLearningResponse(Array.from({ length: 33 }, () => response(receipt, [])).join("\n"), receipt, row, sheet), /too many result blocks/);
  const many = response(receipt, Array.from({ length: 32 }, () => item("play it by ear")));
  assert.throws(() => readLearningResponse(many + "\n" + response(receipt, [item("play it by ear")]), receipt, row, sheet), /more than 32 entries/);
  assert.throws(() => readLearningResponse("Intro " + "x".repeat(128 * 1024) + response(receipt, []), receipt, row, sheet), /128 KiB/);
});
