import { browser } from "./browser.js";
import { readConversation, keyFor } from "./storage.js";
import { validateContext } from "./organisation-data.js";
// The serial mutation owner calls this; preview state remains in the card.
export async function enrichContext(msg, sender, commit) {
  if (sender?.url?.split("?")[0] !== browser.runtime.getURL("sidebar.html"))
    throw new Error("Capture context from Glint’s popup or sidebar.");
  const target = msg.target;
  if (
    !target ||
    !Number.isInteger(target.tabId) ||
    typeof target.conversation !== "string" ||
    !/^https?:\/\//.test(target.url)
  )
    throw new Error("Return to the original page first.");
  if ((await browser.tabs.get(target.tabId)).url !== target.url)
    throw new Error("The page changed. Preview again.");
  const rows = await readConversation(target.conversation),
    index = rows.findIndex((row) => row.id === msg.id),
    row = rows[index];
  if (!row) throw new Error("This highlight no longer exists.");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(row)),
  );
  const revision = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const result = await browser.tabs.sendMessage(target.tabId, {
    type: "context-capture",
    url: target.url,
    conversation: target.conversation,
    id: row.id,
  });
  if (!result?.ok)
    throw new Error(result?.reason || "The saved passage is unavailable.");
  const context = validateContext(result.context);
  const stamp = {
    revision,
    document: result.document,
    source: row.source?.key || null,
    context: { ...context, capturedAt: 0 },
  };
  if (msg.type === "context-preview") return { stamp, context };
  if (JSON.stringify(stamp) !== JSON.stringify(msg.stamp))
    throw new Error(
      "The highlight or available context changed. Preview again.",
    );
  if ((await browser.tabs.get(target.tabId)).url !== target.url)
    throw new Error("The page changed. Preview again.");
  rows[index] = { ...row, context };
  await commit({ [keyFor(target.conversation)]: rows });
  return { context };
}
