import { validateReview } from "./review-data.js";
import {
  COLLECTIONS_KEY,
  MEMBERSHIPS_KEY,
  membershipId,
  validateCollection,
  validateMembership,
} from "./organisation-data.js";
import { keyFor } from "./storage.js";
import { backgroundFeatures } from "./background-features.js";

// Called from the background's serialized queue; returns one atomic commit.
export async function organisationChanges(storage, msg, now = Date.now()) {
  const data = await storage.get([COLLECTIONS_KEY, MEMBERSHIPS_KEY]);
  const collections = data[COLLECTIONS_KEY] || [];
  const memberships = data[MEMBERSHIPS_KEY] || [];
  if (msg.action === "read")
    return {
      changes: {},
      collections,
      memberships,
      capabilities: backgroundFeatures,
    };
  if (msg.action === "save-highlight") {
    if (
      typeof msg.conversation !== "string" ||
      typeof msg.highlightId !== "string" ||
      typeof msg.note !== "string" ||
      // Omitted collectionIds leave earlier topic memberships untouched.
      (msg.collectionIds !== undefined && !Array.isArray(msg.collectionIds)) ||
      (msg.collectionIds ?? []).some(
        (id) =>
          typeof id !== "string" ||
          !collections.some((c) => c.id === id && !c.deleted),
      )
    )
      throw new Error("Invalid highlight organisation.");
    const key = keyFor(msg.conversation);
    const rows = (await storage.get(key))[key] || [];
    const index = rows.findIndex((row) => row.id === msg.highlightId);
    if (index < 0) throw new Error("This highlight no longer exists.");
    const updated = [...rows];
    updated[index] = {
      ...rows[index],
      note: msg.note,
      ...(msg.review !== undefined
        ? { review: validateReview(msg.review) }
        : {}),
    };
    if (msg.collectionIds === undefined) return { changes: { [key]: updated } };
    const desired = new Set(msg.collectionIds);
    const next = memberships.map((row) =>
      row.conversation === msg.conversation &&
      row.highlightId === msg.highlightId &&
      row.active !== desired.has(row.collectionId)
        ? { ...row, active: desired.has(row.collectionId), updatedAt: now }
        : row,
    );
    for (const collectionId of desired) {
      const id = membershipId(msg.conversation, msg.highlightId, collectionId);
      if (!next.some((row) => row.id === id))
        next.push(
          validateMembership({
            id,
            conversation: msg.conversation,
            highlightId: msg.highlightId,
            collectionId,
            active: true,
            updatedAt: now,
          }),
        );
    }
    return { changes: { [key]: updated, [MEMBERSHIPS_KEY]: next } };
  }
  if (["create", "edit", "delete"].includes(msg.action)) {
    const index = collections.findIndex(
      (row) => row.id === msg.id && !row.deleted,
    );
    if (msg.action !== "create" && index < 0)
      throw new Error("This collection no longer exists.");
    const previous = index >= 0 ? collections[index] : null;
    const next = validateCollection({
      id: msg.action === "create" ? crypto.randomUUID() : previous.id,
      name:
        msg.action === "delete"
          ? previous.name
          : (msg.name ?? previous?.name ?? "").trim(),
      description: msg.description ?? previous?.description ?? "",
      updatedAt: now,
      deleted: msg.action === "delete",
    });
    if (
      !next.deleted &&
      collections.some(
        (row) =>
          !row.deleted &&
          row.id !== next.id &&
          row.name.toLowerCase() === next.name.toLowerCase(),
      )
    )
      throw new Error("A collection with this name already exists.");
    const rows = [...collections];
    if (previous) rows[index] = next;
    else rows.push(next);
    const changes = { [COLLECTIONS_KEY]: rows };
    if (next.deleted)
      changes[MEMBERSHIPS_KEY] = memberships.map((row) =>
        row.collectionId === next.id && row.active
          ? { ...row, active: false, updatedAt: now }
          : row,
      );
    return { changes, collection: next };
  }
  if (msg.action === "membership") {
    if (
      typeof msg.conversation !== "string" ||
      typeof msg.highlightId !== "string" ||
      typeof msg.active !== "boolean"
    )
      throw new Error("Invalid collection membership.");
    if (!collections.some((row) => row.id === msg.collectionId && !row.deleted))
      throw new Error("This collection no longer exists.");
    const key = keyFor(msg.conversation);
    if (
      !((await storage.get(key))[key] || []).some(
        (row) => row.id === msg.highlightId,
      )
    )
      throw new Error("This highlight no longer exists.");
    const next = validateMembership({
      id: membershipId(msg.conversation, msg.highlightId, msg.collectionId),
      conversation: msg.conversation,
      highlightId: msg.highlightId,
      collectionId: msg.collectionId,
      active: msg.active,
      updatedAt: now,
    });
    const index = memberships.findIndex((row) => row.id === next.id);
    const rows = [...memberships];
    if (index < 0) rows.push(next);
    else rows[index] = next;
    return { changes: { [MEMBERSHIPS_KEY]: rows } };
  }
  throw new Error("Unknown collection operation.");
}

export async function removeHighlightMemberships(
  storage,
  changes,
  conversation,
  id,
) {
  const memberships =
    changes[MEMBERSHIPS_KEY] ??
    (await storage.get(MEMBERSHIPS_KEY))[MEMBERSHIPS_KEY] ??
    [];
  if (
    memberships.some(
      (row) =>
        row.conversation === conversation &&
        row.highlightId === id &&
        row.active,
    )
  )
    changes[MEMBERSHIPS_KEY] = memberships.map((row) =>
      row.conversation === conversation && row.highlightId === id && row.active
        ? { ...row, active: false, updatedAt: Date.now() }
        : row,
    );
}
