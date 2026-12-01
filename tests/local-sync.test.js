import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, copyFile, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createLocalSync, SYNC_KEY } from "../src/local-sync.js";
import { SAVED_COLORS_KEY } from "../src/saved-colors.js";
const binary = resolve("build/native/glint-sync");
const nativeTest = process.platform === "darwin";
const row = (
  id = "one",
  note = "original",
  conversation = "web:https://example.com/",
) => ({
  id,
  conversation,
  provider: "web",
  scope: "page",
  url: "https://example.com/",
  title: "Example",
  note,
  color: "yellow",
  messageId: null,
  createdAt: 1,
  anchor: { exact: "Hello", prefix: "", suffix: "", start: 0, end: 5 },
});
async function fixture() {
  await stat(binary); // macOS tests require npm run build:native, never silently skip it.
  const root = await mkdtemp(join(tmpdir(), "glint-sync-unit-"));
  const executable = join(root, "glint-sync");
  await copyFile(binary, executable);
  await writeFile(
    join(root, "config.json"),
    JSON.stringify({ database: join(root, "highlights.sqlite") }),
  );
  const call = (message) =>
    new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify({ protocol: 1, ...message }));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(data.length);
      const child = execFile(
        executable,
        [],
        { encoding: "buffer", timeout: 18000, maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          if (error) return reject(error);
          try {
            assert.equal(stdout.readUInt32LE(), stdout.length - 4);
            resolve(JSON.parse(stdout.subarray(4)));
          } catch (error) {
            reject(error);
          }
        },
      );
      child.stdin.end(Buffer.concat([header, data]));
    });
  return { root, executable, call };
}
function client(call, initial = {}) {
  const data = structuredClone(initial);
  let queue = Promise.resolve(),
    writesFail = false,
    offline = false,
    calls = 0;
  const serial = (fn) => {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  };
  const storage = {
    async get(key) {
      assert.notEqual(key, null, "sync must not load the entire library");
      return structuredClone(
        Object.fromEntries(
          (Array.isArray(key) ? key : [key])
            .filter((k) => data[k] !== undefined)
            .map((k) => [k, data[k]]),
        ),
      );
    },
    async getKeys() {
      return Object.keys(data);
    },
    async set(changes) {
      if (writesFail) throw new Error("disk unavailable");
      Object.assign(data, structuredClone(changes));
    },
    async remove(keys) {
      for (const key of keys) delete data[key];
    },
  };
  const api = {
    storage: { local: storage },
    runtime: {
      async sendNativeMessage(_, value) {
        calls++;
        if (offline) throw new Error("helper unavailable");
        return call(value);
      },
    },
  };
  let sync = createLocalSync(api, serial);
  return {
    data,
    serial,
    get sync() {
      return sync;
    },
    get calls() {
      return calls;
    },
    restart() {
      sync = createLocalSync(api, serial);
    },
    offline(value) {
      offline = value;
    },
    failWrites(value) {
      writesFail = value;
    },
    save(rows, conversation = "web:https://example.com/") {
      return serial(() =>
        sync.commit({ [`annotations:${conversation}`]: rows }),
      );
    },
    connect() {
      return serial(() => sync.connect());
    },
  };
}

test("missing native messaging API reports an update action before writing sync state", async () => {
  let writes = 0;
  const browser = {
    runtime: {},
    storage: {
      local: {
        async get() {
          return {};
        },
        async getKeys() {
          return [];
        },
        async set() {
          writes++;
        },
      },
    },
  };
  const sync = createLocalSync(browser, (work) => work());
  await assert.rejects(sync.connect(), /has not exposed native messaging/);
  assert.equal(writes, 0);
});

