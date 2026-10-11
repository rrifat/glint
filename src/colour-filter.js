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
    if (isColor(colour) && typeof label === "string" && label.trim())
      labels[colorValue(colour)] = label.trim().slice(0, 64);
  return labels;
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
