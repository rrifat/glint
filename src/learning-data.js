import { validateReview, sourceRevision } from "./review-data.js";
// Parses explicit English = Bangla pairs from a saved quotation.
function expressionPairs(quote, limit = 1200, expressionLimit = 120, meaningLimit = 400, strict = false) {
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

export const LEARNING_BACKUP_KEY = "glint-before-learning-v1";
export const learningFields = [
  "expression",
  "englishMeaning",
  "banglaMeaning",
  "example",
  "notes",
];
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const text = (value, limit) =>
  typeof value === "string" && [...value].length <= limit;
const id = (value) => text(value, 4096) && !!value;
const time = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const invalid = () => {
  throw new Error("Invalid study sheet. Nothing was changed.");
};
export function validateLearningSheet(value) {
  if (
    !value ||
    value.version !== 1 ||
    !time(value.updatedAt) ||
    !hash(value.sourceRevision) ||
    !Array.isArray(value.entries) ||
    value.entries.length > 32 ||
    bytes(value) > 64 * 1024
  )
    invalid();
  const ids = new Set(),
    cards = new Set();
  const entries = value.entries.map((entry) => {
    if (
      !entry ||
      !id(entry.id) ||
      ids.has(entry.id) ||
      !entry.expression?.trim() ||
      learningFields.some(
        (f) => !text(entry[f], f === "expression" ? 200 : 2000),
      )
    )
      invalid();
    ids.add(entry.id);
    const s = entry.source;
    if (
      !s ||
      !hash(s.revision) ||
      !Number.isSafeInteger(s.start) ||
      s.start < 0 ||
      !Number.isSafeInteger(s.end) ||
      !text(s.quote, 32000) ||
      s.end - s.start !== s.quote.length
    )
      invalid();
    const provenance = {};
    for (const field of learningFields) {
      const p = entry.provenance?.[field];
      if (
        !p ||
        !["source", "manual", "model"].includes(p.kind) ||
        !time(p.at) ||
        !hash(p.sourceRevision) ||
        (p.kind === "model" && (!text(p.model, 200) || !p.model))
      )
        invalid();
      provenance[field] = {
        kind: p.kind,
        at: p.at,
        sourceRevision: p.sourceRevision,
        ...(p.kind === "model" ? { model: p.model } : {}),
      };
    }
    const c = entry.card;
    if (
      !c ||
      !id(c.id) ||
      cards.has(c.id) ||
      !["english", "bangla"].includes(c.cueLanguage) ||
      c.answer !== entry.expression
    )
      invalid();
    cards.add(c.id);
    const card = { id: c.id, cueLanguage: c.cueLanguage, ...validateReview(c) };
    if (card.enabled && !card.question.trim()) invalid();
    return {
      id: entry.id,
      ...Object.fromEntries(learningFields.map((f) => [f, entry[f]])),
      source: {
        revision: s.revision,
        start: s.start,
        end: s.end,
        quote: s.quote,
      },
      provenance,
      card,
    };
  });
  const result = {
    version: 1,
    sourceRevision: value.sourceRevision,
    updatedAt: value.updatedAt,
    entries,
  };
  if (bytes(result) > 64 * 1024) invalid();
  return result;
}
export function checkLearningRow(row) {
  if (bytes(row) > 96 * 1024)
    throw new Error(
      "This highlight exceeds 96 KiB. Shorten the study sheet or note; your draft is preserved.",
    );
}
export function cueFor(entry, language = entry.card.cueLanguage) {
  const meaning =
    language === "bangla" ? entry.banglaMeaning : entry.englishMeaning;
  if (
    !meaning.trim() ||
    meaning.toLowerCase().includes(entry.expression.toLowerCase())
  )
    return "";
  return `Which English expression matches this meaning?\n\n${meaning}`;
}
export function emptyEntry(
  expression,
  source,
  now = Date.now(),
  uuid = () => crypto.randomUUID(),
) {
  const entry = {
    id: uuid(),
    expression,
    englishMeaning: "",
    banglaMeaning: "",
    example: "",
    notes: "",
    source,
    provenance: {},
    card: {
      id: uuid(),
      cueLanguage: "bangla",
      enabled: false,
      enabledAt: now,
      updatedAt: now,
      question: "",
      answer: expression,
    },
  };
  for (const f of learningFields)
    entry.provenance[f] = {
      kind: "manual",
      at: now,
      sourceRevision: source.revision,
    };
  return entry;
}
export async function buildLearningSheet(
  row,
  now = Date.now(),
  uuid = () => crypto.randomUUID(),
) {
  const quote = row.anchor.exact,
    revision = await sourceRevision(row);
  if (quote.length > 32000)
    throw new Error(
      "Select or edit a passage under 32,000 characters to build a study sheet. No entries were dropped.",
    );
  const pairs = expressionPairs(quote, 32000, 200, 2000, true);
  // Explicit English = meaning lines also work without a Bengali gloss.
  for (const match of quote.matchAll(/^([^=\r\n]+)\s*=\s*([^\r\n]+)$/gm)) {
    const expression = match[1].trim(),
      meaning = match[2].trim(),
      start = match.index + match[0].indexOf(expression);
    if (
      /\p{Script=Bengali}/u.test(expression) ||
      !/\p{Script=Latin}/u.test(expression) ||
      pairs.some((p) => p.id.split(":")[0] === String(start))
    )
      continue;
    if (expression.length > 200 || meaning.length > 2000)
      throw new Error(
        "An expression or meaning exceeds the study sheet limit. Split the source; no entries were dropped.",
      );
    pairs.push({
      id: `${start}:${start + expression.length}`,
      expression,
      meaning,
    });
  }
  pairs.sort((a, b) => Number(a.id.split(":")[0]) - Number(b.id.split(":")[0]));
  if (pairs.length > 32)
    throw new Error(
      "This passage has more than 32 entries. Split the highlight into smaller study sheets; no entries were dropped.",
    );
  const entries = pairs.map((pair) => {
    const start = Number(pair.id.split(":")[0]),
      entry = emptyEntry(
        pair.expression,
        {
          revision,
          start,
          end: start + pair.expression.length,
          quote: pair.expression,
        },
        now,
        uuid,
      );
    const language = /\p{Script=Bengali}/u.test(pair.meaning)
      ? "bangla"
      : "english";
    entry[language === "bangla" ? "banglaMeaning" : "englishMeaning"] =
      pair.meaning;
    for (const f of [
      "expression",
      language === "bangla" ? "banglaMeaning" : "englishMeaning",
    ])
      entry.provenance[f].kind = "source";
    entry.card.cueLanguage = language;
    entry.card.question = cueFor(entry);
    return entry;
  });
  return validateLearningSheet({
    version: 1,
    sourceRevision: revision,
    updatedAt: now,
    entries,
  });
}
export function mergeLearningProposals(saved, proposed) {
  return proposed.entries.map((entry) => {
    const matches = (saved?.entries || []).filter(
      (old) =>
        old.source.start === entry.source.start &&
        old.source.end === entry.source.end &&
        old.source.quote === entry.source.quote,
    );
    return { entry, existingId: matches.length === 1 ? matches[0].id : null };
  });
}
export function learningMarkdown(
  row,
  sheet,
  { notes = true, context = true } = {},
) {
  const lines = [
    "# Study sheet",
    "",
    row.title || row.url,
    row.url,
    "",
    "## Saved passage",
    "",
    row.anchor.exact,
  ];
  for (const field of ["heading", "before", "after"])
    if (context && row.context?.[field])
      lines.push("", `**${field}:** ${row.context[field]}`);
  for (const e of sheet.entries) {
    lines.push("", `## ${e.expression}`);
    for (const [field, label] of [
      ["englishMeaning", "English meaning"],
      ["banglaMeaning", "Bangla meaning"],
      ["example", "Usage example"],
      ["notes", "Usage notes"],
    ].filter(([field]) => notes || field !== "notes"))
      lines.push(
        "",
        `**${label}:** ${e[field] || "Not filled"}${e.provenance[field].kind === "model" ? ` (AI suggestion · ${e.provenance[field].model})` : ""}`,
      );
    lines.push(
      "",
      `Source occurrence: ${e.source.start}–${e.source.end}`,
      "",
      `Recall cue: ${e.card.question || "Unfinished"}`,
      "",
      `Answer: ${e.expression}`,
    );
  }
  return lines.join("\n");
}
export function copyLearningSheet(
  sheet,
  uuid = () => crypto.randomUUID(),
  now = Date.now(),
) {
  if (!sheet) return undefined;
  return validateLearningSheet({
    ...sheet,
    updatedAt: now,
    entries: sheet.entries.map((e) => ({
      ...e,
      id: uuid(),
      card: {
        ...e.card,
        id: uuid(),
        enabled: false,
        enabledAt: now,
        updatedAt: now,
      },
    })),
  });
}
export async function ensureLearningMigration(storage) {
  if ((await storage.get(LEARNING_BACKUP_KEY))[LEARNING_BACKUP_KEY]) return;
  const data = {};
  if (storage.getKeys) {
    for (const key of await storage.getKeys())
      if (key.startsWith("annotations:") || key === "glint-review-events-v1")
        Object.assign(data, await storage.get(key));
  } else {
    const all = await storage.get(null);
    for (const key of Object.keys(all))
      if (key.startsWith("annotations:") || key === "glint-review-events-v1")
        data[key] = all[key];
  }
  await storage.set({
    [LEARNING_BACKUP_KEY]: { version: 1, createdAt: Date.now(), data },
  });
}
