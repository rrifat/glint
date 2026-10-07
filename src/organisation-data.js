import { validateLearningSheet } from "./learning-data.js";
import { validateReview } from "./review-data.js";
// Canonical organisation fields only; local drafts and model settings are separate.
export const COLLECTIONS_KEY = "glint-collections-v1";
export const MEMBERSHIPS_KEY = "glint-memberships-v1";
export const ORGANISATION_SCHEMA_KEY = "glint-organisation-schema";
export const ORGANISATION_BACKUP_KEY = "glint-before-organisation-v1";
export const organisationFields = ["context", "archived", "review", "learningSheet"];

const plain = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
const text = (value, max) =>
  typeof value === "string" && [...value].length <= max;
const time = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const identifier = (value) => text(value, 4096) && !!value;
const fail = () => {
  throw new Error("Invalid organisation data. Nothing was imported.");
};

export function validateContext(value) {
  if (
    !plain(value) ||
    !time(value.capturedAt) ||
    !["generic", "provider", "document"].includes(value.method) ||
    !["complete", "partial", "missing"].includes(value.status)
  )
    fail();
  const result = {
    capturedAt: value.capturedAt,
    method: value.method,
    status: value.status,
  };
  for (const [field, limit] of [
    ["heading", 1000],
    ["before", 1000],
    ["after", 1000],
    ["question", 2000],
    ["location", 1000],
  ]) {
    if (value[field] !== undefined) {
      if (!text(value[field], limit)) fail();
      result[field] = value[field];
    }
  }
  if (
    !Array.isArray(value.truncated) ||
    value.truncated.some(
      (f) =>
        !["heading", "before", "after", "question", "location"].includes(f),
    )
  )
    fail();
  result.truncated = [...new Set(value.truncated)];
  return result;
}

export function validateOrganisationFields(row) {
  const result = {};
  if (row.learningSheet !== undefined) result.learningSheet = validateLearningSheet(row.learningSheet);
  if (row.review !== undefined) result.review = validateReview(row.review);
  if (row.context !== undefined) result.context = validateContext(row.context);
  if (row.archived !== undefined) {
    if (typeof row.archived !== "boolean") fail();
    result.archived = row.archived;
  }
  return result;
}

export const hasOrganisation = (row) =>
  organisationFields.some((field) => Object.hasOwn(row, field));
export const membershipId = (conversation, highlightId, collectionId) =>
  JSON.stringify([conversation, highlightId, collectionId]);

export function validateCollection(row) {
  if (
    !plain(row) ||
    !identifier(row.id) ||
    !text(row.name, 160) ||
    !row.name.trim() ||
    row.name !== row.name.trim() ||
    !text(row.description, 2000) ||
    !time(row.updatedAt) ||
    typeof row.deleted !== "boolean"
  )
    fail();
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    updatedAt: row.updatedAt,
    deleted: row.deleted,
  };
}

export function validateMembership(row) {
  if (
    !plain(row) ||
    !identifier(row.conversation) ||
    !identifier(row.highlightId) ||
    !identifier(row.collectionId) ||
    row.id !==
      membershipId(row.conversation, row.highlightId, row.collectionId) ||
    !time(row.updatedAt) ||
    typeof row.active !== "boolean"
  )
    fail();
  return {
    id: row.id,
    conversation: row.conversation,
    highlightId: row.highlightId,
    collectionId: row.collectionId,
    active: row.active,
    updatedAt: row.updatedAt,
  };
}

export function validateOrganisation(backup, annotations) {
  if (
    !Array.isArray(backup.collections) ||
    !Array.isArray(backup.memberships) ||
    backup.collections.length > 20000 ||
    backup.memberships.length > 100000
  )
    fail();
  const collections = backup.collections.map(validateCollection);
  const memberships = backup.memberships.map(validateMembership);
  const ids = new Set(collections.map((row) => row.id));
  const deleted = new Set(
    collections.filter((row) => row.deleted).map((row) => row.id),
  );
  const references = new Set(
    annotations.map((row) => JSON.stringify([row.conversation, row.id])),
  );
  if (
    ids.size !== collections.length ||
    new Set(memberships.map((row) => row.id)).size !== memberships.length
  )
    fail();
  for (const row of memberships) {
    if (
      !ids.has(row.collectionId) ||
      !references.has(JSON.stringify([row.conversation, row.highlightId]))
    )
      fail();
    if (row.active && deleted.has(row.collectionId)) fail();
  }
  return { collections, memberships };
}

// Call inside the existing serialized storage queue before the first R1 write.
// Old annotations do not need rewriting: absence means unknown context/unarchived.
export async function ensureOrganisationMigration(storage) {
  const state = await storage.get([
    ORGANISATION_SCHEMA_KEY,
    ORGANISATION_BACKUP_KEY,
  ]);
  if (state[ORGANISATION_SCHEMA_KEY] > 1)
    throw new Error("Update Glint to read this organisation schema.");
  if (state[ORGANISATION_SCHEMA_KEY] === 1) return;
  if (!state[ORGANISATION_BACKUP_KEY]) {
    const data = Object.create(null);
    if (storage.getKeys) {
      for (const key of await storage.getKeys())
        Object.assign(data, await storage.get(key));
    } else Object.assign(data, await storage.get(null));
    await storage.set({
      [ORGANISATION_BACKUP_KEY]: { version: 1, createdAt: Date.now(), data },
    });
  }
  const current = await storage.get([COLLECTIONS_KEY, MEMBERSHIPS_KEY]);
  await storage.set({
    [COLLECTIONS_KEY]: current[COLLECTIONS_KEY] ?? [],
    [MEMBERSHIPS_KEY]: current[MEMBERSHIPS_KEY] ?? [],
    [ORGANISATION_SCHEMA_KEY]: 1,
  });
}
