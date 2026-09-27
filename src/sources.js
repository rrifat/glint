// Persist the provider's file key, never the transient panel DOM id or a URL
// carrying download credentials. Unknown viewer shapes fail closed.
export const FILE_PANELS = '[role="tabpanel"][data-tab-id^="chatgpt-file:"]';
export const CHATGPT_PREVIEWS = `${FILE_PANELS}, [data-app-shell-focus-area="right-panel"]`;

export function fileSource(key, conversation) {
  if (typeof key !== "string" || key.length > 4096) return null;
  const match = key.match(
    /^chatgpt-file:([^:\s]+):([^:\s]+):(\d+):([^\r\n]+)$/,
  );
  if (!match || conversation !== `chatgpt:conversation:${match[1]}`)
    return null;
  return { kind: "chatgpt-file", key, name: match[4] };
}

export function validSource(row) {
  if (row.scope === "document") {
    const source = fileSource(row.source?.key, row.conversation);
    return (
      !!source &&
      row.provider === "chatgpt" &&
      row.messageId === null &&
      row.source?.kind === source.kind &&
      row.source?.name === source.name
    );
  }
  return (
    row.source === undefined &&
    (row.scope !== "conversation" ||
      (row.provider === "chatgpt" &&
        row.messageId === null &&
        row.conversation.startsWith("chatgpt:conversation:")))
  );
}

export function legacySource(row) {
  return (
    row.scope === "page" &&
    row.conversation?.startsWith("chatgpt:conversation:")
  );
}

export function needsSourceSchema(row) {
  return row.scope === "document" || row.scope === "conversation";
}
