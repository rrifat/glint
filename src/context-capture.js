// Readable snapshots are independent of the exact restoration anchor.
const excluded =
  'script,style,noscript,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[data-ph-ui],[hidden],[aria-hidden="true"],nav,header,footer';
const paragraphs = "p,li,pre,blockquote";
function readable(node, scope, extra) {
  if (
    !scope.contains(node) ||
    node.closest(excluded) ||
    (extra && node.closest(extra))
  )
    return false;
  for (let parent = node; parent; parent = parent.parentElement) {
    const style = node.ownerDocument.defaultView.getComputedStyle(parent);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    )
      return false;
    if (parent === scope) break;
  }
  return true;
}
function boundedText(node, limit, extra) {
  const walker = node.ownerDocument.createTreeWalker(node, 4);
  let result = "",
    count = 0;
  while (walker.nextNode()) {
    const text = walker.currentNode;
    if (!readable(text.parentElement, node, extra)) continue;
    for (const char of text.data) {
      if (count === limit) return { text: result.trim(), truncated: true };
      result += char;
      count++;
    }
  }
  return { text: result.trim(), truncated: false };
}
// The readable paragraph before/after a range and the last heading above it.
function neighbours(container, range, exclude) {
  let before, after, heading;
  for (const node of container.querySelectorAll(
    `${paragraphs},h1,h2,h3,h4,h5,h6`,
  )) {
    if (!readable(node, container, exclude)) continue;
    const position = node.ownerDocument.createRange();
    position.selectNodeContents(node);
    if (position.compareBoundaryPoints(1, range) <= 0) {
      if (/^H[1-6]$/.test(node.tagName)) heading = node;
      else before = node;
    } else if (
      !after &&
      position.compareBoundaryPoints(3, range) >= 0 &&
      !/^H[1-6]$/.test(node.tagName)
    )
      after = node;
  }
  return { before, after, heading };
}
const pageContainer = (root, range) => {
  const start =
    range.startContainer.nodeType === 1
      ? range.startContainer
      : range.startContainer.parentElement;
  return start?.closest("article,main") || root;
};
// The heading a page-scope snapshot would record for this range, so restoration
// can check that a candidate sits in the same section as the original.
export function pageHeading(root, range, exclude = "") {
  try {
    const { heading } = neighbours(pageContainer(root, range), range, exclude);
    return heading ? boundedText(heading, 1000, exclude).text : "";
  } catch {
    return "";
  }
}
export function captureContext({
  root,
  range,
  scope,
  exclude = "",
  source,
  provider = "web",
  questionRoot = null,
  capturedAt = Date.now(),
}) {
  const snapshot = {
    capturedAt,
    method: source ? "document" : provider === "web" ? "generic" : "provider",
    status: "missing",
    truncated: [],
  };
  try {
    if (provider !== "web" && scope !== "message" && scope !== "document")
      return snapshot;
    // Generic context stays inside the selected article/main where available.
    // Provider context stays inside the identified message or file; no branch guessing.
    const start =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    const container = scope === "page" ? pageContainer(root, range) : root;
    if (
      !container.contains(range.endContainer) ||
      !readable(start, container, exclude)
    )
      return snapshot;
    const add = (field, node) => {
      if (!node) return;
      const value = boundedText(node, 1000, exclude);
      if (value.text) snapshot[field] = value.text;
      if (value.truncated) snapshot.truncated.push(field);
    };
    const { before, after, heading } = neighbours(container, range, exclude);
    add("heading", heading);
    add("before", before);
    add("after", after);
    if (
      questionRoot &&
      !source &&
      readable(questionRoot, questionRoot, exclude)
    ) {
      const question = boundedText(questionRoot, 2000, exclude);
      if (question.text) snapshot.question = question.text;
      if (question.truncated) snapshot.truncated.push("question");
    }
    // A validated file name is a genuine location; never invent PDF page numbers.
    if (source?.name) {
      const chars = Array.from(source.name);
      snapshot.location = chars.slice(0, 1000).join("");
      if (chars.length > 1000) snapshot.truncated.push("location");
    }
    snapshot.status =
      snapshot.before && snapshot.after && !snapshot.truncated.length
        ? "complete"
        : Object.keys(snapshot).some((key) =>
              ["heading", "before", "after", "question", "location"].includes(
                key,
              ),
            )
          ? "partial"
          : "missing";
    return snapshot;
  } catch {
    // Context failure must never prevent saving the selected passage.
    return {
      capturedAt,
      method: snapshot.method,
      status: "missing",
      truncated: [],
    };
  }
}
