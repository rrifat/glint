import task from "../config/recall-task.json" with { type: "json" };
import {
  expressionContext,
  expressionModel,
  isExpressionModel,
} from "./recall-expression.js";

export const RECALL_ENABLED_KEY = "glint-local-recall-enabled-v1";
export const RECALL_HOST = "com.glint.recall";
export const LEGACY_RECALL_MODEL = "Qwen3-0.6B Q8_0 / source-gap-v1";
export const RECALL_MODEL = "Qwen3-0.6B Q8_0 / source-gap-v2";
export const RECALL_MODEL_KEY = "glint-local-recall-model-v1";
export const RECALL_MODELS = {
  "qwen3-0.6b-q8": { name: "Qwen3-0.6B · Q8_0", reviewModel: RECALL_MODEL },
  "qwen2.5-0.5b-q8": {
    name: "Qwen2.5-0.5B-Instruct · Q8_0",
    reviewModel: "Qwen2.5-0.5B-Instruct Q8_0 / source-gap-v2",
  },
};
export const isRecallModel = (model) =>
  model === LEGACY_RECALL_MODEL ||
  Object.values(RECALL_MODELS).some(
    (value) =>
      value.reviewModel === model ||
      expressionModel(value.reviewModel) === model,
  );
const wordPattern = /[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}\p{M}’'-]*/gu;
const wordCount = (text) => [...text.matchAll(wordPattern)].length;

function englishExcerpt(text, limit, fromEnd) {
  if (typeof text !== "string" || !limit) return "";
  // Keep English-looking runs as excerpts; never translate or join words
  // across removed foreign-script text. This is not language detection.
  let excerpt = text
    .replace(/\p{L}[\p{L}\p{M}]*/gu, (word) =>
      /[^\p{Script=Latin}\p{M}]/u.test(word) ? "\n" : word,
    )
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => wordCount(part) >= 3)
    .join("\n");
  if (excerpt.length > limit) {
    const chars = Array.from(excerpt);
    const chosen = [];
    let size = 0;
    for (const char of fromEnd ? chars.reverse() : chars) {
      if (size + char.length > limit) break;
      chosen.push(char);
      size += char.length;
    }
    excerpt = (fromEnd ? chosen.reverse() : chosen).join("");
    // Avoid presenting a clipped word as if it were the original word.
    excerpt = fromEnd
      ? excerpt.replace(/^\S*\s+/, "")
      : excerpt.replace(/\s+\S*$/, "");
  }
  return wordCount(excerpt) >= 3 ? excerpt.trim() : "";
}
export function recallContext(quote, context) {
  if (typeof quote !== "string" || wordCount(quote) >= 8) return {};
  // Preserve the native host's existing 1,200-character total input bound.
  const limit = Math.floor(
    Math.max(0, Math.min(600, 1200 - quote.length - 80)) / 2,
  );
  const result = {};
  for (const field of ["before", "after"]) {
    const excerpt = englishExcerpt(context?.[field], limit, field === "before");
    if (excerpt) result[field] = excerpt;
  }
  return result;
}
export async function recallSourceRevision(row, model = RECALL_MODEL) {
  const fields = [
    isExpressionModel(model) ? 3 : model === LEGACY_RECALL_MODEL ? 1 : 2,
    row.conversation,
    row.id,
    row.anchor.exact,
    row.url,
    row.scope,
    row.source ?? null,
  ];
  if (model !== LEGACY_RECALL_MODEL)
    fields.push(
      isExpressionModel(model)
        ? expressionContext(row.anchor.exact, row.context)
        : recallContext(row.anchor.exact, row.context),
    );
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
const stop = new Set(
  "a an the this that these those it its they their them we our you your is are was were be been being of to in on at for by with and or as from into than then also only so have has had do does did can could may would should must will which who what when where why how not no".split(
    " ",
  ),
);
for (const word of "another every both each same more most less other such just very still about between through while whether because below above next previous automatic specific important different equal clear".split(
  " ",
))
  stop.add(word);
const numbers =
  /\b(?:\d+(?:[.:,]\d+)*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eighteen|twenty|thirty|fifty|hundred|thousand)\b/i;
const conditions =
  /\b(?:unless|except|without|before|after|until|cannot|requires?|prevent\w*|remain\w*|return\w*|rather)\b/i;

// Candidates are exact, unique, complete word spans. The model can select a
// number; it never supplies question/answer text for the application to trust.
export function prepareRecall(passage, context) {
  if (typeof passage !== "string" || passage.length > 1200)
    throw new Error(
      "Local recall supports passages up to 1,200 characters. Use a shorter highlight or write a question manually.",
    );
  const letters = [...passage.matchAll(/\p{L}/gu)].map((match) => match[0]);
  if (
    letters.filter((letter) => !/\p{Script=Latin}/u.test(letter)).length >
    letters.length * 0.15
  )
    throw new Error("Local recall currently supports English passages only.");
  const words = [...passage.matchAll(wordPattern)];
  const support = recallContext(passage, context);
  const short = words.length < 8;
  if (short && words.length + wordCount(Object.values(support).join(" ")) < 8)
    throw new Error(
      "This highlight is too short on its own. It needs more saved English before/after context. Check Show context, or write a question manually.",
    );
  const candidates = [];
  const quotedCommands = [
    ...passage.matchAll(
      /(?<![\p{L}\p{N}])(["'])([\s\S]*?)\1(?![\p{L}\p{N}])/gu,
    ),
  ]
    .filter((match) =>
      /\b(?:ignore|delete|system|instructions?|task|output)\b/i.test(match[2]),
    )
    .map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    }));
  for (let i = 0; i < words.length; i++) {
    for (let length = 2; length <= 6 && i + length <= words.length; length++) {
      const last = words[i + length - 1];
      const start = words[i].index,
        end = last.index + last[0].length;
      const text = passage.slice(start, end);
      if (
        text.length > 60 ||
        text.length > passage.length / 2 ||
        /[.!?;\n\r]/.test(text) ||
        stop.has(last[0].toLowerCase()) ||
        passage.indexOf(text, start + 1) !== -1 ||
        passage.indexOf(text) !== start ||
        quotedCommands.some((q) => start < q.end && end > q.start)
      )
        continue;
      const meaningful = words
        .slice(i, i + length)
        .filter((w) => !stop.has(w[0].toLowerCase())).length;
      if (meaningful < 2 && !numbers.test(text)) continue;
      const score =
        (numbers.test(text) ? 10 : 0) +
        (conditions.test(text) ? 5 : 0) +
        meaningful +
        (length === 3 || length === 4 ? 2 : 0) -
        (stop.has(words[i][0].toLowerCase()) ? 1 : 0);
      candidates.push({ start, end, text, score });
    }
  }
  // Diversify overlapping windows so one fact does not consume the whole list.
  const selected = [];
  // A short term or expression can itself be the answer when the saved nearby
  // text supplies a clue. Candidates still never come from surrounding text.
  if (short && passage.trim() && passage.length <= 60 && !quotedCommands.length)
    selected.push({ start: 0, end: passage.length, text: passage });
  for (const candidate of candidates.sort(
    (a, b) => b.score - a.score || a.start - b.start || a.end - b.end,
  )) {
    if (
      selected.some(
        (c) =>
          Math.min(c.end, candidate.end) - Math.max(c.start, candidate.start) >
          Math.min(c.end - c.start, candidate.end - candidate.start) * 0.6,
      )
    )
      continue;
    selected.push(candidate);
    if (selected.length === 12) break;
  }
  if (!selected.length)
    throw new Error(
      "No useful source phrases were found. Write a recall question manually.",
    );
  const supportingText = Object.entries(support)
    .map(
      ([field, text]) => `${field === "before" ? "Before" : "After"}: ${text}`,
    )
    .join("\n");
  return {
    passage: supportingText
      ? `${passage}\n\nSaved English surrounding context:\n${supportingText}`
      : passage,
    quote: passage,
    context: support,
    candidates: selected.map(({ start, end, text }) => ({ start, end, text })),
    taskVersion: task.version,
  };
}

