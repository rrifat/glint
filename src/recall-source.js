import { keyFor } from "./storage.js";
import { prepareRecall, recallSourceRevision } from "./recall-proposals.js";
import { prepareExpression } from "./recall-expression.js";

export async function recallSource(storage, message) {
  if (
    typeof message.conversation !== "string" ||
    message.conversation.length > 4096 ||
    typeof message.id !== "string" ||
    !message.id ||
    message.id.length > 4096
  )
    throw new Error("Invalid recall target.");
  const key = keyFor(message.conversation);
  const row = ((await storage.get(key))[key] || []).find(
    (row) => row.id === message.id,
  );
  if (!row || row.archived)
    throw new Error(
      "This highlight was removed or archived. Choose another highlight.",
    );
  return {
    ...(message.mode === "expression"
      ? prepareExpression(row.anchor.exact, row.context, message.options)
      : prepareRecall(row.anchor.exact, row.context)),
    revision: await recallSourceRevision(
      row,
      message.mode === "expression"
        ? "Qwen3-0.6B Q8_0 / expression-v1"
        : undefined,
    ),
    reviewRevision: JSON.stringify(row.review || null),
  };
}