test(
  "native helper persists, deduplicates retries, merges independent fields and preserves conflicts",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    const seed = { op: "seed", kind: "seed", row: row(), base: 0 };
    const first = await f.call({
      client: "zen",
      cursor: 0,
      operations: [seed],
    });
    assert.equal(first.ok, true);
    const again = await f.call({
      client: "zen",
      cursor: 0,
      operations: [seed],
    });
    assert.equal(again.cursor, first.cursor);
    const edit = (op, client, fields, changes) =>
      f.call({
        client,
        cursor: 0,
        operations: [
          {
            op,
            kind: "edit",
            base: first.cursor,
            fields,
            row: { ...row(), ...changes },
          },
        ],
      });
    await edit("note", "zen", ["note"], { note: "Zen note" });
    const merged = await edit("color", "helium", ["color"], { color: "blue" });
    assert.equal(merged.changes[0].row.note, "Zen note");
    assert.equal(merged.changes[0].row.color, "blue");
    const conflicting = await edit("conflict", "helium", ["note"], {
      note: "Helium note",
    });
    assert.equal(conflicting.conflictCount, 1);
    const archive = await f.call({ command: "conflicts", after: 0 });
    assert.equal(archive.conflicts[0].row.note, "Helium note");
    await f.call({
      client: "zen",
      cursor: 0,
      operations: [
        { op: "delete", kind: "delete", row: row(), base: conflicting.cursor },
      ],
    });
    const stale = await edit("stale", "helium", ["note"], {
      note: "offline edit",
    });
    assert.equal(stale.changes[0].deleted, true);
    assert.equal(stale.conflictCount, 2);
    assert.equal(
      (
        await f.call({
          client: "zen",
          cursor: 0,
          operations: [{ ...seed, row: row("one", "changed") }],
        })
      ).ok,
      false,
    );
    assert.equal(
      (
        await f.call({
          client: "zen",
          database: "replaced",
          cursor: 0,
          operations: [],
        })
      ).ok,
      false,
    );
    const mode = (await stat(join(f.root, "highlights.sqlite"))).mode & 0o777;
    assert.equal(mode, 0o600);
  },
);

test(
  "two clients exchange changes after restart; offline data stays with source until delivery",
  { skip: !nativeTest },
  async () => {
    const f = await fixture(),
      zen = client(f.call),
      helium = client(f.call);
    await zen.connect();
    await helium.connect();
    await zen.save([row()]);
    await zen.sync.run();
    await helium.sync.run();
    const key = "annotations:web:https://example.com/";
    assert.equal(helium.data[key][0].note, "original");
    zen.offline(true);
    await zen.save([row("one", "offline note")]);
    await zen.sync.run();
    assert.match((await zen.sync.status()).error, /unavailable/);
    zen.restart();
    await helium.sync.run();
    assert.equal(helium.data[key][0].note, "original");
    zen.offline(false);
    await zen.sync.run();
    await helium.sync.run();
    assert.equal(helium.data[key][0].note, "offline note");
    await helium.save([]);
    await helium.sync.run();
    await zen.sync.run();
    assert.deepEqual(zen.data[key], []);
    assert.equal((await zen.sync.status()).pending, 0);
    assert.equal((await helium.sync.status()).pending, 0);
  },
);

test(
  "first connection preserves differing same-ID records even before their bootstrap turn",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    const a = client(f.call);
    await a.connect();
    await a.save([row("one", "shared")]);
    await a.sync.run();
    const key = "annotations:web:https://example.com/";
    const b = client(f.call, {
      "annotations:web:https://example.com/other": Array.from(
        { length: 8 },
        (_, i) => row(`other${i}`, "", "web:https://example.com/other"),
      ),
      [key]: [row("one", "existing local note")],
    });
    await b.connect();
    await b.sync.run();
    assert.equal(b.data[key][0].note, "shared");
    const archive = await b.sync.conflicts();
    assert.ok(
      archive.conflicts.some((c) => c.row.note === "existing local note"),
    );
  },
);

test(
  "retry after a lost reply does not duplicate writes; local edits can proceed during native I/O",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    let lose = false,
      hold = false,
      release,
      entered;
    let waiting = new Promise((r) => {
      entered = r;
    });
    const a = client(async (request) => {
      const result = await f.call(request);
      if (hold) {
        entered();
        await new Promise((r) => {
          release = r;
        });
      }
      if (lose) {
        lose = false;
        throw new Error("reply lost");
      }
      return result;
    });
    await a.connect();
    await a.save([row()]);
    lose = true;
    await a.sync.run();
    assert.equal((await a.sync.status()).pending, 1);
    a.restart();
    await a.sync.run();
    assert.equal((await a.sync.status()).pending, 0);
    hold = true;
    const running = a.sync.run();
    await waiting;
    await a.save([row("one", "typed during exchange")]);
    hold = false;
    release();
    await running;
    assert.equal(
      a.data["annotations:web:https://example.com/"][0].note,
      "typed during exchange",
    );
    assert.equal((await a.sync.status()).pending, 0);
  },
);

