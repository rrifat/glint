import { checkLearningRow, learningMarkdown } from "./learning-data.js";
import { REVIEW_EVENTS_KEY, validateReviewEvent } from "./review-data.js";
import {
  COLLECTIONS_KEY,
  MEMBERSHIPS_KEY,
  hasOrganisation,
  validateOrganisationFields,
  validateOrganisation,
  membershipId,
} from "./organisation-data.js";
import { isColor } from "./colors.js";
import { COLOUR_LABELS_KEY, normaliseColourLabels } from "./colour-filter.js";
import { keyFor, LIBRARY_KEY, summarize } from "./storage.js";
import { normalizeAnnotation } from "./identity-migration.js";
import { needsSourceSchema, validSource } from "./sources.js";

export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
const FORMAT = "glint-backup";

export function createBackup(data) {
  const annotations = Object.entries(data)
    .filter(([key]) => key.startsWith("annotations:"))
    .flatMap(([, rows]) => rows);
  const references = new Set(
    annotations.map((row) => JSON.stringify([row.conversation, row.id])),
  );
  const memberships = (data[MEMBERSHIPS_KEY] || []).filter((row) =>
    references.has(JSON.stringify([row.conversation, row.highlightId])),
  );
  const collections = data[COLLECTIONS_KEY] || [];
  const organisation =
    annotations.some(hasOrganisation) ||
    collections.length ||
    memberships.length ||
    (data[REVIEW_EVENTS_KEY] || []).some((e) =>
      references.has(JSON.stringify([e.conversation, e.highlightId])),
    );
  const colourLabels = normaliseColourLabels(data[COLOUR_LABELS_KEY]);
  return {
    format: FORMAT,
    // Optional at every version; older Glint releases ignore it.
    ...(Object.keys(colourLabels).length ? { colourLabels } : {}),
    ...(organisation ? { collections, memberships } : {}),
    // Older Glint versions must not discard the conservative recovery policy.
    ...(annotations.some((row) => row.review || row.learningSheet) ||
    (data[REVIEW_EVENTS_KEY] || []).some((e) =>
      references.has(JSON.stringify([e.conversation, e.highlightId])),
    )
      ? {
          reviewEvents: (data[REVIEW_EVENTS_KEY] || []).filter((e) =>
            references.has(JSON.stringify([e.conversation, e.highlightId])),
          ),
        }
      : {}),
    version:
      annotations.some((row) => row.learningSheet) || (data[REVIEW_EVENTS_KEY] || []).some((e) => e.cardId && references.has(JSON.stringify([e.conversation, e.highlightId]))) ? 6 :
      annotations.some((row) => row.review || row.learningSheet) ||
      (data[REVIEW_EVENTS_KEY] || []).some((e) =>
        references.has(JSON.stringify([e.conversation, e.highlightId])),
      )
        ? 5
        : organisation
          ? 4
          : annotations.some(needsSourceSchema)
            ? 3
            : annotations.some((row) => row.recovery)
              ? 2
              : 1,
    exportedAt: new Date().toISOString(),
    annotations,
  };
}

