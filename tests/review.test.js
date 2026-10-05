import test from "node:test";
import assert from "node:assert/strict";
import {
  reviewSchedule,
  REVIEW_EVENTS_KEY,
  sourceRevision,
} from "../src/review-data.js";
import { reviewChanges } from "../src/review-service.js";
import {
  createBackup,
  importChanges,
  validateBackup,
} from "../src/transfer.js";
import { recoveryCopies } from "../src/recovery.js";
const conversation = "web:https://example.com/";
const row = {
  id: "h",
  conversation,
  provider: "web",
  scope: "page",
  url: "https://example.com/",
  title: "Example",
  createdAt: 1,
  note: "Note",
  color: "yellow",
  messageId: null,
  anchor: { exact: "Saved text", prefix: "", suffix: "", start: 0, end: 10 },
  review: {
    enabled: true,
    enabledAt: 100,
    updatedAt: 100,
    question: "What was saved?",
    answer: "Saved text",
  },
};
const event = (id, at, action) => ({
  id,
  at,
  action,
  conversation,
  highlightId: "h",
});
test("review scheduling is deterministic across concurrent ordering and duplicate delivery", () => {
  const one = event("a", 1000, "remembered"),
    two = event("b", 1000, "again");
  assert.deepEqual(
    reviewSchedule(row, [one, two, one]),
    reviewSchedule(row, [two, one]),
  );
  assert.deepEqual(reviewSchedule(row, [one, two]), {
    stage: 0,
    due: 1000,
    lastReviewed: 1000,
  });
  assert.equal(reviewSchedule(row, [one]).due, 1000 + 86400000);
  assert.equal(
    reviewSchedule(row, [one, event("c", 2000, "remembered")]).due,
    2000 + 3 * 86400000,
  );
  assert.equal(
    reviewSchedule({ ...row, review: { ...row.review, enabledAt: 3000 } }, [
      one,
    ]).due,
    3000,
  );
});
test("review writes reject stale material and replay without a second event", async () => {
  const key = `annotations:${conversation}`,
    data = { [key]: [structuredClone(row)] };
  const storage = { get: async (key) => structuredClone({ [key]: data[key] }) };
  const request = {
    action: "event",
    conversation,
    highlightId: "h",
    eventId: "event",
    at: 1000,
    result: "remembered",
    sourceRevision: await sourceRevision(row),
    reviewRevision: JSON.stringify(row.review),
  };
  const changes = await reviewChanges(storage, request, 1000);
  Object.assign(data, changes);
  assert.equal(data[REVIEW_EVENTS_KEY].length, 1);
  assert.deepEqual(await reviewChanges(storage, request, 1001), {});
  data[key][0].note = "Changed";
  await assert.rejects(
    reviewChanges(storage, { ...request, eventId: "new" }, 1001),
    /material changed/,
  );
});
test("format 5 preserves review and immutable events, rejects orphan/conflicting events, and recovery stays opt-in", async () => {
  const key = `annotations:${conversation}`,
    data = {
      [key]: [row],
      [REVIEW_EVENTS_KEY]: [event("first", 1000, "remembered")],
    };
  const backup = createBackup(data);
  assert.equal(backup.version, 5);
  assert.equal(validateBackup(backup)[0].review.question, row.review.question);
  const imported = await importChanges(backup, async () => ({}));
  assert.deepEqual(
    imported.changes[REVIEW_EVENTS_KEY],
    data[REVIEW_EVENTS_KEY],
  );
  assert.deepEqual(
    (await importChanges(backup, async () => imported.changes)).changes,
    {},
  );
  await assert.rejects(
    importChanges(
      {
        ...backup,
        reviewEvents: [{ ...backup.reviewEvents[0], highlightId: "missing" }],
      },
      async () => assert.fail("read before validation"),
    ),
    /missing/,
  );
  await assert.rejects(
    importChanges(backup, async () => ({
      ...data,
      [REVIEW_EVENTS_KEY]: [event("first", 2000, "again")],
    })),
    /Conflicting/,
  );
  const copies = recoveryCopies([row], [], {
    conversation: "web:https://new.example/",
    provider: "web",
    url: "https://new.example/",
    title: "Copy",
  });
  assert.equal(copies.rows[0].review, undefined);
});