test(
  "simultaneous helper processes serialize SQLite writes and all exit",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        f.call({
          client: `client${i}`,
          cursor: 0,
          operations: [
            { op: `seed${i}`, kind: "seed", base: 0, row: row(`id${i}`) },
          ],
        }),
      ),
    );
    assert.ok(results.every((r) => r.ok));
    let cursor = 0;
    const ids = new Set();
    for (let i = 0; i < 4; i++) {
      const r = await f.call({ client: "reader", cursor, operations: [] });
      assert.ok(r.changes.length <= 5);
      r.changes.forEach((c) => ids.add(c.row.id));
      cursor = r.cursor;
      if (!r.more) break;
    }
    assert.equal(ids.size, 12);
  },
);

test("disabled and paused sync do no native work; failed local writes never enter the queue", async () => {
  let native = 0;
  const a = client(async (request) => {
    native++;
    return { ok: true, protocol: 1, database: "test", conflictCount: 0 };
  });
  await a.sync.run();
  await a.save([row()]);
  assert.equal(native, 0);
  await a.connect();
  await a.serial(() => a.sync.pause(true));
  await a.sync.run();
  assert.equal(native, 1);
  const before = structuredClone(a.data);
  a.failWrites(true);
  await assert.rejects(a.save([row("one", "not saved")]), /disk/);
  assert.deepEqual(a.data, before);
  assert.equal(a.data[SYNC_KEY].paused, true);
});

test(
  "invalid native batches roll back completely and oversized frames are rejected",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    const result = await f.call({
      client: "a",
      cursor: 0,
      operations: [
        { op: "valid", kind: "seed", base: 0, row: row() },
        {
          op: "invalid",
          kind: "edit",
          base: 0,
          fields: ["anchor"],
          row: row(),
        },
      ],
    });
    assert.equal(result.ok, false);
    const clean = await f.call({ client: "a", cursor: 0, operations: [] });
    assert.deepEqual(clean.changes, []);
    assert.equal(clean.cursor, 0);
    assert.equal(
      (
        await f.call({
          client: "a",
          cursor: 0,
          operations: [
            {
              op: "huge",
              kind: "seed",
              base: 0,
              row: row("large", "x".repeat(100 * 1024)),
            },
          ],
        })
      ).ok,
      false,
    );
  },
);

test(
  "large bootstrap resumes across worker restarts in bounded exchanges",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    let calls = 0;
    const key = "annotations:web:https://example.com/";
    const a = client(
      async (message) => {
        calls++;
        assert.ok(message.operations.length <= 25);
        return f.call(message);
      },
      { [key]: Array.from({ length: 210 }, (_, i) => row(`large-${i}`)) },
    );
    await a.connect();
    await a.sync.run();
    assert.equal(calls, 41); // Initial connection plus at most 40 exchanges per event.
    assert.equal((await a.sync.status()).initializing, true);
    a.restart();
    await a.sync.run();
    assert.equal((await a.sync.status()).initializing, false);
    const b = client(f.call);
    await b.connect();
    await b.sync.run();
    b.restart();
    await b.sync.run();
    assert.equal(b.data[key].length, 210);
    assert.equal((await b.sync.status()).more, false);
  },
);

test(
  "prototype-like imported IDs remain ordinary highlight IDs",
  { skip: !nativeTest },
  async () => {
    const f = await fixture(),
      a = client(f.call),
      b = client(f.call);
    await a.connect();
    await b.connect();
    await a.save([row("__proto__"), row("constructor")]);
    await a.sync.run();
    await b.sync.run();
    assert.equal((await a.sync.status()).error, "");
    assert.equal((await b.sync.status()).error, "");
    assert.equal(b.data["annotations:web:https://example.com/"].length, 2);
  },
);