export function validateBackup(backup) {
  if (
    backup?.format !== FORMAT ||
    ![1, 2, 3, 4, 5, 6].includes(backup.version) ||
    !Array.isArray(backup.annotations)
  )
    throw new Error("Choose a Glint JSON backup (version 1–6).");
  if (
    backup.colourLabels !== undefined &&
    (!backup.colourLabels ||
      typeof backup.colourLabels !== "object" ||
      Array.isArray(backup.colourLabels))
  )
    throw new Error("The backup's colour names are invalid. Nothing was imported.");
  if (
    backup.version < 4 &&
    (backup.collections !== undefined || backup.memberships !== undefined)
  )
    throw new Error("Organisation data needs a version 4 Glint backup.");
  if (
    backup.annotations.length > 20000 ||
    new TextEncoder().encode(JSON.stringify(backup)).length > MAX_BACKUP_BYTES
  )
    throw new Error(
      "This backup exceeds the import limit (10 MB or 20,000 highlights).",
    );
  const annotations = backup.annotations.map((row, index) => {
    const invalid = () => {
      throw new Error(
        `Highlight ${index + 1} is invalid. Nothing was imported.`,
      );
    };
    if (!row || typeof row !== "object") invalid();
    for (const field of [
      "id",
      "conversation",
      "provider",
      "scope",
      "url",
      "title",
      "note",
    ]) {
      if (typeof row[field] !== "string") invalid();
    }
    if (
      !row.id ||
      !row.conversation ||
      !isColor(row.color) ||
      !["page", "message", "document", "conversation"].includes(row.scope) ||
      !validSource(row) ||
      (needsSourceSchema(row) && backup.version < 3) ||
      (hasOrganisation(row) && backup.version < 4) ||
      (row.learningSheet !== undefined && backup.version < 6) ||
      !(row.messageId === null || typeof row.messageId === "string") ||
      !Number.isFinite(row.createdAt) ||
      row.createdAt < 0 ||
      !Number.isFinite(new Date(row.createdAt).getTime())
    )
      invalid();
    try {
      if (!["http:", "https:"].includes(new URL(row.url).protocol)) invalid();
      if (
        row.originalUrl !== undefined &&
        (typeof row.originalUrl !== "string" ||
          !["http:", "https:"].includes(new URL(row.originalUrl).protocol))
      )
        invalid();
    } catch {
      invalid();
    }
    const a = row.anchor;
    if (
      row.recovery !== undefined &&
      (!row.recovery ||
        typeof row.recovery.conversation !== "string" ||
        !row.recovery.conversation ||
        typeof row.recovery.id !== "string" ||
        !row.recovery.id ||
        !["page", "conversation", "document"].includes(row.scope) ||
        row.messageId !== null)
    )
      invalid();
    if (
      !a ||
      typeof a.exact !== "string" ||
      !a.exact.trim() ||
      typeof a.prefix !== "string" ||
      typeof a.suffix !== "string" ||
      !Number.isSafeInteger(a.start) ||
      !Number.isSafeInteger(a.end) ||
      a.start < 0 ||
      a.end - a.start !== a.exact.length
    )
      invalid();
    // Copy the storage schema explicitly; never merge arbitrary imported object properties.
    const normalized = normalizeAnnotation({
      ...validateOrganisationFields(row),
      id: row.id,
      conversation: row.conversation,
      provider: row.provider,
      messageId: row.messageId,
      scope: row.scope,
      ...(row.source
        ? {
            source: {
              kind: row.source.kind,
              key: row.source.key,
              name: row.source.name,
            },
          }
        : {}),
      url: row.url,
      ...(row.recovery
        ? {
            recovery: {
              conversation: row.recovery.conversation,
              id: row.recovery.id,
            },
          }
        : {}),
      ...(row.originalUrl !== undefined
        ? { originalUrl: row.originalUrl }
        : {}),
      title: row.title,
      note: row.note,
      color: row.color,
      createdAt: row.createdAt,
      anchor: {
        exact: a.exact,
        prefix: a.prefix,
        suffix: a.suffix,
        start: a.start,
        end: a.end,
      },
    });
    if (!validSource(normalized)) invalid();
    if (normalized.learningSheet) checkLearningRow(normalized);
    return normalized;
  });
  if (backup.version >= 4) validateBackupOrganisation(backup, annotations);
  if (backup.version >= 5) validateReviewEvents(backup, annotations);
  else if (backup.annotations.some((row) => row.review !== undefined))
    throw new Error("Review data requires backup format 5.");
  return annotations;
}

function validateBackupOrganisation(backup, annotations) {
  const metadata = validateOrganisation(backup, backup.annotations);
  const remap = new Map(
    backup.annotations.map((row, index) => [
      JSON.stringify([row.conversation, row.id]),
      annotations[index].conversation,
    ]),
  );
  const memberships = metadata.memberships.map((row) => {
    const conversation = remap.get(
      JSON.stringify([row.conversation, row.highlightId]),
    );
    return {
      ...row,
      conversation,
      id: membershipId(conversation, row.highlightId, row.collectionId),
    };
  });
  return validateOrganisation({ ...backup, memberships }, annotations);
}

function validateReviewEvents(backup, annotations) {
  if (
    !Array.isArray(backup.reviewEvents) ||
    backup.reviewEvents.length > 100000
  )
    throw new Error("Invalid review events.");
  const references = new Set(
    annotations.map((row) => JSON.stringify([row.conversation, row.id])),
  );
  if (backup.version < 6 && backup.reviewEvents.some((e) => e.cardId !== undefined)) throw new Error("Study card events require backup format 6.");
  const events = backup.reviewEvents.map(validateReviewEvent).map((event) => {
    const original = backup.annotations.find(
      (row) =>
        row.conversation === event.conversation && row.id === event.highlightId,
    );
    if (!original)
      throw new Error("Review event refers to a missing highlight.");
    const canonical = normalizeAnnotation(original);
    return { ...event, conversation: canonical.conversation };
  });
  if (
    new Set(events.map((e) => e.id)).size !== events.length ||
    events.some(
      (e) => !references.has(JSON.stringify([e.conversation, e.highlightId])),
    )
  )
    throw new Error("Invalid review event references.");
  return events;
}

