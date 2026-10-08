import { sourceRevision } from "./review-data.js";
import { emptyEntry, validateLearningSheet } from "./learning-data.js";

export const DISCOVERY_TASK = 3;
export const discoveryModel = (model) =>
  model.replace(/source-gap-v2$/, "discovery-v1");
// Storage/message transports may reorder object keys. Compare the data itself.
export function discoveryState(value) {
  const ordered = (item) =>
    Array.isArray(item)
      ? item.map(ordered)
      : item && typeof item === "object"
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, ordered(item[key])]),
          )
        : item;
  return JSON.stringify(ordered(value ?? null));
}
const wordEdge = /[\p{L}\p{N}’'-]/u;
const functionWords = new Set(
  "a an the to of in on at for and or but if is are was were be been being it this that these those i you he she we they my your his her our their".split(
    " ",
  ),
);
const clip = (text, limit, end = false) => {
  let value = "";
  for (const char of end ? [...text].reverse() : [...text]) {
    if (value.length + char.length > limit) break;
    value = end ? char + value : value + char;
  }
  return value;
};
export function prepareDiscovery(row) {
  const quote = row.anchor?.exact;
  if (typeof quote !== "string" || !quote.trim() || quote.length > 1200)
    throw new Error(
      "Find useful language needs a saved highlight up to 1,200 characters. Select a shorter passage; nothing was dropped.",
    );
  if (!/\p{Script=Latin}{2}/u.test(quote))
    throw new Error(
      "This highlight has no readable English chunks to discover. Saved Bengali context can help with English highlights.",
    );
  return {
    taskVersion: DISCOVERY_TASK,
    quote,
    context: {
      before: clip(row.context?.before || "", 300, true),
      after: clip(row.context?.after || "", 300),
    },
  };
}
function sentenceAt(quote, start, end) {
  let left = start,
    right = end;
  while (left > 0 && !/[.!?\n।]/u.test(quote[left - 1])) left--;
  while (right < quote.length && !/[.!?\n।]/u.test(quote[right])) right++;
  if (right < quote.length) right++;
  // Show literal source excerpts, retaining the entire candidate in long sentences.
  return (
    clip(quote.slice(left, start), 120, true) +
    quote.slice(start, end) +
    clip(quote.slice(end, right), 120)
  );
}
export function discoveryCandidates(prepared, result) {
  if (
    !result ||
    Object.keys(result).length !== 1 ||
    !Array.isArray(result.chunks) ||
    result.chunks.length > 6
  )
    throw new Error(
      "The model returned an invalid discovery list. No suggestions were added.",
    );
  const seen = new Set(),
    candidates = [];
  for (const expression of result.chunks) {
    if (
      typeof expression !== "string" ||
      expression !== expression.trim() ||
      !expression ||
      expression.length > 120 ||
      !/\p{Script=Latin}{2}/u.test(expression) ||
      /[^\p{Script=Latin}\p{M}\p{N} \t’'.,!?()\-]/u.test(expression) ||
      [...expression.matchAll(/\p{Script=Latin}+(?:[’'-]\p{Script=Latin}+)*/gu)]
        .length > 8 ||
      functionWords.has(expression.toLowerCase()) ||
      seen.has(expression)
    )
      throw new Error(
        "The model returned a fragment, repeated chunk or invalid expression. Try discovery again.",
      );
    seen.add(expression);
    let found = false;
    for (
      let start = prepared.quote.indexOf(expression);
      start !== -1;
      start = prepared.quote.indexOf(expression, start + 1)
    ) {
      const end = start + expression.length;
      if (
        (wordEdge.test(expression[0]) &&
          start &&
          wordEdge.test(prepared.quote[start - 1])) ||
        (wordEdge.test(expression.at(-1)) &&
          end < prepared.quote.length &&
          wordEdge.test(prepared.quote[end]))
      )
        continue;
      found = true;
      candidates.push({
        id: `${start}:${end}`,
        expression,
        start,
        end,
        sentence: sentenceAt(prepared.quote, start, end).trim(),
      });
      if (candidates.length > 12)
        throw new Error(
          "These chunks have too many source occurrences. Select a shorter passage to choose each occurrence safely.",
        );
    }
    if (!found)
      throw new Error(
        "A suggested chunk was not copied as whole words from the saved highlight. No suggestions were added.",
      );
  }
  return candidates.sort((a, b) => a.start - b.start || a.end - b.end);
}
export async function addDiscoveredEntries(
  row,
  sheet,
  candidates,
  model,
  now = Date.now(),
  uuid = () => crypto.randomUUID(),
) {
  const revision = await sourceRevision(row);
  if (sheet && sheet.sourceRevision !== revision)
    throw new Error(
      "Rebuild and approve your sheet against the current source before adding discoveries. Your entries are preserved.",
    );
  const next = structuredClone(
    sheet || {
      version: 1,
      sourceRevision: revision,
      updatedAt: now,
      entries: [],
    },
  );
  let added = 0;
  for (const candidate of candidates) {
    if (
      !Number.isSafeInteger(candidate.start) ||
      !Number.isSafeInteger(candidate.end) ||
      candidate.start < 0 ||
      candidate.end <= candidate.start ||
      row.anchor.exact.slice(candidate.start, candidate.end) !==
        candidate.expression
    )
      throw new Error(
        "The discovery source changed. Find useful language again.",
      );
    if (
      next.entries.some(
        (e) =>
          e.source.start === candidate.start &&
          e.source.end === candidate.end &&
          e.source.quote === candidate.expression,
      )
    )
      continue;
    const entry = emptyEntry(
      candidate.expression,
      {
        revision,
        start: candidate.start,
        end: candidate.end,
        quote: candidate.expression,
      },
      now,
      uuid,
    );
    entry.provenance.expression = {
      kind: "model",
      at: now,
      sourceRevision: revision,
      model,
    };
    entry.card.cueLanguage = "english";
    next.entries.push(entry);
    added++;
  }
  if (next.entries.length > 32)
    throw new Error(
      "A sheet supports 32 entries. Select fewer discoveries; no entries were added.",
    );
  if (added) next.updatedAt = now;
  return { sheet: validateLearningSheet(next), added };
}
