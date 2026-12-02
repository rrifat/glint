const PAGE_SIZE = 25;
const COMMON_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "for",
  "from",
  "in",
  "is",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

function normalize(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function searchQuery(value) {
  if (typeof value !== "string" || value.length > 160)
    throw new Error("Search must be 160 characters or fewer.");
  return normalize(value);
}

function closeWord(term, word, limit) {
  if (
    !limit ||
    term.length > 32 ||
    word.length > 32 ||
    Math.abs(term.length - word.length) > limit
  )
    return false;
  let before = null;
  let previous = Array.from({ length: word.length + 1 }, (_, i) => i);
  for (let i = 1; i <= term.length; i++) {
    const current = [i];
    for (let j = 1; j <= word.length; j++) {
      let distance = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (term[i - 1] === word[j - 1] ? 0 : 1),
      );
      if (
        before &&
        i > 1 &&
        j > 1 &&
        term[i - 1] === word[j - 2] &&
        term[i - 2] === word[j - 1]
      )
        distance = Math.min(distance, before[j - 2] + 1);
      current[j] = distance;
    }
    before = previous;
    previous = current;
  }
  return previous[word.length] <= limit;
}

function matchScore(fields, query, terms) {
  const normalized = fields.map(normalize);
  if (normalized.some((field) => field.includes(query))) return 3;
  const text = normalized.join(" ");
  if (terms.every((term) => text.includes(term))) return 2;
  const words = text.split(" ");
  if (
    terms.every((term) => {
      if (text.includes(term)) return true;
      // Numbers are matched exactly: "2023" is not a misspelling of "2024".
      const limit = /\d/.test(term)
        ? 0
        : term.length >= 8
          ? 2
          : term.length >= 4 || (terms.length > 1 && term.length >= 3)
            ? 1
            : 0;
      return words.some((word) => closeWord(term, word, limit));
    })
  )
    return 1;
  return 0;
}

function excerpt(value, query, terms, length) {
  const text = typeof value === "string" ? value : "";
  if (text.length <= length) return text;
  const lower = text.toLocaleLowerCase();
  let match = lower.indexOf(query);
  if (match < 0)
    for (const term of terms) {
      match = lower.indexOf(term);
      if (match >= 0) break;
    }
  if (match < 0)
    for (const word of text.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (
        terms.some((term) =>
          closeWord(term, normalize(word[0]), term.length >= 8 ? 2 : 1),
        )
      ) {
        match = word.index;
        break;
      }
    }
  const start = Math.max(0, (match < 0 ? 0 : match) - 60);
  const end = Math.min(text.length, start + length);
  return `${start ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export async function searchHighlights(
  summaries,
  readRows,
  value,
  cursor,
  cancelled = () => false,
  include = (row) => !row.archived,
  includeAnnotations = false,
) {
  const query = searchQuery(value);
  if (!query) return { results: [], next: null };
  const words = query.split(" ");
  const terms =
    words.length > 1 ? words.filter((word) => !COMMON_WORDS.has(word)) : words;
  if (!terms.length) terms.push(...words);
  if (
    cursor != null &&
    (!Array.isArray(cursor) ||
      cursor.length !== 2 ||
      cursor.some((n) => !Number.isSafeInteger(n) || n < 0))
  )
    throw new Error("Invalid search position.");
  const ordered = [...summaries].sort((a, b) => b.updatedAt - a.updatedAt);
  const results = [];
  for (let group = cursor?.[0] || 0; group < ordered.length; group++) {
    if (cancelled()) return { results: [], next: null };
    const summary = ordered[group];
    const rows = [...(await readRows(summary.conversation))].sort(
      (a, b) => b.createdAt - a.createdAt,
    );
    for (
      let index = group === cursor?.[0] ? cursor[1] : 0;
      index < rows.length;
      index++
    ) {
      if (cancelled()) return { results: [], next: null };
      const row = rows[index];
      if (!include(row)) continue;
      const exact = row.anchor?.exact || "";
      const note = row.note || "";
      const file = row.source?.name || "";
      const score = matchScore(
        [
          exact,
          note,
          file,
          summary.title,
          summary.url,
          ...["heading", "before", "after", "question", "location"].map(
            (field) => row.context?.[field] || "",
          ),
        ],
        query,
        terms,
      );
      if (!score) continue;
      if (results.length === PAGE_SIZE)
        return { results, next: [group, index] };
      results.push({
        id: row.id,
        conversation: row.conversation,
        url: row.url,
        title: row.title,
        color: row.color,
        quote: excerpt(exact, query, terms, 260),
        note: note ? excerpt(note, query, terms, 140) : "",
        sourceName: file,
        closeMatch: score === 1,
        ...(includeAnnotations ? { annotation: row } : {}),
      });
    }
  }
  return { results, next: null };
}