export async function importChanges(backup, readAll) {
  const imported = validateBackup(backup);
  const events =
    backup.version >= 5 ? validateReviewEvents(backup, imported) : [];
  const data = await readAll();
  const changes = {};
  const ids = new Map();
  let added = 0,
    skipped = 0;
  for (const row of imported) {
    const key = keyFor(row.conversation);
    if (!ids.has(key))
      ids.set(key, new Set((data[key] || []).map((a) => a.id)));
    if (ids.get(key).has(row.id)) {
      skipped++;
      continue;
    }
    changes[key] ??= [...(data[key] || [])];
    changes[key].push(row);
    ids.get(key).add(row.id);
    added++;
  }
  if (events.length) {
    const existing = [...(data[REVIEW_EVENTS_KEY] || [])];
    for (const event of events) {
      const old = existing.find((e) => e.id === event.id);
      if (old && JSON.stringify(old) !== JSON.stringify(event))
        throw new Error("Conflicting review event ID. Nothing was imported.");
      if (!old) existing.push(event);
    }
    if (existing.length !== (data[REVIEW_EVENTS_KEY] || []).length)
      changes[REVIEW_EVENTS_KEY] = existing;
  }
  // Names already set in this browser win; the backup only fills gaps.
  const labels = normaliseColourLabels(data[COLOUR_LABELS_KEY]);
  let labelsAdded = 0;
  for (const [colour, label] of Object.entries(
    normaliseColourLabels(backup.colourLabels),
  ))
    if (!labels[colour] && Object.keys(labels).length < 128) {
      labels[colour] = label;
      labelsAdded++;
    }
  if (labelsAdded) changes[COLOUR_LABELS_KEY] = labels;
  let collectionsAdded = 0,
    membershipsAdded = 0;
  if (backup.version >= 4) {
    const incoming = validateBackupOrganisation(backup, imported);
    const collections = [...(data[COLLECTIONS_KEY] || [])];
    const memberships = [...(data[MEMBERSHIPS_KEY] || [])];
    const map = new Map();
    for (const row of incoming.collections) {
      let id = row.id;
      const existing = collections.find((item) => item.id === id);
      if (
        existing &&
        (existing.name !== row.name ||
          existing.description !== row.description ||
          existing.deleted !== row.deleted)
      ) {
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(
            JSON.stringify([row.id, row.name, row.description, row.deleted]),
          ),
        );
        id =
          "import-" +
          [...new Uint8Array(digest)]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
      }
      map.set(row.id, id);
      if (!collections.some((item) => item.id === id)) {
        collections.push({ ...row, id });
        collectionsAdded++;
      }
    }
    const membershipIds = new Set(memberships.map((row) => row.id));
    for (const row of incoming.memberships) {
      const collectionId = map.get(row.collectionId);
      const id = membershipId(row.conversation, row.highlightId, collectionId);
      if (!membershipIds.has(id)) {
        memberships.push({ ...row, id, collectionId });
        membershipIds.add(id);
        membershipsAdded++;
      }
    }
    if (collectionsAdded) changes[COLLECTIONS_KEY] = collections;
    if (membershipsAdded) changes[MEMBERSHIPS_KEY] = memberships;
  }
  if (added)
    changes[LIBRARY_KEY] = Object.entries({ ...data, ...changes })
      .filter(([key]) => key.startsWith("annotations:"))
      .map(([key, rows]) => summarize(key.slice("annotations:".length), rows))
      .filter(Boolean);
  return {
    changes,
    added,
    skipped,
    collectionsAdded,
    membershipsAdded,
    labelsAdded,
  };
}

const markdown = (text) =>
  String(text).replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, "\\$&");
export function readableExport(backup, format = "txt") {
  const md = format === "md";
  const escape = md ? markdown : String;
  const lines = [
    md ? "# Glint highlights" : "Glint highlights",
    "",
    `Exported: ${backup.exportedAt}`,
    "",
    "A snapshot of saved highlights and notes. New changes require another export.",
    "",
  ];
  const groups = new Map();
  for (const row of backup.annotations) {
    if (!groups.has(row.conversation)) groups.set(row.conversation, []);
    groups.get(row.conversation).push(row);
  }
  for (const rows of groups.values()) {
    lines.push(
      `${md ? "## " : ""}${escape((rows[0].title || rows[0].url).replace(/[\r\n]+/g, " "))}`,
      "",
    );
    for (const row of rows) {
      lines.push(
        ...row.anchor.exact
          .split("\n")
          .map((line) => `${md ? "> " : ""}${escape(line)}`),
        "",
      );
      if (row.learningSheet) lines.push(learningMarkdown(row, row.learningSheet), "");
      if (row.note) lines.push(`Note: ${escape(row.note)}`, "");
      if (row.source) lines.push(`Document: ${escape(row.source.name)}`, "");
      lines.push(
        `Source: ${escape(row.url)}`,
        `Colour: ${escape(row.color)}`,
        `Saved: ${new Date(row.createdAt).toISOString()}`,
        "",
        "---",
        "",
      );
    }
  }
  if (!backup.annotations.length)
    lines.push("No highlights in this selection.", "");
  return lines.join("\n");
}
