import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackup,
  importChanges,
  validateBackup,
} from "../src/transfer.js";
import {
  COLLECTIONS_KEY as C,
  MEMBERSHIPS_KEY as M,
  ORGANISATION_SCHEMA_KEY as S,
  ORGANISATION_BACKUP_KEY as B,
  membershipId,
  ensureOrganisationMigration,
} from "../src/organisation-data.js";
import {
  organisationChanges,
  removeHighlightMemberships,
} from "../src/organisation-service.js";

const conversation = "web:https://example.com/";
const key = `annotations:${conversation}`;
const highlight = {
  id: "h",
  conversation,
  provider: "web",
  scope: "page",
  url: "https://example.com/",
  title: "Example",
  note: "Existing note",
  color: "yellow",
  messageId: null,
  createdAt: 1,
  anchor: { exact: "Hello", prefix: "", suffix: "", start: 0, end: 5 },
};
const collection = {
  id: "c",
  name: "Research",
  description: "Across sources",
  updatedAt: 1,
  deleted: false,
};
const membership = {
  id: membershipId(conversation, "h", "c"),
  conversation,
  highlightId: "h",
  collectionId: "c",
  active: true,
  updatedAt: 1,
};
const context = {
  capturedAt: 1,
  method: "generic",
  status: "partial",
  before: "😀".repeat(1000),
  after: "After",
  truncated: ["before"],
};
function storage(initial) {
  const data = structuredClone(initial);
  let fail = false;
  let writes = 0;
  return {
    data,
    get writes() {
      return writes;
    },
    fail(value) {
      fail = value;
    },
    async get(keys) {
      return structuredClone(
        keys === null
          ? data
          : Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys])
                .filter((k) => Object.hasOwn(data, k))
                .map((k) => [k, data[k]]),
            ),
      );
    },
    async set(changes) {
      writes++;
      if (fail && Object.hasOwn(changes, S)) throw new Error("disk failure");
      Object.assign(data, structuredClone(changes));
    },
  };
}

test("R1 backup round trip preserves bounded Unicode context, archive and memberships without modifying legacy records", async () => {
  const data = {
    [key]: [{ ...highlight, context, archived: true }],
    [C]: [collection],
    [M]: [membership],
  };
  const before = structuredClone(data);
  const backup = createBackup(data);
  assert.equal(backup.version, 4);
  const merged = await importChanges(backup, async () => ({}));
  assert.deepEqual(merged.changes[key], data[key]);
  assert.deepEqual(merged.changes[C], data[C]);
  assert.deepEqual(merged.changes[M], data[M]);
  assert.deepEqual(data, before);
  assert.equal(createBackup({ [key]: [highlight] }).version, 1);
  assert.throws(() => validateBackup({ ...backup, version: 3 }), /version 4/i);
  assert.throws(
    () =>
      validateBackup({
        ...backup,
        annotations: [
          { ...highlight, context: { ...context, before: "😀".repeat(1001) } },
        ],
      }),
    /Invalid organisation/,
  );
});

test("invalid R1 references are rejected before storage reads; import remaps colliding collection IDs repeatably", async () => {
  const backup = createBackup({
    [key]: [highlight],
    [C]: [collection],
    [M]: [membership],
  });
  await assert.rejects(
    importChanges(
      {
        ...backup,
        memberships: [
          {
            ...membership,
            collectionId: "missing",
            id: membershipId(conversation, "h", "missing"),
          },
        ],
      },
      async () => assert.fail("read"),
    ),
    /Invalid organisation/,
  );
  const local = {
    [key]: [{ ...highlight, note: "Local draft saved" }],
    [C]: [{ ...collection, name: "Different collection" }],
    [M]: [],
  };
  const merge = await importChanges(backup, async () => local);
  assert.equal(merge.added, 0);
  assert.equal(merge.collectionsAdded, 1);
  const importedId = merge.changes[C][1].id;
  assert.notEqual(importedId, "c");
  assert.equal(merge.changes[M][0].collectionId, importedId);
  Object.assign(local, merge.changes);
  const repeat = await importChanges(backup, async () => local);
  assert.deepEqual(repeat.changes, {});
  assert.equal(local[key][0].note, "Local draft saved");
});

test("organisation migration backs up unknown local metadata, resumes after interruption and does not rewrite old highlights", async () => {
  const original = {
    [key]: [{ ...highlight, futureField: { preserved: true } }],
    privatePreference: 9,
  };
  const store = storage(original);
  store.fail(true);
  await assert.rejects(ensureOrganisationMigration(store), /disk failure/);
  assert.deepEqual(store.data[B].data, original);
  assert.equal(store.data[S], undefined);
  store.fail(false);
  await ensureOrganisationMigration(store);
  assert.deepEqual(store.data[key], original[key]);
  assert.deepEqual(store.data[B].data, original);
  const writes = store.writes;
  await ensureOrganisationMigration(store);
  assert.equal(store.writes, writes);
  // The recoverable pre-migration snapshot produces an ordinary Glint backup.
  assert.deepEqual(
    validateBackup(createBackup(store.data[B].data))[0],
    highlight,
  );
});

