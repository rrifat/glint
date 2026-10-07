import { keyFor } from "./storage.js";
import { sourceRevision } from "./review-data.js";
import { validateLearningSheet, checkLearningRow } from "./learning-data.js";
// Background serial queue owns the revision check and the eventual atomic write.
export async function learningChanges(storage, message) {
  if (
    typeof message.conversation !== "string" ||
    typeof message.highlightId !== "string"
  )
    throw new Error("Invalid study sheet target.");
  const key = keyFor(message.conversation),
    rows = (await storage.get(key))[key] || [],
    index = rows.findIndex((r) => r.id === message.highlightId);
  if (index < 0)
    throw new Error(
      "This highlight no longer exists. Your draft is preserved.",
    );
  const row = rows[index];
  if (
    message.sourceRevision !== (await sourceRevision(row)) ||
    message.sheetRevision !== JSON.stringify(row.learningSheet ?? null)
  )
    throw new Error(
      "The saved source or study sheet changed. Your draft is preserved; discard it and rebuild from the current source before saving.",
    );
  const sheet = validateLearningSheet(message.sheet);
  if (sheet.sourceRevision !== message.sourceRevision)
    throw new Error(
      "Rebuild the study sheet from the current source before saving. Your draft is preserved.",
    );
  for (const entry of sheet.entries) {
    if (
      entry.source.revision === message.sourceRevision &&
      row.anchor.exact.slice(entry.source.start, entry.source.end) !==
        entry.source.quote
    )
      throw new Error(
        "An entry’s source occurrence does not match the saved highlight. Your draft is preserved.",
      );
  }
  rows[index] = { ...row, learningSheet: sheet };
  checkLearningRow(rows[index]);
  return { [key]: rows };
}
