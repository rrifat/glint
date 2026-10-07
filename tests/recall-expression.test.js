import test from "node:test";
import assert from "node:assert/strict";
import {
  prepareExpression,
  expressionProposal,
  expressionOptions,
  expressionModel,
  expressionPairs,
  focusExpression,
  pairedRecallProposal,
} from "../src/recall-expression.js";
import {
  recallSourceRevision,
  RECALL_MODEL,
  isRecallModel,
  prepareRecall,
} from "../src/recall-proposals.js";
import { recallSource } from "../src/recall-source.js";

const quote = "needle or take a jab at";
const context = {
  before: "For example, instead of:",
  after: "ওই মন্তব্যগুলো দিয়ে সে আমাকে উসকে দেওয়ার চেষ্টা করছিল।",
};
const model = expressionModel(RECALL_MODEL);
const draft = {
  expression: "take a jab at",
  meaning: "Make a pointed remark to provoke someone.",
  question:
    "Which expression describes provoking someone with a pointed remark?",
  example: "He took a jab at me about being late.",
};
test("expression sources retain bilingual clues without modifying the highlight or legacy English task", () => {
  const original = structuredClone(context),
    source = prepareExpression(quote, context);
  assert.equal(source.context.after, context.after);
  assert.equal(source.quote, quote);
  assert.deepEqual(context, original);
  assert.equal(source.taskVersion, 2);
  assert.throws(
    () => prepareExpression(quote, context, { input: "english" }),
    /mixed/,
  );
  assert.throws(
    () => prepareExpression("অর্থ ব্যাখ্যা", context),
    /English expression/,
  );
  assert.throws(() => prepareExpression("bank"), /saved before\/after context/);
  assert.throws(
    () => prepareExpression("bank", { after: "..." }),
    /saved before\/after context/,
  );
  assert.equal(
    prepareExpression("What remains to be done?", {
      after: "আর কী কী করা বাকি?",
    }).context.after,
    "আর কী কী করা বাকি?",
  );
  assert.equal(
    prepareExpression("a lightweight model = কম resource ব্যবহার করা ছোট model")
      .taskVersion,
    2,
  );
  assert.throws(
    () => prepareRecall(quote, { after: context.after }),
    /too short/,
  );
});
test("expression source budgets count UTF-16 without splitting emoji or expanding old context", () => {
  assert.throws(
    () => prepareExpression("a".repeat(1199) + "😀", context),
    /1,200/,
  );
  const source = prepareExpression("everyday English ".repeat(60), {
    before: "বাংলা 😀 ".repeat(100),
    after: "English 😀 ".repeat(100),
  });
  assert.ok(
    source.quote.length +
      source.context.before.length +
      source.context.after.length <=
      1800,
  );
  assert.ok(
    source.context.before.length <= 400 && source.context.after.length <= 400,
  );
  for (const value of Object.values(source.context))
    assert.ok(value.isWellFormed());
});
test("expression drafts enforce exact source, complete structure, English output and concealed expression", () => {
  const prepared = prepareExpression(quote, context);
  assert.equal(expressionProposal(prepared, draft).answer, draft.expression);
  const withExample = prepareExpression(quote, context, {
    exercise: "meaning",
    detail: "example",
  });
  assert.match(
    expressionProposal(withExample, draft).answer,
    /Meaning:.*pointed remark/,
  );
  assert.match(
    expressionProposal(withExample, draft).answer,
    /Example: He took a jab/,
  );
  assert.equal(expressionProposal(prepared, { status: "unavailable" }), null);
  const unrelated = expressionProposal(prepared, {
    ...draft,
    question: "What is a lightweight model used to achieve a goal?",
  });
  assert.ok(!unrelated.question.includes("lightweight model"));
  assert.ok(unrelated.question.includes(draft.meaning));
  assert.ok(!unrelated.question.includes(draft.expression));
  for (const bad of [
    null,
    {},
    { ...draft, meaning: "" },
    { ...draft, expression: "needle someone" },
    { ...draft, meaning: "উসকে দেওয়া" },
    { ...draft, question: "a".repeat(501) },
    { status: "unavailable", ...draft },
  ])
    assert.throws(() => expressionProposal(prepared, bad));
  assert.throws(
    () => expressionProposal(withExample, { ...draft, example: "" }),
    /omitted/,
  );
  for (const bad of [
    { temperature: 1 },
    { detail: "long" },
    { exercise: "translate" },
    { instructions: "a".repeat(401) },
  ])
    assert.throws(() => expressionOptions(bad));
});
test("explicit bilingual pairs keep complete targets and their own meanings across flattened selections", () => {
  const quote =
    "What remains to be done?= আর কী কী করা বাকি?get a feature working=feature-টাকে কার্যকরভাবে চালু করাa lightweight model= কম resource ব্যবহার করা ছোট model";
  const pairs = expressionPairs(quote);
  assert.deepEqual(
    pairs.map((value) => value.expression),
    [
      "What remains to be done?",
      "get a feature working",
      "a lightweight model",
    ],
  );
  assert.deepEqual(
    pairs.map((value) => value.meaning),
    [
      "আর কী কী করা বাকি?",
      "feature-টাকে কার্যকরভাবে চালু করা",
      "কম resource ব্যবহার করা ছোট model",
    ],
  );
  const prepared = prepareExpression(quote, context),
    focused = focusExpression(prepared, pairs[1].id);
  assert.equal(prepared.quote, quote);
  assert.equal(focused.quote, "get a feature working");
  assert.equal(focused.context.after, pairs[1].meaning);
  const recall = pairedRecallProposal(focused);
  assert.equal(recall.answer, pairs[1].expression);
  assert.ok(recall.question.includes(pairs[1].meaning));
  assert.ok(!recall.question.includes("lightweight"));
  assert.throws(
    () => expressionProposal(focused, { ...draft, expression: "feature" }),
    /fragment/,
  );
  assert.throws(() => focusExpression(prepared, "missing"), /changed/);
  assert.deepEqual(
    expressionPairs("English prose without an explicit pair. বাংলা ব্যাখ্যা"),
    [],
  );
  assert.deepEqual(expressionPairs("x = y + 2"), []);
  assert.deepEqual(expressionPairs("a".repeat(1201)), []);
  const repeated = expressionPairs(
    "bank = নদীর তীর\nbank = টাকা রাখার প্রতিষ্ঠান",
  );
  assert.equal(repeated.length, 2);
  assert.notEqual(repeated[0].id, repeated[1].id);
});
test("expression source hashes include Bengali clues, remain compatible and do not depend on model or response style", async () => {
  const row = {
    conversation: "web:https://example.com",
    id: "h",
    url: "https://example.com",
    scope: "page",
    anchor: { exact: quote },
    context,
  };
  const revision = await recallSourceRevision(row, model);
  assert.ok(isRecallModel(model));
  assert.notEqual(
    await recallSourceRevision(
      { ...row, context: { ...context, after: "অন্য অর্থ" } },
      model,
    ),
    revision,
  );
  assert.equal(
    await recallSourceRevision(
      row,
      "Qwen2.5-0.5B-Instruct Q8_0 / expression-v1",
    ),
    revision,
  );
  assert.notEqual(await recallSourceRevision(row, RECALL_MODEL), revision);
  const storage = { get: async (key) => ({ [key]: [row] }) };
  const source = await recallSource(storage, {
    conversation: row.conversation,
    id: row.id,
    mode: "expression",
    options: { exercise: "usage" },
  });
  assert.equal(source.revision, revision);
  assert.equal(source.options.exercise, "usage");
  assert.equal(source.context.after, context.after);
});
