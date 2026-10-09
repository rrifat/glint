// Prepare synthetic requests for any assistant; assess brought-back JSON.
// No network, API key, user highlights or native installation.
import { readFile, writeFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import {
  prepareLearningExchange,
  readLearningResponse,
} from "../src/learning-exchange.js";
import { emptyEntry } from "../src/learning-data.js";
import { sourceRevision } from "../src/review-data.js";
globalThis.crypto ??= webcrypto;
const [operation, bundlePath, responsePath, reportPath] = process.argv.slice(2);
const fixturePath = "tests/fixtures/learning-quality-acceptance-v2.json";
if (operation === "prepare" && bundlePath) {
  const fixtures = JSON.parse(await readFile(fixturePath, "utf8")),
    cases = [];
  for (const item of fixtures) {
    const row = {
      id: item.id,
      conversation: "web:https://glint-evaluation.invalid/",
      url: "https://glint-evaluation.invalid/",
      anchor: { exact: item.quote },
      context: { before: item.before || "", after: item.after || "" },
    };
    const revision = await sourceRevision(row);
    const sheet =
      item.task === "expression"
        ? {
            version: 1,
            sourceRevision: revision,
            updatedAt: 0,
            entries: [
              emptyEntry(
                item.quote,
                {
                  revision,
                  start: 0,
                  end: item.quote.length,
                  quote: item.quote,
                },
                0,
              ),
            ],
          }
        : null;
    const request = await prepareLearningExchange(row, sheet);
    cases.push({ caseId: item.id, task: item.task, row, sheet, ...request });
  }
  await writeFile(
    bundlePath,
    JSON.stringify(
      { version: 1, at: new Date().toISOString(), fixturePath, cases },
      null,
      2,
    ) + "\n",
  );
  const text =
    `Evaluate each independent synthetic Glint learning request below. Do not mix context between cases. Return one JSON object {"version":1,"results":[{"caseId":"...","response":{...}}]}. Each response must follow its own request's format. Return every case once. For meaning cases, improve the existing entry only; do not invent additional entries. For discovery cases, propose useful new chunks. Leave uncertain fields empty or omit unsupported entries. Return JSON only.\n\n` +
    cases
      .map((item) => `CASE ${item.caseId}\n${item.prompt}`)
      .join("\n\n=== NEXT INDEPENDENT CASE ===\n\n");
  await writeFile(`${bundlePath}.prompt.txt`, text);
  console.log(
    `Prepared ${cases.length} synthetic cases. Copy ${bundlePath}.prompt.txt into your chosen assistant. Reference answers are excluded.`,
  );
} else if (operation === "assess" && bundlePath && responsePath && reportPath) {
  const bundle = JSON.parse(await readFile(bundlePath, "utf8"));
  const raw = await readFile(responsePath, "utf8");
  if (Buffer.byteLength(raw) > 4 * 1024 * 1024)
    throw new Error("Evaluation response exceeds 4 MiB.");
  const fenced = raw.trim().match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  const replies = JSON.parse(fenced ? fenced[1] : raw);
  if (
    bundle.version !== 1 ||
    replies.version !== 1 ||
    !Array.isArray(replies.results) ||
    replies.results.length > 32
  )
    throw new Error("Invalid evaluation bundle/response.");
  const known = new Set(bundle.cases.map((item) => item.caseId)),
    seen = new Set();
  for (const item of replies.results) {
    if (!known.has(item.caseId) || seen.has(item.caseId))
      throw new Error("Unknown or duplicate evaluation case.");
    seen.add(item.caseId);
  }
  const fixtures = JSON.parse(await readFile(bundle.fixturePath, "utf8"));
  const results = bundle.cases.map((item) => {
    const reply = replies.results.find((value) => value.caseId === item.caseId);
    let checked, error;
    try {
      if (!reply) throw new Error("Missing response.");
      checked = readLearningResponse(
        JSON.stringify(reply.response),
        item.receipt,
        item.row,
        item.sheet,
        "External evaluation",
      );
    } catch (failure) {
      error = failure.message;
    }
    return {
      case: fixtures.find((value) => value.id === item.caseId),
      request: item.prompt,
      response: reply?.response,
      checked,
      error,
      semanticAssessment:
        "UNASSESSED: judge contextual accuracy, natural usage, coverage and appropriate refusal manually.",
    };
  });
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        bundlePath,
        responsePath,
        gate: "Pending human quality review. Shape/source integrity alone cannot pass the learning-quality gate.",
        results,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `Saved ${reportPath}. ${results.filter((item) => !item.error).length}/${results.length} structurally valid; semantic quality is unassessed.`,
  );
} else
  throw new Error(
    "Use prepare <bundle.json>, or assess <bundle.json> <response.json> <report.json>.",
  );