test(
  "document identities survive sync, edits and deletion; older clients cannot read or mutate the upgraded database",
  { skip: !nativeTest },
  async () => {
    const f = await fixture(),
      a = client(f.call),
      b = client(f.call);
    const conversation = "chatgpt:conversation:documents";
    const key = `annotations:${conversation}`;
    const documentRow = {
      ...row("document", "Original file note", conversation),
      provider: "chatgpt",
      scope: "document",
      url: "https://chatgpt.com/c/documents",
      source: {
        kind: "chatgpt-file",
        key: "chatgpt-file:documents:message:2:notes.md",
        name: "notes.md",
      },
    };
    await a.connect();
    await b.connect();
    await a.save([documentRow], conversation);
    await a.sync.run();
    await b.sync.run();
    assert.equal((await a.sync.status()).error, "");
    assert.deepEqual(b.data[key][0].source, documentRow.source);
    await b.save(
      [{ ...b.data[key][0], note: "Edited note", color: "teal" }],
      conversation,
    );
    await b.sync.run();
    await a.sync.run();
    assert.equal(a.data[key][0].note, "Edited note");
    assert.deepEqual(a.data[key][0].source, documentRow.source);
    const old = await f.call({
      client: "old",
      cursor: 0,
      operations: [{ op: "old-write", kind: "seed", row: row("old"), base: 0 }],
    });
    assert.equal(old.ok, false);
    assert.match(old.error, /Update Glint/);
    assert.equal((await f.call({ command: "conflicts" })).ok, false);
    const modern = await f.call({
      annotationSchema: 3,
      client: "audit",
      cursor: 0,
      operations: [],
    });
    assert.equal(modern.ok, true);
    assert.ok(!modern.changes.some((change) => change.row.id === "old"));
    await a.save([], conversation);
    await a.sync.run();
    await b.sync.run();
    assert.equal(b.data[key].length, 0);
  },
);

test("older helper rejection keeps source-bound highlights and outgoing work local with an update instruction", async () => {
  const a = client(async (message) =>
    message.operations?.length
      ? { ok: false, protocol: 1, error: "Invalid or oversized highlight" }
      : {
          ok: true,
          protocol: 1,
          database: "old-helper",
          ack: [],
          cursor: 0,
          changes: [],
          conflictCount: 0,
          more: false,
        },
  );
  await a.connect();
  const conversation = "chatgpt:conversation:documents";
  const documentRow = {
    ...row("file", "", conversation),
    provider: "chatgpt",
    scope: "document",
    url: "https://chatgpt.com/c/documents",
    source: {
      kind: "chatgpt-file",
      key: "chatgpt-file:documents:message:2:notes.md",
      name: "notes.md",
    },
  };
  await a.save([documentRow], conversation);
  await a.sync.run();
  assert.match((await a.sync.status()).error, /Update Glint for Mac/);
  assert.equal((await a.sync.status()).pending, 1);
  assert.deepEqual(a.data[`annotations:${conversation}`][0], documentRow);
});

test(
  "saved custom colours merge across browsers, survive highlight deletion, and propagate removal",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    const zen = client(f.call, { [SAVED_COLORS_KEY]: ["#ffb3b3"] });
    const helium = client(f.call, { [SAVED_COLORS_KEY]: ["#b6e8c6"] });
    await zen.connect();
    await helium.connect();
    await zen.sync.run();
    await helium.sync.run();
    await zen.sync.run();
    assert.deepEqual(
      new Set(zen.data[SAVED_COLORS_KEY]),
      new Set(["#ffb3b3", "#b6e8c6"]),
    );
    assert.deepEqual(
      new Set(helium.data[SAVED_COLORS_KEY]),
      new Set(["#ffb3b3", "#b6e8c6"]),
    );
    await zen.serial(() =>
      zen.sync.commit({
        [SAVED_COLORS_KEY]: ["#ffb3b3", "#b6e8c6", "#123456"],
      }),
    );
    await zen.sync.run();
    await helium.sync.run();
    assert.ok(helium.data[SAVED_COLORS_KEY].includes("#123456"));
    await helium.serial(() =>
      helium.sync.commit({ [SAVED_COLORS_KEY]: ["#b6e8c6", "#123456"] }),
    );
    await helium.sync.run();
    await zen.sync.run();
    assert.ok(!zen.data[SAVED_COLORS_KEY].includes("#ffb3b3"));
    const late = client(f.call, { [SAVED_COLORS_KEY]: ["#ffb3b3"] });
    await late.connect();
    await late.sync.run();
    assert.ok(
      !late.data[SAVED_COLORS_KEY].includes("#ffb3b3"),
      "old seed does not revive a deleted colour",
    );
    const old = await f.call({ client: "old", cursor: 0, operations: [] });
    assert.equal(
      old.ok,
      false,
      "an old extension cannot silently skip palette revisions",
    );
  },
);

