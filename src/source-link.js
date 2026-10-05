import { REVIEW_EVENTS_KEY } from "./review-data.js";
import { MEMBERSHIPS_KEY, membershipId } from "./organisation-data.js";
import { browser } from "./browser.js";
import { adapterFor } from "./adapters.js";
import { legacySource } from "./sources.js";
import { keyFor, readConversation, LIBRARY_KEY, summarize } from "./storage.js";
import { validateBackup } from "./transfer.js";

// Serialized by the background. Preview is held in the card, never globally.
export async function linkSource(msg, sender, commit) {
  if (sender?.url?.split("?")[0] !== browser.runtime.getURL("sidebar.html"))
    throw new Error("Choose a source from Glint’s popup or sidebar.");
  const { target } = msg;
  if (
    !target ||
    !Number.isInteger(target.tabId) ||
    typeof target.url !== "string" ||
    !/^https?:\/\//.test(target.url) ||
    adapterFor(target.url).identity(target.url) !== target.conversation ||
    !["document", "conversation"].includes(msg.destination)
  )
    throw new Error("The target page changed. Preview again.");
  const tab = await browser.tabs.get(target.tabId);
  if (tab.url !== target.url)
    throw new Error("The target page changed. Preview again.");
  const rows = await readConversation(target.conversation);
  const index = rows.findIndex((r) => r.id === msg.id);
  const row = rows[index];
  if (!row || !legacySource(row))
    throw new Error(
      "This highlight was changed or already linked. Refresh and try again.",
    );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(row)),
  );
  const revision = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const match = await browser.tabs.sendMessage(target.tabId, {
    type: "source-link-match",
    url: target.url,
    conversation: target.conversation,
    destination: msg.destination,
    anchor: row.anchor,
  });
  if (!match?.ok)
    throw new Error(match?.reason || "Reload the page and preview again.");
  if (
    match.scope !== msg.destination ||
    match.anchor?.exact !== row.anchor.exact
  )
    throw new Error("Invalid source preview. Reload the extension and page.");
  const stamp = {
    revision,
    document: match.document,
    scope: match.scope,
    source: match.source || null,
    anchor: match.anchor,
  };
  if (msg.type === "source-link-preview")
    return { stamp, name: match.source?.name || "Conversation messages" };
  if (JSON.stringify(stamp) !== JSON.stringify(msg.stamp))
    throw new Error(
      "The file, passage or highlight changed. Preview again before linking.",
    );
  if ((await browser.tabs.get(target.tabId)).url !== target.url)
    throw new Error("The page changed. Preview again.");
  // A replacement ID allows the existing sync protocol to atomically queue a
  // deletion plus a new record; offline edits cannot undo the chosen source.
  const replacement = validateBackup({
    format: "glint-backup",
    version: 5,
    reviewEvents: [],
    collections: [],
    memberships: [],
    annotations: [
      {
        ...row,
        id: crypto.randomUUID(),
        messageId: null,
        scope: match.scope,
        ...(match.source ? { source: match.source } : {}),
        anchor: match.anchor,
      },
    ],
  })[0];
  rows.splice(index, 1, replacement);
  const changes = { [keyFor(target.conversation)]: rows };
  const events =
    (await browser.storage.local.get(REVIEW_EVENTS_KEY))[REVIEW_EVENTS_KEY] ||
    [];
  const movedEvents = events.filter(
    (e) => e.conversation === row.conversation && e.highlightId === row.id,
  );
  if (movedEvents.length)
    changes[REVIEW_EVENTS_KEY] = [
      ...events,
      ...movedEvents.map((e) => ({
        ...e,
        id: crypto.randomUUID(),
        highlightId: replacement.id,
      })),
    ];
  const memberships =
    (await browser.storage.local.get(MEMBERSHIPS_KEY))[MEMBERSHIPS_KEY] || [];
  const moved = memberships.filter(
    (m) =>
      m.active &&
      m.conversation === row.conversation &&
      m.highlightId === row.id,
  );
  if (moved.length)
    changes[MEMBERSHIPS_KEY] = [
      ...memberships.map((m) =>
        moved.includes(m) ? { ...m, active: false, updatedAt: Date.now() } : m,
      ),
      ...moved.map((m) => ({
        ...m,
        highlightId: replacement.id,
        id: membershipId(m.conversation, replacement.id, m.collectionId),
        updatedAt: Date.now(),
      })),
    ];
  const library = (await browser.storage.local.get(LIBRARY_KEY))[LIBRARY_KEY];
  if (library)
    changes[LIBRARY_KEY] = [
      ...library.filter((r) => r.conversation !== target.conversation),
      summarize(target.conversation, rows),
    ];
  await commit(changes);
  return { id: replacement.id };
}
