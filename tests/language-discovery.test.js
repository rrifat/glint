import test from "node:test";
import assert from "node:assert/strict";
import { prepareDiscovery, discoveryCandidates, addDiscoveredEntries } from "../src/language-discovery.js";
import { buildLearningSheet } from "../src/learning-data.js";
import { learningChanges } from "../src/learning-service.js";
import { createBackup, validateBackup } from "../src/transfer.js";
const row = { id: "discovery", conversation: "web:https://example.com/", provider: "web", scope: "page", messageId: null, url: "https://example.com/", title: "Conversation", color: "green", note: "Original note", createdAt: 1,
  anchor: { exact: "catch up = meet and talk.\nI'm flat out, but I'll give it a go.", prefix: "", suffix: "", start: 0, end: 59 },
  context: { after: "কাজের চাপে ব্যস্ত, তবু চেষ্টা করবে।", capturedAt: 1, method: "generic", status: "partial", truncated: [] },
};
row.anchor.end = row.anchor.exact.length;
test("discovery uses bounded bilingual context, copies exact whole chunks and keeps occurrence-specific source sentences", () => {
  const prepared = prepareDiscovery({ ...row, anchor: { exact: "We can catch up after work. Next week we can catch up over lunch." }, context: { before: "😀".repeat(200), after: "ক".repeat(350) } });
  assert.equal(prepared.context.before.length, 300); assert.equal(prepared.context.after.length, 300);
  const candidates = discoveryCandidates(prepared, { chunks: ["catch up", "after work"] });
  assert.equal(candidates.filter(c => c.expression === "catch up").length, 2);
  assert.equal(candidates[0].sentence, "We can catch up after work.");
  assert.equal(candidates[2].sentence, "Next week we can catch up over lunch.");
  for (const candidate of candidates) assert.equal(prepared.quote.slice(candidate.start, candidate.end), candidate.expression);
  assert.deepEqual(discoveryCandidates(prepared, { chunks: [] }), []);
  assert.throws(() => prepareDiscovery({ anchor: { exact: "x".repeat(1201) } }), /shorter passage/);
  assert.throws(() => prepareDiscovery({ anchor: { exact: "বাংলা লেখা" } }), /no readable English/);
});
test("invalid lists, rewritten phrases, function words, fragments and excessive occurrences are rejected as a whole", () => {
  const source = prepareDiscovery(row);
  for (const result of [{ chunks: ["flat out", "go for it"] }, { chunks: ["the"] }, { chunks: ["out", "out"] }, { chunks: ["talks"] }, { chunks: ["give it a go"], meaning: "try" }, { chunks: ["কথা"] }, { chunks: ["flat out\n"] }, { chunks: Array(7).fill("flat out") }])
    assert.throws(() => discoveryCandidates(source, result));
  assert.throws(() => discoveryCandidates(prepareDiscovery({ anchor: { exact: "working really hard" } }), { chunks: ["work"] }), /whole words/);
  assert.throws(() => discoveryCandidates(prepareDiscovery({ anchor: { exact: "catch up. ".repeat(13) } }), { chunks: ["catch up"] }), /too many source/);
});
test("selected discoveries add without replacing edits/cards and survive existing backup and revision-checked saving", async () => {
  const existing = await buildLearningSheet(row);
  existing.entries[0].notes = "Keep this personal note";
  const oldIds = [existing.entries[0].id, existing.entries[0].card.id];
  const candidates = discoveryCandidates(prepareDiscovery(row), { chunks: ["catch up", "flat out", "give it a go"] });
  const result = await addDiscoveredEntries(row, existing, candidates, "Qwen3-0.6B Q8_0 / discovery-v1");
  assert.equal(result.added, 2); assert.equal(result.sheet.entries.length, 3);
  assert.deepEqual([result.sheet.entries[0].id, result.sheet.entries[0].card.id], oldIds);
  assert.equal(result.sheet.entries[0].notes, "Keep this personal note");
  assert.equal(existing.entries.length, 1);
  assert.equal(result.sheet.entries[1].englishMeaning, "");
  assert.equal(result.sheet.entries[1].example, "");
  assert.equal(result.sheet.entries[1].card.enabled, false);
  assert.equal(result.sheet.entries[1].provenance.expression.model, "Qwen3-0.6B Q8_0 / discovery-v1");
  const key = `annotations:${row.conversation}`, saved = { ...row, learningSheet: existing };
  const storage = { get: async () => ({ [key]: [saved] }) };
  const changes = await learningChanges(storage, { conversation: row.conversation, highlightId: row.id, sourceRevision: result.sheet.sourceRevision, sheetRevision: JSON.stringify(existing), sheet: result.sheet });
  assert.deepEqual(changes[key][0].anchor, row.anchor); assert.equal(changes[key][0].note, row.note);
  const backup = createBackup(changes);
  assert.equal(backup.version, 6);
  assert.equal(validateBackup(backup)[0].learningSheet.entries[2].expression, "give it a go");
  await assert.rejects(addDiscoveredEntries({ ...row, note: "Changed" }, existing, candidates, "model"), /Rebuild/);
});