test("saved custom colours stay pending when an older helper lacks palette support", async () => {
  const a = client(
    async (message) =>
      message.operations.length
        ? { ok: false, protocol: 1, error: "Invalid operation" }
        : {
            ok: true,
            protocol: 1,
            database: "old-helper",
            ack: [],
            cursor: 0,
            changes: [],
            conflictCount: 0,
            more: false,
          },
    { [SAVED_COLORS_KEY]: ["#123456"] },
  );
  await a.connect();
  await a.sync.run();
  assert.match(
    (await a.sync.status()).error,
    /Update Glint for Mac to sync saved custom colours/,
  );
  assert.equal((await a.sync.status()).pending, 1);
  assert.deepEqual(a.data[SAVED_COLORS_KEY], ["#123456"]);
});

test(
  "older profiles discover custom colours without loading the entire library at once",
  { skip: !nativeTest },
  async () => {
    const f = await fixture();
    const conversation = "web:https://example.com/";
    const source = client(f.call, {
      [`annotations:${conversation}`]: [{ ...row(), color: "#aabbcc" }],
    });
    const target = client(f.call);
    await source.connect();
    await target.connect();
    await source.sync.run();
    await target.sync.run();
    assert.deepEqual(source.data[SAVED_COLORS_KEY], ["#aabbcc"]);
    assert.deepEqual(target.data[SAVED_COLORS_KEY], ["#aabbcc"]);
  },
);

test(
  "R1 context/archive and independent collection memberships survive sync, removals, replay and old clients",
  { skip: !nativeTest },
  async () => {
    const {
      COLLECTIONS_KEY: C,
      MEMBERSHIPS_KEY: M,
      membershipId,
    } = await import("../src/organisation-data.js");
    const f = await fixture();
    const a = client(f.call, {
      "annotations:web:https://example.com/": [row()],
    });
    const b = client(f.call);
    await a.connect();
    await a.sync.run();
    await b.connect();
    await b.sync.run();
    const c = {
      id: "research",
      name: "Research",
      description: "Notes",
      updatedAt: 1,
      deleted: false,
    };
    const m = {
      id: membershipId(row().conversation, "one", c.id),
      conversation: row().conversation,
      highlightId: "one",
      collectionId: c.id,
      active: true,
      updatedAt: 1,
    };
    const context = {
      capturedAt: 1,
      method: "generic",
      status: "partial",
      before: "Before",
      truncated: [],
    };
    await a.serial(() =>
      a.sync.commit({
        [C]: [c],
        [M]: [m],
        "annotations:web:https://example.com/": [
          { ...row(), context, archived: true },
        ],
      }),
    );
    await a.sync.run();
    await b.sync.run();
    const backupPath = join(
      f.root,
      "highlights.sqlite.before-organisation.sqlite",
    );
    await stat(backupPath);
    const backupRows = execFileSync(
      "sqlite3",
      [backupPath, "SELECT COUNT(*) FROM records;"],
      { encoding: "utf8" },
    ).trim();
    assert.equal(backupRows, "1");
    assert.notEqual(
      execFileSync(
        "sqlite3",
        [backupPath, "SELECT value FROM meta WHERE key='schema';"],
        { encoding: "utf8" },
      ).trim(),
      "4",
    );
    assert.deepEqual(b.data[C], [c]);
    assert.deepEqual(b.data[M], [m]);
    assert.deepEqual(
      b.data["annotations:web:https://example.com/"][0].context,
      context,
    );
    assert.equal(
      b.data["annotations:web:https://example.com/"][0].archived,
      true,
    );
    await b.serial(() =>
      b.sync.commit({ [M]: [{ ...m, active: false, updatedAt: 2 }] }),
    );
    await b.sync.run();
    await a.sync.run();
    assert.equal(a.data[M][0].active, false);
    a.restart();
    await a.sync.run();
    await b.sync.run();
    assert.equal(b.data[M][0].active, false);
    const legacy = await f.call({
      client: "old",
      cursor: 0,
      operations: [],
      annotationSchema: 3,
      paletteSchema: 1,
    });
    assert.equal(legacy.ok, false);
    assert.match(legacy.error, /context and collections/);
    const modern = await f.call({
      client: "new",
      cursor: 0,
      operations: [],
      annotationSchema: 3,
      paletteSchema: 1,
      organisationSchema: 1,
    });
    assert.equal(modern.ok, true);
    const seed = await f.call({
      client: "stale",
      cursor: modern.cursor,
      operations: [
        {
          op: "stale-membership",
          kind: "organisation-seed",
          entity: "membership",
          row: m,
          base: 0,
        },
      ],
      annotationSchema: 3,
      paletteSchema: 1,
      organisationSchema: 1,
    });
    assert.equal(seed.ok, true);
    await b.sync.run();
    assert.equal(b.data[M][0].active, false);
    const conflicts = await f.call({
      command: "conflicts",
      client: "new",
      after: 0,
      annotationSchema: 3,
      paletteSchema: 1,
      organisationSchema: 1,
    });
    assert.ok(
      conflicts.conflicts.some(
        (item) => item.row.organisationEntity === "membership",
      ),
    );
  },
);