test("collection services preserve highlights, reject blank/duplicate names and retain membership removal markers", async () => {
  const store = storage({
    [key]: [highlight],
    [C]: [collection],
    [M]: [membership],
  });
  await assert.rejects(
    organisationChanges(store, { action: "create", name: " research " }),
    /already exists/,
  );
  await assert.rejects(
    organisationChanges(store, { action: "create", name: " " }),
    /Invalid organisation/,
  );
  const other = await organisationChanges(
    store,
    { action: "create", name: "Study" },
    2,
  );
  await store.set(other.changes);
  const add = await organisationChanges(
    store,
    {
      action: "membership",
      conversation,
      highlightId: "h",
      collectionId: other.collection.id,
      active: true,
    },
    3,
  );
  await store.set(add.changes);
  assert.equal(store.data[M].filter((m) => m.active).length, 2);
  assert.deepEqual(store.data[key], [highlight]);
  const removed = await organisationChanges(
    store,
    { action: "delete", id: "c" },
    4,
  );
  await store.set(removed.changes);
  assert.equal(store.data[C][0].deleted, true);
  assert.equal(store.data[M][0].active, false);
  assert.equal(store.data[M][1].active, true);
  const changes = {};
  await removeHighlightMemberships(store, changes, conversation, "h");
  assert.equal(
    changes[M].every((m) => !m.active),
    true,
  );
  assert.deepEqual(store.data[key], [highlight]);
});

test("R1 import normalises membership references with renamed provider conversation URLs", async () => {
  const old = "chatgpt:https://chatgpt.com/g/project-old/c/stable";
  const row = {
    ...highlight,
    conversation: old,
    provider: "chatgpt",
    url: "https://chatgpt.com/g/project-old/c/stable",
  };
  const m = {
    ...membership,
    conversation: old,
    id: membershipId(old, "h", "c"),
  };
  const backup = createBackup({
    [`annotations:${old}`]: [row],
    [C]: [collection],
    [M]: [m],
  });
  const merge = await importChanges(backup, async () => ({}));
  assert.equal(merge.changes[M][0].conversation, "chatgpt:conversation:stable");
  assert.equal(
    merge.changes[M][0].id,
    membershipId("chatgpt:conversation:stable", "h", "c"),
  );
  assert.equal(
    merge.changes["annotations:chatgpt:conversation:stable"][0].id,
    "h",
  );
});

test("background organisation mutations enforce sender boundaries and atomically remove memberships with highlights", async () => {
  const { JSDOM } = await import("jsdom");
  const { build } = await import("esbuild");
  const { randomUUID } = await import("node:crypto");
  const code = (
    await build({
      entryPoints: ["src/background.js"],
      bundle: true,
      write: false,
      format: "iife",
    })
  ).outputFiles[0].text;
  const dom = new JSDOM("", { runScripts: "outside-only" });
  const store = storage({ [key]: [highlight], "identity-schema-version": 1 });
  const event = { addListener() {} };
  let listener;
  Object.defineProperty(dom.window.crypto, "randomUUID", { value: randomUUID });
  dom.window.browser = {
    storage: { local: store },
    runtime: {
      getURL: (p) => `moz-extension://glint/${p}`,
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      onInstalled: event,
    },
    commands: { onCommand: event },
    contextMenus: { onClicked: event },
    webNavigation: { onHistoryStateUpdated: event },
  };
  const sender = { url: "moz-extension://glint/sidebar.html?popup" };
  try {
    dom.window.eval(code);
    await assert.rejects(
      listener(
        { type: "recall-source", conversation, id: "h" },
        { url: "https://example.com/" },
      ),
      /Generate local recall from Glint/,
    );
    assert.deepEqual(store.data[key], [highlight]);
    const refused = await listener(
      { type: "recall-source", conversation, id: "h" },
      sender,
    );
    assert.equal(refused.ok, false);
    assert.match(refused.error, /too short/);
    assert.deepEqual(store.data[key], [highlight]);
    await assert.rejects(
      listener(
        { type: "organisation", action: "create", name: "Research" },
        { url: "https://example.com/" },
      ),
      /Glint/,
    );
    assert.equal(store.data[C], undefined);
    const created = await listener(
      { type: "organisation", action: "create", name: "Research" },
      sender,
    );
    await listener(
      {
        type: "organisation",
        action: "membership",
        conversation,
        highlightId: "h",
        collectionId: created.collection.id,
        active: true,
      },
      sender,
    );
    assert.deepEqual(store.data[key], [highlight]);
    await listener({ type: "delete", conversation, id: "h" }, sender);
    assert.deepEqual(store.data[key], []);
    assert.equal(store.data[M][0].active, false);
    const recovered = await listener(
      { type: "export", beforeOrganisation: true },
      { url: "moz-extension://glint/transfer.html" },
    );
    assert.equal(recovered.backup.annotations[0].id, "h");
  } finally {
    dom.window.close();
  }
});

test("saving organisation plans note and multi-membership changes atomically without touching anchors", async () => {
  const store = storage({
    [key]: [highlight],
    [C]: [collection, { ...collection, id: "other", name: "Other" }],
    [M]: [membership],
  });
  const plan = await organisationChanges(
    store,
    {
      action: "save-highlight",
      conversation,
      highlightId: "h",
      note: "Why it matters",
      collectionIds: ["other"],
    },
    20,
  );
  assert.equal(store.writes, 0);
  assert.equal(plan.changes[key][0].note, "Why it matters");
  assert.deepEqual(plan.changes[key][0].anchor, highlight.anchor);
  assert.equal(
    plan.changes[M].find((m) => m.collectionId === "c").active,
    false,
  );
  assert.equal(
    plan.changes[M].find((m) => m.collectionId === "other").active,
    true,
  );
  await assert.rejects(
    organisationChanges(store, {
      action: "save-highlight",
      conversation,
      highlightId: "h",
      note: "bad",
      collectionIds: ["missing"],
    }),
    /Invalid/,
  );
});
