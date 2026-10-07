export const REVIEW_EVENTS_KEY = "glint-review-events-v1";
export const REVIEW_BACKUP_KEY = "glint-before-review-v1";
const timestamp = (n) =>
  Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
const bounded = (s, limit) =>
  typeof s === "string" && Array.from(s).length <= limit;
const invalid = () => {
  throw new Error("Invalid review data. Nothing was changed.");
};
export function validateReview(value) {
  if (
    !value ||
    typeof value.enabled !== "boolean" ||
    !timestamp(value.enabledAt) ||
    !timestamp(value.updatedAt) ||
    !bounded(value.question, 2000) ||
    !bounded(value.answer, 2000)
  )
    invalid();
  const result = {
    enabled: value.enabled,
    enabledAt: value.enabledAt,
    updatedAt: value.updatedAt,
    question: value.question,
    answer: value.answer,
  };
  if (value.generated !== undefined) {
    const g = value.generated;
    if (
      !g ||
      !bounded(g.model, 200) ||
      !/^[a-f0-9]{64}$/.test(g.sourceRevision) ||
      !timestamp(g.generatedAt)
    )
      invalid();
    result.generated = {
      model: g.model,
      sourceRevision: g.sourceRevision,
      generatedAt: g.generatedAt,
    };
  }
  return result;
}
export function validateReviewEvent(event) {
  if (
    !event ||
    !bounded(event.id, 4096) ||
    !event.id ||
    !bounded(event.conversation, 4096) ||
    !event.conversation ||
    !bounded(event.highlightId, 4096) ||
    !event.highlightId ||
    (event.cardId !== undefined && (!bounded(event.cardId, 4096) || !event.cardId)) ||
    !timestamp(event.at) ||
    !["remembered", "again", "reset"].includes(event.action)
  )
    invalid();
  return {
    id: event.id,
    conversation: event.conversation,
    highlightId: event.highlightId,
    at: event.at,
    action: event.action,
    ...(event.cardId !== undefined ? { cardId: event.cardId } : {}),
  };
}
export function reviewMaterial(row, cardId) {
  return cardId === undefined ? row.review : row.learningSheet?.entries.find((e) => e.card.id === cardId)?.card;
}
export function reviewCards(row) {
  return [
    ...(row.review?.enabled ? [{ row, review: row.review }] : []),
    ...(row.learningSheet?.entries || []).filter((e) => e.card.enabled && e.card.question.trim()).map((entry) => ({ row, entry, cardId: entry.card.id, review: entry.card })),
  ];
}
export function reviewSchedule(row, events, cardId) {
  const review = reviewMaterial(row, cardId);
  let stage = 0,
    due = review?.enabledAt ?? 0,
    lastReviewed = 0;
  const intervals = [1, 3, 7, 14, 30];
  const unique = new Map(
    events
      .filter(
        (e) => e.conversation === row.conversation && e.highlightId === row.id && e.cardId === cardId,
      )
      .map((e) => [e.id, e]),
  );
  for (const event of [...unique.values()].sort(
    (a, b) => a.at - b.at || a.id.localeCompare(b.id),
  )) {
    if (event.at < (review?.enabledAt ?? 0)) continue;
    lastReviewed = event.at;
    if (event.action === "remembered") {
      due = Math.min(
        8640000000000000,
        event.at + intervals[Math.min(stage, 4)] * 86400000,
      );
      stage = Math.min(5, stage + 1);
    } else {
      stage = 0;
      due = event.at;
    }
  }
  return { stage, due, lastReviewed };
}
export async function sourceRevision(row) {
  const source = JSON.stringify([
    row.anchor.exact,
    row.context ?? null,
    row.note || "",
    row.url,
    row.source ?? null,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function ensureReviewMigration(storage) {
  const data = await storage.get(REVIEW_BACKUP_KEY);
  if (!data[REVIEW_BACKUP_KEY]) {
    const snapshot = Object.create(null);
    if (storage.getKeys) {
      for (const key of await storage.getKeys())
        if (key !== "glint-before-organisation-v1")
          Object.assign(snapshot, await storage.get(key));
    } else Object.assign(snapshot, await storage.get(null));
    delete snapshot["glint-before-organisation-v1"];
    await storage.set({
      [REVIEW_BACKUP_KEY]: {
        version: 1,
        createdAt: Date.now(),
        data: snapshot,
      },
    });
  }
}