test("an older helper keeps new organisation operations durable and explains the update", async () => {
  const { COLLECTIONS_KEY: C } = await import("../src/organisation-data.js");
  const a = client(async (request) => ({
    ok: true,
    protocol: 1,
    annotationSchema: 3,
    paletteSchema: 1,
    database: "old",
    cursor: 0,
    changes: [],
    ack: request.operations.map((op) => op.op),
  }));
  await a.connect();
  await a.serial(() =>
    a.sync.commit({
      [C]: [
        {
          id: "c",
          name: "Research",
          description: "",
          updatedAt: 1,
          deleted: false,
        },
      ],
    }),
  );
  const result = await a.sync.run();
  assert.match(result.error, /Update Glint for Mac/);
  assert.equal(a.data[C][0].name, "Research");
  assert.equal(result.pending, 1);
});

nativeTest &&
  test("review events converge once across browsers and older clients refuse schema 5", async () => {
    const { REVIEW_EVENTS_KEY, reviewSchedule } =
      await import("../src/review-data.js");
    const f = await fixture(),
      key = "annotations:web:https://example.com/";
    const learning = {
      enabled: true,
      enabledAt: 1,
      updatedAt: 1,
      question: "What?",
      answer: "Hello",
    };
    const saved = { ...row(), review: learning };
    const a = client(f.call, { [key]: [saved] }),
      b = client(f.call);
    await a.sync.connect();
    await a.sync.run();
    await b.sync.connect();
    await b.sync.run();
    assert.deepEqual(b.data[key][0].review, learning);
    const first = {
      id: "first-review",
      conversation: saved.conversation,
      highlightId: saved.id,
      at: 1000,
      action: "remembered",
    };
    const second = { ...first, id: "second-review", action: "again" };
    await a.sync.commit({ [REVIEW_EVENTS_KEY]: [first] });
    await b.sync.commit({ [REVIEW_EVENTS_KEY]: [second] });
    await a.sync.run();
    await b.sync.run();
    await a.sync.run();
    assert.equal(a.data[SYNC_KEY].error, "");
    assert.equal(b.data[SYNC_KEY].error, "");
    assert.equal(a.data[REVIEW_EVENTS_KEY].length, 2);
    assert.equal(b.data[REVIEW_EVENTS_KEY].length, 2);
    assert.deepEqual(
      reviewSchedule(saved, a.data[REVIEW_EVENTS_KEY]),
      reviewSchedule(saved, b.data[REVIEW_EVENTS_KEY]),
    );
    const old = await f.call({
      client: "old",
      cursor: 0,
      operations: [],
      annotationSchema: 3,
      paletteSchema: 1,
      organisationSchema: 1,
    });
    assert.equal(old.ok, false);
    assert.match(old.error, /review/);
    await stat(join(f.root, "highlights.sqlite.before-review.sqlite"));
    await a.sync.run();
    assert.equal(a.data[REVIEW_EVENTS_KEY].length, 2);
  });

