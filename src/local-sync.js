import { keyFor, LIBRARY_KEY, summarize } from "./storage.js";
import { validateBackup } from "./transfer.js";
import { needsSourceSchema } from "./sources.js";
import { SAVED_COLORS_KEY, customColors } from "./saved-colors.js";

export const SYNC_KEY = "glint-local-sync-v1";
export const HOST = "com.glint.sync";
const pendingKey = (id) => `glint-outgoing:${id}`;
const metaKey = (conversation) => `glint-revisions:${conversation}`;
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
function checked(row) {
  const normalized = validateBackup({
    format: "glint-backup",
    version: 3,
    annotations: [row],
  })[0];
  if (bytes(normalized) > 96 * 1024)
    throw new Error(
      "A highlight exceeds the 96 KiB local-sync limit. Its local data is unchanged; shorten the note or pause setup and export it.",
    );
  return normalized;
}

// Every read-modify-write goes through the background's existing storage queue.
// Native I/O runs OUTSIDE that queue so a slow helper cannot block local saves.
export function createLocalSync(browser, serial) {
  const storage = browser.storage.local;
  let flight = null;
  const state = async () => (await storage.get(SYNC_KEY))[SYNC_KEY];
  const read = async (key, fallback) =>
    (await storage.get(key))[key] ?? fallback;
  async function palette() {
    const stored = await read(SAVED_COLORS_KEY, null);
    if (Array.isArray(stored)) return customColors(stored);
    // Migrate older profiles one conversation at a time, without get(null).
    const colors = new Set();
    for (const key of (await storage.getKeys()).filter((k) =>
      k.startsWith("annotations:"),
    ))
      for (const color of customColors(
        (await read(key, [])).map((row) => row.color),
      ))
        colors.add(color);
    const found = [...colors];
    await storage.set({ [SAVED_COLORS_KEY]: found });
    return found;
  }
  async function status() {
    const s = await state();
    return {
      enabled: !!s?.enabled,
      paused: !!s?.paused,
      pending: s?.pending.length || 0,
      initializing: !!s?.bootstrap.length,
      lastSync: s?.lastSync || null,
      error: s?.error || "",
      more: !!s?.more,
      conflicts: s?.conflicts || 0,
      cursor: s?.cursor || 0,
      remainingConversations: s?.bootstrap.length || 0,
    };
  }
  async function native(message) {
    if (typeof browser.runtime.sendNativeMessage !== "function")
      throw new Error(
        "This browser has not exposed native messaging to Glint. Reload the updated Glint extension from the extensions page, then reopen Sync on this Mac.",
      );
    const result = await browser.runtime.sendNativeMessage(HOST, {
      protocol: 1,
      annotationSchema: 3,
      paletteSchema: 1,
      ...message,
    });
    if (
      result?.paletteSchema !== 1 &&
      message.operations?.some((op) => op.kind.startsWith("palette-"))
    )
      throw new Error(
        "Update Glint for Mac to sync saved custom colours. Pending changes remain saved locally.",
      );
    if (
      result?.annotationSchema !== 3 &&
      message.operations?.some((op) => op.row && needsSourceSchema(op.row))
    )
      throw new Error(
        "Update Glint for Mac to sync file-bound highlights. Pending changes remain saved locally.",
      );
    if (!result?.ok || result.protocol !== 1)
      throw new Error(
        result?.error ||
          "The local helper did not confirm the exchange. Check its installation.",
      );
    return result;
  }
  async function connect() {
    if ((await state())?.enabled) return status();
    if (!storage.getKeys)
      throw new Error(
        "Local sync needs a browser with storage.getKeys (Chromium 130+ or Firefox 131+).",
      );
    const client = crypto.randomUUID();
    const result = await native({ client, cursor: 0, operations: [] });
    // Called from the serialized handler; no existing records are overwritten.
    const keys = (await storage.getKeys()).filter((key) =>
      key.startsWith("annotations:"),
    );
    await storage.set({
      [SYNC_KEY]: {
        enabled: true,
        paused: false,
        client,
        database: result.database,
        cursor: 0,
        pending: [],
        bootstrap: keys,
        error: "",
        conflicts: result.conflictCount || 0,
      },
    });
    return status();
  }
  function enqueue(s, changes, kind, row, revision, fields) {
    const op = crypto.randomUUID();
    const value = {
      op,
      kind,
      row,
      base: revision,
      ...(fields ? { fields } : {}),
    };
    changes[pendingKey(op)] = value;
    s.pending.push({ op, conversation: row.conversation, id: row.id });
  }
  function enqueueColor(s, changes, kind, color) {
    const op = crypto.randomUUID();
    changes[pendingKey(op)] = { op, kind, color };
    s.pending.push({ op, color });
  }
  async function commit(changes) {
    const s = await state();
    if (!s?.enabled) return storage.set(changes);
    for (const [key, rows] of Object.entries(changes)) {
      if (!key.startsWith("annotations:")) continue;
      const old = new Map((await read(key, [])).map((r) => [r.id, r]));
      const revisions = Object.assign(
        Object.create(null),
        await read(metaKey(key.slice(12)), {}),
      );
      for (const row of rows) {
        const before = old.get(row.id);
        old.delete(row.id);
        const fields = ["note", "color"].filter(
          (field) => before?.[field] !== row[field],
        );
        if (before && !fields.length) continue; // Navigation metadata stays local; no sync echo.
        enqueue(
          s,
          changes,
          before ? "edit" : "seed",
          checked(row),
          revisions[row.id] || 0,
          before ? fields : undefined,
        );
        revisions[row.id] ??= 0;
      }
      for (const row of old.values()) {
        enqueue(s, changes, "delete", checked(row), revisions[row.id] || 0);
        revisions[row.id] ??= 0;
      }
      changes[metaKey(key.slice(12))] = revisions;
    }
    if (Object.hasOwn(changes, SAVED_COLORS_KEY)) {
      const before = new Set(await palette());
      const after = new Set(customColors(changes[SAVED_COLORS_KEY]));
      changes[SAVED_COLORS_KEY] = [...after];
      for (const color of after)
        if (!before.has(color)) enqueueColor(s, changes, "palette-add", color);
      for (const color of before)
        if (!after.has(color))
          enqueueColor(s, changes, "palette-delete", color);
    }
    s.error = "";
    changes[SYNC_KEY] = s;
    // One storage write contains both the visible mutation and its outgoing record.
    await storage.set(changes);
  }
  async function prepare() {
    const s = await state();
    if (!s?.enabled || s.paused) return null;
    if (s.garbage?.length) {
      await storage.remove(s.garbage);
      s.garbage = [];
      await storage.set({ [SYNC_KEY]: s });
    }
    const changes = {};
    if (!s.paletteBootstrapped) {
      for (const color of await palette())
        if (!s.pending.some((item) => item.color === color))
          enqueueColor(s, changes, "palette-seed", color);
      s.paletteBootstrapped = true;
      changes[SYNC_KEY] = s;
      await storage.set(changes);
    }
    // Bootstrap one existing conversation at a time. Never get(null).
    if (s.bootstrap.length && s.pending.length < 25) {
      const key = s.bootstrap[0],
        conversation = key.slice(12);
      const revisions = Object.assign(
        Object.create(null),
        await read(metaKey(conversation), {}),
      );
      const rows = await read(key, []);
      let added = 0,
        complete = true;
      for (const row of rows) {
        if (Object.hasOwn(revisions, row.id)) continue;
        if (added === 4) {
          complete = false;
          break;
        }
        enqueue(s, changes, "seed", checked(row), 0);
        revisions[row.id] = 0;
        added++;
      }
      if (complete) s.bootstrap.shift();
      changes[metaKey(conversation)] = revisions;
      changes[SYNC_KEY] = s;
      await storage.set(changes);
    }
    const operations = [];
    let size = 0;
    for (const descriptor of s.pending.slice(0, 25)) {
      const op = await read(pendingKey(descriptor.op), null);
      if (!op)
        throw new Error(
          "A pending sync record is missing. Export a backup before repairing local storage.",
        );
      const length = bytes(op);
      if (size + length > 400 * 1024) break;
      operations.push(op);
      size += length;
    }
    if (s.pending.length && !operations.length)
      throw new Error("A pending sync record is too large.");
    return {
      client: s.client,
      database: s.database,
      cursor: s.cursor,
      operations,
    };
  }
  async function apply(result, sent) {
    const s = await state();
    const paletteChanges = result.paletteChanges ?? [];
    if (
      !s ||
      s.database !== result.database ||
      !Number.isSafeInteger(result.cursor) ||
      result.cursor < s.cursor ||
      !Array.isArray(result.changes) ||
      !Array.isArray(paletteChanges) ||
      result.changes.length + paletteChanges.length > 5 ||
      JSON.stringify(result.ack) !==
        JSON.stringify(sent.operations.map((op) => op.op))
    )
      throw new Error("Invalid helper response; pending changes retained.");
    const ack = new Set(result.ack);
    s.pending = s.pending.filter((item) => !ack.has(item.op));
    const changes = {},
      touched = new Set();
    for (const item of result.changes) {
      const row = checked(item.row);
      if (
        !Number.isSafeInteger(item.rev) ||
        item.rev <= 0 ||
        item.rev > result.cursor ||
        typeof item.deleted !== "boolean"
      )
        throw new Error("Invalid shared revision");
      const key = keyFor(row.conversation),
        mk = metaKey(row.conversation);
      changes[key] ??= await read(key, []);
      changes[mk] ??= Object.assign(Object.create(null), await read(mk, {}));
      const unseeded = changes[key].find((r) => r.id === row.id);
      if (unseeded && !Object.hasOwn(changes[mk], row.id)) {
        enqueue(s, changes, "seed", checked(unseeded), 0);
        changes[mk][row.id] = 0;
      }
      // Later local edits are durable and must not be overwritten by an earlier reply.
      // They will be reconciled once delivered; only keep the current local view meanwhile.
      if (
        s.pending.some(
          (p) => p.conversation === row.conversation && p.id === row.id,
        )
      )
        continue;
      changes[mk][row.id] = item.rev;
      const index = changes[key].findIndex((r) => r.id === row.id);
      if (item.deleted) {
        if (index >= 0) changes[key].splice(index, 1);
      } else if (index >= 0) {
        const local = changes[key][index];
        changes[key][index] = {
          ...row,
          url: local.url,
          title: local.title,
          ...(local.originalUrl ? { originalUrl: local.originalUrl } : {}),
        };
      } else changes[key].push(row);
      touched.add(row.conversation);
    }
    if (paletteChanges.length) {
      const colors = new Set(await palette());
      for (const item of paletteChanges) {
        if (
          customColors([item.color]).length !== 1 ||
          !Number.isSafeInteger(item.rev) ||
          item.rev <= 0 ||
          item.rev > result.cursor ||
          typeof item.deleted !== "boolean"
        )
          throw new Error("Invalid shared custom colour");
        if (s.pending.some((p) => p.color === item.color)) continue;
        if (item.deleted) colors.delete(item.color);
        else colors.add(item.color);
      }
      changes[SAVED_COLORS_KEY] = [...colors];
    }
    const library = await read(LIBRARY_KEY, null);
    if (library && touched.size) {
      changes[LIBRARY_KEY] = library.filter(
        (r) => !touched.has(r.conversation),
      );
      for (const conversation of touched) {
        const summary = summarize(conversation, changes[keyFor(conversation)]);
        if (summary) changes[LIBRARY_KEY].push(summary);
      }
    }
    s.cursor = result.cursor;
    s.garbage = [...ack].map(pendingKey);
    s.more = !!result.more;
    s.conflicts = result.conflictCount;
    s.error = "";
    if (!s.pending.length && !s.bootstrap.length && !s.more)
      s.lastSync = Date.now();
    changes[SYNC_KEY] = s;
    // Persist received records/cursor/acks together; stale outgoing keys are harmless.
    await storage.set(changes);
    if (ack.size) await storage.remove([...ack].map(pendingKey));
    return s.pending.length || s.bootstrap.length || s.more;
  }
  function run() {
    if (flight) return flight;
    flight = (async () => {
      try {
        // Bound an event's work. Further user activity / Sync now resumes the cursor.
        const start = Date.now();
        for (let i = 0; i < 40 && Date.now() - start < 8000; i++) {
          const sent = await serial(prepare);
          if (!sent) break;
          const result = await native(sent);
          if (!(await serial(() => apply(result, sent)))) break;
        }
      } catch (error) {
        await serial(async () => {
          const s = await state();
          if (s)
            await storage.set({
              [SYNC_KEY]: { ...s, error: error.message || String(error) },
            });
        });
      } finally {
        flight = null;
      }
      return status();
    })();
    return flight;
  }
  async function pause(paused) {
    const s = await state();
    if (s) await storage.set({ [SYNC_KEY]: { ...s, paused: !!paused } });
    return status();
  }
  async function conflicts(after = 0) {
    const s = await state();
    if (!s?.enabled) throw new Error("Connect local sync first.");
    return native({ command: "conflicts", database: s.database, after });
  }
  return { commit, connect, run, pause, status, conflicts };
}
