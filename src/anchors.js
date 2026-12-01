const excluded =
  'script, style, noscript, textarea, input, select, [contenteditable]:not([contenteditable="false"]), [data-ph-ui]';
export function textIndex(root, excludeSelector = "") {
  const nodes = [];
  let text = "";
  const walker = root.ownerDocument.createTreeWalker(root, 4, {
    acceptNode(node) {
      return node.parentElement?.closest(excluded) ||
        (excludeSelector && node.parentElement?.closest(excludeSelector))
        ? 2
        : 1;
    },
  });
  while (walker.nextNode()) {
    const node = walker.currentNode;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  return { text, nodes };
}
export function createAnchor(root, range, excludeSelector = "") {
  const index = textIndex(root, excludeSelector);
  // Intersect each indexed text node, so excluded DOM text never changes offsets.
  let start = null;
  let end = null;
  for (const entry of index.nodes) {
    if (!range.intersectsNode(entry.node)) continue;
    const a = range.startContainer === entry.node ? range.startOffset : 0;
    const b =
      range.endContainer === entry.node ? range.endOffset : entry.node.length;
    if (a === b) continue;
    start ??= entry.start + a;
    end = entry.start + b;
  }
  if (start === null || end === null)
    throw new Error("Select readable page text.");
  return {
    exact: index.text.slice(start, end),
    prefix: index.text.slice(Math.max(0, start - 64), start),
    suffix: index.text.slice(end, end + 64),
    start,
    end,
  };
}
export function locate(text, anchor) {
  const candidates = [];
  let pos = text.indexOf(anchor.exact);
  if (!anchor.exact) return null;
  while (pos !== -1) {
    const end = pos + anchor.exact.length;
    let context = 0;
    for (
      let i = 1;
      i <= anchor.prefix.length && text[pos - i] === anchor.prefix.at(-i);
      i++
    )
      context++;
    for (
      let i = 0;
      i < anchor.suffix.length && text[end + i] === anchor.suffix[i];
      i++
    )
      context++;
    candidates.push({
      start: pos,
      end,
      context,
      distance: Math.abs(pos - anchor.start),
    });
    pos = text.indexOf(anchor.exact, pos + 1);
  }
  candidates.sort((a, b) => b.context - a.context || a.distance - b.distance);
  if (!candidates.length) return null;
  if (
    candidates.length > 1 &&
    candidates[0].context === candidates[1].context &&
    candidates[0].distance === candidates[1].distance
  )
    return null;
  return candidates[0];
}
export function resolveAnchor(root, anchor, excludeSelector = "") {
  const index = textIndex(root, excludeSelector);
  const match = locate(index.text, anchor);
  return rangeFromMatch(root, index, match);
}
function contextSideMatches(text, position, context, direction) {
  let index = direction === 1 ? 0 : context.length - 1;
  for (; index >= 0 && index < context.length; index += direction) {
    const character = context[index];
    if (/\s/u.test(character)) continue;
    while (
      position >= 0 &&
      position < text.length &&
      /\s/u.test(text[position])
    )
      position += direction;
    if (text[position] !== character) return false;
    position += direction;
  }
  return true;
}
// Across messages, offsets have no meaning. Require the exact quotation and all
// surrounding non-whitespace characters. Paragraph formatting can add/remove
// whitespace in context; never normalize the quote or choose among duplicates.
export function contextMatch(text, { exact, prefix = "", suffix = "" }) {
  if (!exact) return { status: "missing" };
  let match = null;
  let foundQuote = false;
  for (
    let start = text.indexOf(exact);
    start !== -1;
    start = text.indexOf(exact, start + 1)
  ) {
    foundQuote = true;
    const end = start + exact.length;
    if (
      !contextSideMatches(text, start - 1, prefix, -1) ||
      !contextSideMatches(text, end, suffix, 1)
    )
      continue;
    if (match) return { status: "ambiguous" };
    match = { status: "matched", start, end };
  }
  return match || { status: foundQuote ? "context-changed" : "missing" };
}
// Page-wide records have no message identity, and a page may show different
// content at one URL. Accept an occurrence whose saved text matches on both
// sides; or on one distinctive side when sameSection(start, end) confirms it
// sits under the same heading as the original, so an edit on the other side
// does not hide the highlight. Duplicates at the best level are ambiguous.
const significant = (text) => text.replace(/\s/gu, "").length;
export function pageMatch(
  text,
  { exact, prefix = "", suffix = "" },
  sameSection = () => false,
) {
  if (!exact) return { status: "missing" };
  let best = 0,
    match = null,
    tie = false,
    found = false;
  for (
    let start = text.indexOf(exact);
    start !== -1;
    start = text.indexOf(exact, start + 1)
  ) {
    found = true;
    const end = start + exact.length;
    const before =
      significant(prefix) >= 16 &&
      contextSideMatches(text, start - 1, prefix, -1);
    const after =
      significant(suffix) >= 16 && contextSideMatches(text, end, suffix, 1);
    const both =
      contextSideMatches(text, start - 1, prefix, -1) &&
      contextSideMatches(text, end, suffix, 1);
    const score = both ? 2 : (before || after) && sameSection(start, end) ? 1 : 0;
    if (!score || score < best) continue;
    if (score === best) tie = true;
    else [best, match, tie] = [score, { status: "matched", start, end }, false];
  }
  if (tie) return { status: "ambiguous" };
  return match || { status: found ? "context-changed" : "missing" };
}
export function rangeFromMatch(root, index, match) {
  if (!match) return null;
  const first = index.nodes.find((e) => e.start + e.node.length > match.start);
  const last = index.nodes.find((e) => e.start + e.node.length >= match.end);
  if (!first || !last) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(first.node, match.start - first.start);
  range.setEnd(last.node, match.end - last.start);
  return range;
}