if (nativeTest) test("study sheets and card events converge, old clients refuse schema 6 and later review edits cannot downgrade it", async () => {
  const { buildLearningSheet } = await import("../src/learning-data.js");
  const { REVIEW_EVENTS_KEY, reviewSchedule } = await import("../src/review-data.js");
  const f = await fixture(), saved = row(), key = `annotations:${saved.conversation}`;
  saved.anchor.exact = "flat out = খুব ব্যস্ত\ntake a jab at = খোঁচা দেওয়া"; saved.anchor.end = saved.anchor.exact.length;
  saved.learningSheet = await buildLearningSheet(saved, 1000);
  saved.learningSheet.entries.forEach((e) => { e.card.enabled = true; });
  const a = client(f.call, { [key]: [saved] }), b = client(f.call);
  await a.sync.connect(); await a.sync.run(); await b.sync.connect(); await b.sync.run();
  assert.equal(a.data[SYNC_KEY].error, ""); assert.equal(b.data[SYNC_KEY].error, "");
  assert.deepEqual(b.data[key][0].learningSheet, saved.learningSheet);
  const event = { id: "learning-event", conversation: saved.conversation, highlightId: saved.id, cardId: saved.learningSheet.entries[0].card.id, at: 1500, action: "remembered" };
  await a.sync.commit({ [REVIEW_EVENTS_KEY]: [event] }); await a.sync.run(); await b.sync.run();
  assert.equal(reviewSchedule(b.data[key][0], b.data[REVIEW_EVENTS_KEY], event.cardId).due, 1500 + 86400000);
  assert.equal(reviewSchedule(b.data[key][0], b.data[REVIEW_EVENTS_KEY], saved.learningSheet.entries[1].card.id).due, 1000);
  const old = await f.call({ client: "old", cursor: 0, operations: [], annotationSchema: 3, paletteSchema: 1, organisationSchema: 2 });
  assert.equal(old.ok, false); assert.match(old.error, /study sheets/);
  await a.sync.commit({ [key]: [{ ...a.data[key][0], review: { enabled: false, enabledAt: 1000, updatedAt: 1000, question: "legacy", answer: "answer" } }] }); await a.sync.run();
  assert.equal(a.data[SYNC_KEY].error, "");
  assert.equal(execFileSync("sqlite3", [join(f.root, "highlights.sqlite"), "SELECT value FROM meta WHERE key='schema'"], { encoding: "utf8" }).trim(), "6");
  await stat(join(f.root, "highlights.sqlite.before-learning.sqlite"));
  const invalid = structuredClone(saved); invalid.learningSheet.entries[0].card.answer = "wrong fragment";
  const rejected = await f.call({ client: "new", cursor: 0, operations: [{ kind: "seed", op: "bad-study", row: invalid, base: 0 }], annotationSchema: 3, paletteSchema: 1, organisationSchema: 2, learningSchema: 1 });
  assert.equal(rejected.ok, false); assert.match(rejected.error, /study entry/);
});

test("an old helper cannot receive a sheet seed before capability confirmation; pending data remains local", async () => {
  const { buildLearningSheet } = await import("../src/learning-data.js");
  const saved = row(), key = `annotations:${saved.conversation}`;
  saved.anchor.exact = "flat out = very busy"; saved.anchor.end = saved.anchor.exact.length;
  saved.learningSheet = await buildLearningSheet(saved, 1000);
  let sentLearning = false;
  const a = client(async (message) => {
    if (message.operations.some((op) => op.row?.learningSheet)) sentLearning = true;
    return { ok: true, protocol: 1, annotationSchema: 3, paletteSchema: 1, organisationSchema: 2, database: "old", ack: message.operations.map((op) => op.op), cursor: 0, more: false, conflictCount: 0, changes: [], paletteChanges: [], organisationChanges: [] };
  }, { [key]: [saved] });
  await a.sync.connect(); await a.sync.run();
  assert.equal(sentLearning, false); assert.match(a.data[SYNC_KEY].error, /study sheets/);
  assert.ok(a.data[SYNC_KEY].pending.length); assert.deepEqual(a.data[key][0].learningSheet, saved.learningSheet);
});

