import { COLORS, isColor, colorValue, colorName } from "./colors.js";

export const COLOUR_LABELS_KEY = "glint-colour-labels-v1";

export function matchesColour(row, colour = "") {
  return (
    !colour ||
    (isColor(colour) &&
      isColor(row.color) &&
      colorValue(row.color) === colorValue(colour))
  );
}

export function normaliseColourLabels(value) {
  const labels = {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    return labels;
  for (const [colour, label] of Object.entries(value).slice(0, 128))
    if (isColor(colour) && typeof label === "string" && clipLabel(label))
      labels[colorValue(colour)] = clipLabel(label);
  return labels;
}

// At most 64 UTF-16 units without splitting a character; the Mac helper
// enforces the same limit.
export function clipLabel(value) {
  let out = "";
  for (const character of String(value).trim()) {
    if (out.length + character.length > 64) break;
    out += character;
  }
  return out.trim();
}

export function colourCaption(colour, labels = {}) {
  const canonical = colorValue(colour);
  const named = COLORS.find((item) => colorValue(item) === canonical);
  const name = colorName(named || canonical);
  return labels[canonical] ? `${name} · ${labels[canonical]}` : name;
}

// Derived library metadata, never a change to an annotation or its colour.
export function countColours(rows) {
  const counts = {};
  for (const row of rows) {
    if (!isColor(row.color)) continue;
    const colour = colorValue(row.color);
    counts[colour] ||= { active: 0, archived: 0 };
    counts[colour][row.archived ? "archived" : "active"]++;
  }
  return counts;
}

export function summaryCount(summary, archive = "active", colour = "") {
  if (colour && summary.colourCounts) {
    const counts = summary.colourCounts[colorValue(colour)];
    if (!counts) return 0;
    return archive === "all"
      ? counts.active + counts.archived
      : counts[archive];
  }
  return archive === "all"
    ? summary.count
    : archive === "archived"
      ? summary.archivedCount || 0
      : (summary.activeCount ?? summary.count);
}

export function inScope(
  row,
  { archive = "active", source = "", colour = "" } = {},
) {
  if (archive !== "all" && Boolean(row.archived) !== (archive === "archived"))
    return false;
  if (source && row.conversation !== source) return false;
  return matchesColour(row, colour);
}

// The colour's own name when the user gave it one, otherwise its plain name.
export function colourTitle(colour, labels = {}) {
  const canonical = colorValue(colour);
  const named = COLORS.find((item) => colorValue(item) === canonical);
  return labels[canonical] || colorName(named || canonical);
}
