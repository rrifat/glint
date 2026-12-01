import { browser } from "./browser.js";
import { countColours } from "./colour-filter.js";
export { COLORS } from "./colors.js";
export const LIBRARY_KEY = "highlight-library-v1";
export function summarize(conversation, rows) {
  const latest = rows.reduce(
    (a, b) => (!a || b.createdAt > a.createdAt ? b : a),
    null,
  );
  return latest
    ? {
        conversation,
        title: latest.title,
        url: latest.url,
        count: rows.length,
        activeCount: rows.filter((row) => !row.archived).length,
        archivedCount: rows.filter((row) => row.archived).length,
        colourCounts: countColours(rows),
        updatedAt: latest.createdAt,
      }
    : null;
}
export const keyFor = (conversation) => `annotations:${conversation}`;
export async function readConversation(conversation) {
  const key = keyFor(conversation);
  return (await browser.storage.local.get(key))[key] || [];
}
export async function loadConversation(conversation, url, title = "") {
  const result = await browser.runtime.sendMessage({
    type: "load",
    conversation,
    url,
    title,
  });
  if (!result?.ok)
    throw new Error(result?.error || "Could not load highlights.");
  return result.rows;
}

// The background refreshes url/title/originalUrl whenever a page loads. Two
// tabs on one conversation with different URLs or titles (split view, a
// #fragment, "(1) Title") would otherwise reload each other forever, each
// reload writing its own metadata back. Only real highlight changes count.
export function highlightsChanged(change) {
  const before = change?.oldValue,
    after = change?.newValue;
  if (!Array.isArray(before) || !Array.isArray(after)) return true;
  if (before.length !== after.length) return true;
  const content = (row) => {
    const { url: _url, title: _title, originalUrl: _originalUrl, ...rest } = row;
    return JSON.stringify(rest);
  };
  return before.some((row, index) => content(row) !== content(after[index]));
}