test(
  "colour names sync between browsers, shared names win over a late seed, clears propagate and old clients are refused",
  { skip: !nativeTest },
  async () => {
    const { COLOUR_LABELS_KEY } = await import("../src/colour-filter.js");
    const f = await fixture();
    const zen = client(f.call, { [COLOUR_LABELS_KEY]: { "#ffd600": "Ideas" } });
    const helium = client(f.call, {
      [COLOUR_LABELS_KEY]: { "#ffd600": "Work", "#2495ff": "To try" },
    });
    await zen.connect();
    await zen.sync.run();
    await helium.connect();
    await helium.sync.run();
    await zen.sync.run();
    // Zen's name was shared first; Helium's later seed adopts it.
    assert.deepEqual(zen.data[COLOUR_LABELS_KEY], {
      "#ffd600": "Ideas",
      "#2495ff": "To try",
    });
    assert.deepEqual(helium.data[COLOUR_LABELS_KEY], zen.data[COLOUR_LABELS_KEY]);
    assert.equal(zen.data[SYNC_KEY].error, "");
    assert.equal(helium.data[SYNC_KEY].error, "");

    await helium.serial(() =>
      helium.sync.commit({
        [COLOUR_LABELS_KEY]: { "#ffd600": "Big ideas", "#abcdef": "Quotes" },
      }),
    );
    await helium.sync.run();
    await zen.sync.run();
    assert.deepEqual(zen.data[COLOUR_LABELS_KEY], {
      "#ffd600": "Big ideas",
      "#abcdef": "Quotes",
    });

    // A pending local rename is not overwritten by an older shared name.
    zen.offline(true);
    await zen.serial(() =>
      zen.sync.commit({
        [COLOUR_LABELS_KEY]: { "#ffd600": "Mine", "#abcdef": "Quotes" },
      }),
    );
    await zen.sync.run();
    zen.offline(false);
    await zen.sync.run();
    await helium.sync.run();
    assert.equal(helium.data[COLOUR_LABELS_KEY]["#ffd600"], "Mine");

    const old = await f.call({
      client: "old",
      cursor: 0,
      operations: [],
      annotationSchema: 3,
      paletteSchema: 1,
      organisationSchema: 2,
      learningSchema: 1,
    });
    assert.equal(old.ok, false);
    assert.match(old.error, /colour names/);
    assert.equal(
      execFileSync(
        "sqlite3",
        [join(f.root, "highlights.sqlite"), "SELECT value FROM meta WHERE key='schema'"],
        { encoding: "utf8" },
      ).trim(),
      "7",
    );
    await stat(join(f.root, "highlights.sqlite.before-labels.sqlite"));
    const invalid = await f.call({
      client: "new",
      cursor: 0,
      annotationSchema: 3,
      paletteSchema: 1,
      organisationSchema: 2,
      learningSchema: 1,
      labelSchema: 1,
      operations: [{ op: "bad", kind: "label-set", color: "#FFD600", label: "x" }],
    });
    assert.equal(invalid.ok, false);
  },
);

test("colour names stay pending when an older helper lacks colour-name support", async () => {
  const { COLOUR_LABELS_KEY } = await import("../src/colour-filter.js");
  let sent = false;
  const a = client(
    async (message) => {
      if (message.operations.some((op) => op.kind.startsWith("label-"))) sent = true;
      return {
        ok: true,
        protocol: 1,
        annotationSchema: 3,
        paletteSchema: 1,
        organisationSchema: 2,
        learningSchema: 1,
        database: "old-helper",
        ack: message.operations.map((op) => op.op),
        cursor: 0,
        changes: [],
        conflictCount: 0,
        more: false,
      };
    },
    { [COLOUR_LABELS_KEY]: { "#ffd600": "Ideas" } },
  );
  await a.connect();
  await a.sync.run();
  assert.equal(sent, false, "label operations wait for a capable helper");
  assert.match((await a.sync.status()).error, /sync colour names/);
  assert.equal((await a.sync.status()).pending, 1);
  assert.deepEqual(a.data[COLOUR_LABELS_KEY], { "#ffd600": "Ideas" });
});
