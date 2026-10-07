import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLearningSheet,
  validateLearningSheet,
  mergeLearningProposals,
  copyLearningSheet,
  learningMarkdown,
} from "../src/learning-data.js";
import { learningChanges } from "../src/learning-service.js";
import {
  sourceRevision,
  reviewSchedule,
  reviewCards,
  REVIEW_EVENTS_KEY,
} from "../src/review-data.js";
import { reviewChanges } from "../src/review-service.js";
import {
  createBackup,
  validateBackup,
  importChanges,
} from "../src/transfer.js";
import { recoveryCopies } from "../src/recovery.js";
export const quote =
  "What remains to be done?= আর কী কী করা বাকি?get a feature working=feature-টাকে কার্যকরভাবে চালু করাa lightweight model= কম resource ব্যবহার করা ছোট model";
export const row = {
  id: "bank",
  conversation: "web:https://example.com/",
  provider: "web",
  scope: "page",
  messageId: null,
  url: "https://example.com/",
  title: "Expression bank",
  createdAt: 1,
  note: "Saved note",
  color: "green",
  anchor: { exact: quote, start: 0, end: quote.length, prefix: "", suffix: "" },
  context: {
    before: "The main issues are grammar and lexical retrieval.",
    after: "manage to do something= শেষ পর্যন্ত কোনো কাজ করতে সক্ষম হওয়া",
    heading: "Expression bank",
    capturedAt: 1,
    status: "complete",
    method: "generic",
    truncated: [],
  },
  review: {
    enabled: true,
    enabledAt: 1,
    updatedAt: 1,
    question: "Legacy question",
    answer: "Legacy answer",
  },
};
const store = (initial) => {
  const data = structuredClone(initial);
  return {
    data,
    get: async (keys) =>
      structuredClone(
        Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).map((k) => [k, data[k]]),
        ),
      ),
  };
};
test("supplied flattened bank builds three whole expressions, source meanings, and independent opt-in cards", async () => {
  const sheet = await buildLearningSheet(row, 1000);
  assert.deepEqual(
    sheet.entries.map((e) => e.expression),
    [
      "What remains to be done?",
      "get a feature working",
      "a lightweight model",
    ],
  );
  assert.equal(new Set(sheet.entries.map((e) => e.card.id)).size, 3);
  for (const e of sheet.entries) {
    assert.equal(e.card.enabled, false);
    assert.equal(e.card.answer, e.expression);
    assert.match(e.card.question, /Which English expression/);
    assert.equal(e.provenance.banglaMeaning.kind, "source");
    assert.equal(e.example, "");
    assert.equal(e.notes, "");
    assert.equal(
      row.anchor.exact.slice(e.source.start, e.source.end),
      e.expression,
    );
  }
  assert.match(learningMarkdown(row, sheet), /Not filled/);
  sheet.entries[0].notes = "Optional usage note";
  const filtered = learningMarkdown(row, sheet, {
    notes: false,
    context: false,
  });
  assert.doesNotMatch(
    filtered,
    /Optional usage note|The main issues are grammar/,
  );
  const repeated = {
    ...row,
    anchor: {
      ...row.anchor,
      exact: "flat out = খুব ব্যস্ত\nflat out = পুরো গতিতে",
    },
  };
  const duplicate = await buildLearningSheet(repeated);
  assert.equal(duplicate.entries.length, 2);
  assert.notEqual(
    duplicate.entries[0].source.start,
    duplicate.entries[1].source.start,
  );
  duplicate.entries[0].notes = "My edit";
  assert.deepEqual(
    mergeLearningProposals(duplicate, await buildLearningSheet(repeated)).map(
      (p) => p.existingId,
    ),
    duplicate.entries.map((e) => e.id),
  );
  assert.equal(duplicate.entries[0].notes, "My edit");
});
test("study save is revision checked, preserves original and legacy fields, and cards schedule independently", async () => {
  const key = `annotations:${row.conversation}`,
    storage = store({ [key]: [row] }),
    sheet = await buildLearningSheet(row, 1000);
  for (const entry of sheet.entries) entry.card.enabled = true;
  const request = {
    conversation: row.conversation,
    highlightId: row.id,
    sourceRevision: await sourceRevision(row),
    sheetRevision: "null",
    sheet,
  };
  Object.assign(storage.data, await learningChanges(storage, request));
  const saved = storage.data[key][0];
  assert.deepEqual(saved.anchor, row.anchor);
  assert.deepEqual(saved.context, row.context);
  assert.deepEqual(saved.review, row.review);
  assert.equal(reviewCards(saved).length, 4);
  const card = sheet.entries[0].card;
  const changes = await reviewChanges(
    storage,
    {
      action: "event",
      conversation: row.conversation,
      highlightId: row.id,
      cardId: card.id,
      reviewRevision: JSON.stringify(card),
      sourceRevision: await sourceRevision(row),
      eventId: "first",
      at: 1500,
      result: "remembered",
    },
    1500,
  );
  const events = changes[REVIEW_EVENTS_KEY];
  assert.equal(reviewSchedule(saved, events, card.id).due, 1500 + 86400000);
  assert.equal(
    reviewSchedule(saved, events, sheet.entries[1].card.id).due,
    1000,
  );
  assert.equal(reviewSchedule(saved, events).due, 1);
  await assert.rejects(learningChanges(storage, request), /sheet changed/);
  storage.data[key][0].context.after = "Changed source";
  await assert.rejects(
    learningChanges(storage, {
      ...request,
      sheetRevision: JSON.stringify(sheet),
    }),
    /source or study sheet changed/,
  );
  assert.throws(
    () =>
      validateLearningSheet({
        ...sheet,
        entries: Array.from({ length: 33 }, () => sheet.entries[0]),
      }),
    /Invalid/,
  );
  const oversized = structuredClone(sheet);
  oversized.entries[0].notes = "x".repeat(2001);
  assert.throws(() => validateLearningSheet(oversized), /Invalid/);
  const large = { ...row, note: "x".repeat(100000) },
    largeStore = store({ [key]: [large] }),
    largeSheet = await buildLearningSheet(large);
  await assert.rejects(
    learningChanges(largeStore, {
      ...request,
      sourceRevision: await sourceRevision(large),
      sheetRevision: "null",
      sheet: largeSheet,
    }),
    /96 KiB/,
  );
  assert.equal(largeStore.data[key][0].learningSheet, undefined);
});
test("format 6 round-trips sheets/card history and recovery copies have new disabled cards with no history", async () => {
  const sheet = await buildLearningSheet(row, 1000),
    withSheet = { ...row, learningSheet: sheet },
    key = `annotations:${row.conversation}`;
  const event = {
    id: "card-event",
    conversation: row.conversation,
    highlightId: row.id,
    cardId: sheet.entries[0].card.id,
    at: 2000,
    action: "remembered",
  };
  const backup = createBackup({
    [key]: [withSheet],
    [REVIEW_EVENTS_KEY]: [event],
  });
  assert.equal(backup.version, 6);
  assert.deepEqual(validateBackup(backup)[0].learningSheet, sheet);
  const imported = await importChanges(backup, async () => ({}));
  assert.deepEqual(imported.changes[key][0].learningSheet, sheet);
  assert.deepEqual(imported.changes[REVIEW_EVENTS_KEY], [event]);
  assert.throws(() => validateBackup({ ...backup, version: 5 }), /invalid/i);
  assert.throws(
    () => validateBackup({ ...backup, annotations: [row], version: 5 }),
    /format 6/,
  );
  const copy = copyLearningSheet(sheet);
  assert.notEqual(copy.entries[0].card.id, sheet.entries[0].card.id);
  const recovered = recoveryCopies([withSheet], [], {
    conversation: "web:https://copy.example/",
    provider: "web",
    url: "https://copy.example/",
    title: "Copy",
  }).rows[0];
  assert.equal(recovered.learningSheet.entries.length, 3);
  assert.equal(recovered.learningSheet.entries[0].card.enabled, false);
  assert.notEqual(
    recovered.learningSheet.entries[0].card.id,
    sheet.entries[0].card.id,
  );
  const tooMany = {
    ...row,
    anchor: {
      ...row.anchor,
      exact: Array.from(
        { length: 33 },
        (_, i) => `expression ${i} = meaning ${i}`,
      ).join("\n"),
    },
  };
  await assert.rejects(buildLearningSheet(tooMany), /more than 32/);
  await assert.rejects(
    buildLearningSheet({
      ...row,
      anchor: { ...row.anchor, exact: "expression = " + "x".repeat(2001) },
    }),
    /exceeds/,
  );
});
