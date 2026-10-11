// Read presentation wrappers only. JSON values, source text and request IDs
// stay unchanged; learning-exchange validates every returned envelope.
const MAX_BLOCKS = 32;
const unreadable = () =>
  new Error(
    "This reply contains invalid JSON. Ask your assistant to resend the study-sheet result using the copied request. You don't need to repair the code. Nothing was applied.",
  );
const incomplete = () =>
  new Error(
    "The reply looks cut off. Copy the complete reply from your assistant, including the end of its code block. Nothing was applied.",
  );
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    throw unreadable();
  }
};
const append = (blocks, value) => {
  // A top-level array of complete envelopes is a presentation variant.
  // Entries without request metadata still fail the envelope validation.
  const next = Array.isArray(value) ? value : [value];
  if (blocks.length + next.length > MAX_BLOCKS)
    throw new Error(
      "The reply contains too many result blocks. Ask for one combined result with at most 32 entries. Nothing was applied.",
    );
  blocks.push(...next);
};

function readValues(text, blocks) {
  let start = -1,
    quoted = false,
    escaped = false;
  const closing = [];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (start < 0) {
      let array = false;
      if (char === "[") {
        let next = index + 1;
        while (next < text.length && /\s/u.test(text[next])) next++;
        array = text[next] === "{" || text[next] === "[";
      }
      if (char === "{" || array) {
        start = index;
        closing.push(char === "{" ? "}" : "]");
      } else if (char === "}") throw unreadable();
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[")
      closing.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") {
      if (closing.pop() !== char) throw unreadable();
      if (!closing.length) {
        append(blocks, parse(text.slice(start, index + 1)));
        start = -1;
      }
    }
  }
  if (start >= 0) throw incomplete();
}

export function readReplyBlocks(text) {
  // Common case: exact JSON copied using the assistant's code-copy button.
  try {
    const blocks = [];
    append(blocks, JSON.parse(text));
    return blocks;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }

  const blocks = [],
    lines = text.split(/\r?\n/u);
  let fence,
    content = [];
  const readPlain = () => {
    const plain = content.join("\n");
    content = [];
    readValues(plain, blocks);
  };
  for (const line of lines) {
    const marker = line.match(/^[\t ]*(`{3,}|~{3,})(.*)$/u);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      ) {
        append(blocks, parse(content.join("\n")));
        content = [];
        fence = undefined;
      } else content.push(line);
    } else if (marker) {
      readPlain();
      fence = marker[1];
    } else content.push(line);
  }
  if (fence) throw incomplete();
  readPlain();
  if (!blocks.length)
    throw new Error(
      "No Glint study-sheet result was found in this reply. Paste Glint's Copy request into your AI assistant first, then bring its generated reply back here. Nothing was applied.",
    );
  return blocks;
}