export function recallProposal(prepared, choice) {
  if (choice === "NONE") return null;
  if (
    !Number.isSafeInteger(choice) ||
    choice < 0 ||
    choice >= prepared.candidates.length
  )
    throw new Error(
      "The local model could not choose a valid source phrase. Try again or write a question manually.",
    );
  const span = prepared.candidates[choice],
    passage = prepared.quote ?? prepared.passage;
  if (passage.slice(span.start, span.end) !== span.text || !span.text)
    throw new Error("The source phrase changed. Generate a new draft.");
  const context = Object.entries(prepared.context || {})
    .map(
      ([field, text]) =>
        `${field === "before" ? "Before" : "After"}: ${text.replaceAll(span.text, "[blank]")}`,
    )
    .join("\n");
  return {
    question: `${context ? `Saved nearby context (English excerpts):\n${context}\n\n` : ""}Complete the saved passage:\n\n${passage.slice(0, span.start)}[blank]${passage.slice(span.end)}`,
    answer: passage,
    phrase: span.text,
  };
}

export function recallPrompt(prepared) {
  // Prevent literal chat-template markers in untrusted source text from being
  // tokenised as message boundaries. Persisted and displayed text stays exact.
  const escape = (value) => value.replaceAll("<|", "< | ");
  const content = `${task.instruction}\nSOURCE:\n${escape(prepared.passage)}\nCANDIDATES:\n${prepared.candidates.map((c, i) => `${i}: ${escape(c.text)}`).join("\n")}`;
  return `<|im_start|>system\n${task.system}<|im_end|>\n<|im_start|>user\n${content}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`;
}
