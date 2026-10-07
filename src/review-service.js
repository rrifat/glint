import {
  REVIEW_EVENTS_KEY,
  validateReview,
  validateReviewEvent,
  sourceRevision,
  reviewMaterial,
} from "./review-data.js";
import { keyFor } from "./storage.js";
export async function reviewChanges(storage, message, now = Date.now()) {
  if (
    typeof message.conversation !== "string" ||
    typeof message.highlightId !== "string"
  )
    throw new Error("Invalid review target.");
  const key = keyFor(message.conversation);
  const rows = (await storage.get(key))[key] || [];
  const index = rows.findIndex((row) => row.id === message.highlightId);
  if (index < 0) throw new Error("This highlight no longer exists.");
  const row = rows[index];
  if (message.action === "event") {
    const review = reviewMaterial(row, message.cardId);
    if (!review?.enabled || row.archived)
      throw new Error("This highlight is no longer enabled for review.");
    if (
      message.reviewRevision !== JSON.stringify(review) ||
      message.sourceRevision !== (await sourceRevision(row))
    )
      throw new Error(
        "The saved material changed. Reveal the current passage before reviewing it.",
      );
    const event = validateReviewEvent({
      id: message.eventId,
      conversation: row.conversation,
      highlightId: row.id,
      at: message.at,
      action: message.result,
      ...(message.cardId !== undefined ? { cardId: message.cardId } : {}),
    });
    if (event.at > now + 60000)
      throw new Error("Review time is in the future.");
    const events =
      (await storage.get(REVIEW_EVENTS_KEY))[REVIEW_EVENTS_KEY] || [];
    const old = events.find((e) => e.id === event.id);
    if (old && JSON.stringify(old) !== JSON.stringify(event))
      throw new Error("Review event ID was reused.");
    return old ? {} : { [REVIEW_EVENTS_KEY]: [...events, event] };
  }
  if (message.action === "enable") {
    rows[index] = {
      ...row,
      review: validateReview({
        ...row.review,
        enabled: true,
        enabledAt: now,
        updatedAt: now,
        question: row.review?.question || "",
        answer: row.review?.answer || "",
      }),
    };
    return { [key]: rows };
  }
  throw new Error("Unknown review action.");
}
