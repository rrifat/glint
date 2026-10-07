export const EXPRESSION_TASK = 2;
export const expressionModel = (model) =>
  model.replace(/source-gap-v2$/, "expression-v1");
export const isExpressionModel = (model) =>
  typeof model === "string" && model.endsWith(" / expression-v1");
const exercises = ["meaning", "expression", "usage"];
// Only explicit English = Bengali pairs, including flattened DOM text.
// Offsets identify occurrences; repeated expressions may have different meanings.
export function expressionPairs(quote, limit = 1200, expressionLimit = 120, meaningLimit = 400, strict = false) {
  if (typeof quote !== "string" || quote.length > limit) return [];
  const markers = [...quote.matchAll(/=/g)],
    starts = [];
  for (const marker of markers) {
    const left = quote.slice(starts.at(-1)?.equals + 1 || 0, marker.index);
    const match = left.match(
      /\p{Script=Latin}[\p{Script=Latin}\p{M}\p{N} \t’'!?.,()\-]*$/u,
    );
    if (!match) continue;
    const expression = match[0].trim();
    if (expression.length < 2 || expression.length > expressionLimit) {
      if (strict) throw new Error("An expression exceeds the study sheet limit. Split the source; no entries were dropped.");
      continue;
    }
    starts.push({
      expression,
      start: marker.index - match[0].length + match[0].indexOf(expression),
      equals: marker.index,
    });
  }
  return starts.flatMap((item, index) => {
    const meaning = quote
      .slice(item.equals + 1, starts[index + 1]?.start ?? quote.length)
      .trim();
    if (strict && /\p{Script=Bengali}/u.test(meaning) && meaning.length > meaningLimit) throw new Error("A meaning exceeds the study sheet limit. Split the source; no entries were dropped.");
    return /\p{Script=Bengali}/u.test(meaning) && meaning.length <= meaningLimit
      ? [
          {
            id: `${item.start}:${item.equals}`,
            expression: item.expression,
            meaning,
          },
        ]
      : [];
  });
}
export function focusExpression(prepared, id) {
  const pair = expressionPairs(prepared.quote).find((value) => value.id === id);
  if (!pair)
    throw new Error(
      "The selected expression changed. Choose it again and generate a new draft.",
    );
  return {
    ...prepared,
    quote: pair.expression,
    context: { before: prepared.context.before, after: pair.meaning },
    targetExpression: pair.expression,
    savedMeaning: pair.meaning,
  };
}
export function pairedRecallProposal(focused) {
  if (
    focused.savedMeaning
      .toLowerCase()
      .includes(focused.targetExpression.toLowerCase())
  )
    throw new Error(
      "The saved meaning reveals the English answer. Edit a recall question manually or choose another exercise.",
    );
  return {
    expression: focused.targetExpression,
    meaning: focused.savedMeaning,
    question: `Which English expression matches this saved meaning?\n\n${focused.savedMeaning}`,
    answer: focused.targetExpression,
    example: "",
  };
}
const clip = (text, limit, end = false) => {
  const chars = Array.from(typeof text === "string" ? text : "");
  let result = "";
  for (const char of end ? chars.reverse() : chars) {
    if (result.length + char.length > limit) break;
    result = end ? char + result : result + char;
  }
  return result.trim();
};
// Both scripts are preserved. Limits count UTF-16 units, matching the native host.
export function expressionContext(quote, context) {
  const limit = Math.floor(Math.max(0, Math.min(800, 1800 - quote.length)) / 2);
  return Object.fromEntries(
    ["before", "after"].map((field) => [
      field,
      clip(context?.[field], limit, field === "before"),
    ]),
  );
}
export function expressionOptions(value = {}) {
  if (
    !value ||
    typeof value !== "object" ||
    !exercises.includes(value.exercise ?? "expression") ||
    !["english", "mixed"].includes(value.input ?? "mixed") ||
    !["brief", "example"].includes(value.detail ?? "brief") ||
    ![0, 0.4, 0.7].includes(value.temperature ?? 0.4) ||
    typeof (value.instructions ?? "") !== "string" ||
    (value.instructions ?? "").length > 400
  )
    throw new Error("Choose valid expression-learning settings.");
  return {
    exercise: value.exercise ?? "expression",
    input: value.input ?? "mixed",
    detail: value.detail ?? "brief",
    temperature: value.temperature ?? 0.4,
    instructions: value.instructions ?? "",
  };
}
export function prepareExpression(quote, context, value) {
  const options = expressionOptions(value);
  if (typeof quote !== "string" || !quote.trim() || quote.length > 1200)
    throw new Error(
      "Expression learning needs a saved highlight up to 1,200 characters.",
    );
  if (!/\p{Script=Latin}{2}/u.test(quote))
    throw new Error(
      "Highlight an English expression to learn. Bengali explanations can be included in the saved surrounding context.",
    );
  const nearby = expressionContext(quote, context);
  // A short Bengali gloss can carry useful context in very few letters.
  // Require readable context, rather than guessing its usefulness by length.
  const hasClue =
    /\p{L}/u.test(nearby.before + nearby.after) ||
    /\p{Script=Bengali}/u.test(quote);
  if (
    [...quote.matchAll(/[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}’'-]*/gu)]
      .length < 8 &&
    !hasClue
  )
    throw new Error(
      "This short expression needs saved before/after context to establish its meaning. Check Show context or write a review manually.",
    );
  if (
    options.input === "english" &&
    /\p{Script=Bengali}/u.test(quote + nearby.before + nearby.after)
  )
    throw new Error(
      "This source includes Bengali. Choose mixed English/Bengali input to use it.",
    );
  return { taskVersion: EXPRESSION_TASK, quote, context: nearby, options };
}
// Shape/exact-source checks cannot establish the accuracy of a generated meaning.
export function expressionProposal(prepared, draft) {
  if (draft?.status === "unavailable") {
    if (Object.keys(draft).length !== 1)
      throw new Error("The model returned an inconsistent refusal. Try again.");
    return null;
  }
  const limits = { expression: 120, meaning: 500, question: 500, example: 500 };
  if (
    !draft ||
    Object.keys(draft).length !== 4 ||
    Object.entries(limits).some(
      ([field, limit]) =>
        typeof draft[field] !== "string" ||
        draft[field].length > limit ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(draft[field]),
    )
  )
    throw new Error(
      "The model returned an incomplete learning draft. Try again or edit your review manually.",
    );
  const { expression, meaning, question: modelQuestion, example } = draft;
  if (
    !expression.trim() ||
    expression !== expression.trim() ||
    !prepared.quote.includes(expression) ||
    !/\p{Script=Latin}{2}/u.test(expression) ||
    /\p{Script=Bengali}/u.test(expression)
  )
    throw new Error(
      "The model's expression was not copied exactly from the highlight. Generate again.",
    );
  if (
    prepared.targetExpression &&
    expression.replace(/[?!.,]+$/u, "") !==
      prepared.targetExpression.replace(/[?!.,]+$/u, "")
  )
    throw new Error(
      "The model selected a fragment instead of the chosen complete expression. No draft was accepted.",
    );
  if (
    !meaning.trim() ||
    !modelQuestion.trim() ||
    /\p{Script=Bengali}/u.test(meaning + example)
  )
    throw new Error(
      "The model did not provide a complete English learning draft. Generate again.",
    );
  if (
    meaning.toLowerCase().includes(expression.toLowerCase()) ||
    [meaning, example].some((value) =>
      /^(?:short contextual meaning|recall question|example or empty string|empty string|exact substring of saved highlight)$/i.test(
        value.trim(),
      ),
    )
  )
    throw new Error(
      "The model repeated the expression or response template instead of explaining it. Generate again.",
    );
  if (prepared.options.detail === "example" && !example.trim())
    throw new Error("The model omitted the requested example. Generate again.");
  const answer =
    prepared.options.exercise === "expression"
      ? expression
      : `${expression}\n\nMeaning: ${meaning}`;
  // Build the exercise around the verified expression/meaning. A separate model
  // question can refer to a different entry even when all fields are valid.
  const question =
    prepared.options.exercise === "expression"
      ? prepared.savedMeaning
        ? pairedRecallProposal(prepared).question
        : `Which English expression matches this meaning?\n\n${meaning}`
      : prepared.options.exercise === "meaning"
        ? `What does “${expression}” mean in the saved context?`
        : `Write an everyday sentence using “${expression}” with its meaning in the saved context.`;
  return {
    ...draft,
    question,
    answer:
      answer +
      (prepared.options.detail === "example" ? `\n\nExample: ${example}` : ""),
  };
}
