import { browser } from "./browser.js";
import { element, makeList } from "./sidebar-ui.js";
import { LIBRARY_KEY, readConversation } from "./storage.js";
import { COLLECTIONS_KEY, MEMBERSHIPS_KEY } from "./organisation-data.js";
import { matchesColour } from "./colour-filter.js";
export function membershipLookup(memberships) {
  const result = new Map();
  for (const membership of memberships) {
    if (!membership.active) continue;
    const key = JSON.stringify([
      membership.conversation,
      membership.highlightId,
    ]);
    if (!result.has(key)) result.set(key, new Set());
    result.get(key).add(membership.collectionId);
  }
  return result;
}
export function inScope(
  row,
  { archive = "active", topic = "all", source = "", colour = "" } = {},
  memberships = [],
) {
  if (archive !== "all" && Boolean(row.archived) !== (archive === "archived"))
    return false;
  if (source && row.conversation !== source) return false;
  if (!matchesColour(row, colour)) return false;
  const ids =
    memberships instanceof Map
      ? [...(memberships.get(JSON.stringify([row.conversation, row.id])) || [])]
      : memberships
          .filter(
            (m) =>
              m.active &&
              m.conversation === row.conversation &&
              m.highlightId === row.id,
          )
          .map((m) => m.collectionId);
  return (
    topic === "all" ||
    (topic === "unsorted" ? !ids.length : ids.includes(topic))
  );
}
export function makeTopics({ handlers, onScope, showError }) {
  const node = element("section", { className: "topics-view" });
  node.hidden = true;
  const chooser = element("select", { attrs: { "aria-label": "Topic" } });
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const title = element("input", {
    attrs: { "aria-label": "Topic name", maxlength: "160" },
  });
  const description = element("textarea", {
    attrs: { "aria-label": "Topic description", maxlength: "2000", rows: "2" },
  });
  const manage = element("details", { className: "topic-management" });
  manage.append(element("summary", { text: "Manage topic" }));
  manage.addEventListener("toggle", () => {
    if (manage.open && !title.isConnected)
      manage.append(title, description, save);
  });
  const save = element("button", { text: "Save topic" }),
    remove = element("button", { text: "Delete topic" }),
    cancelDelete = element("button", { text: "Cancel deletion" });
  cancelDelete.hidden = true;
  remove.className = "delete-topic";
  remove.disabled = true;
  const topicActions = element("div", { className: "topic-actions" });
  const deletionNote = element("p", {
    className: "muted",
    text: "Deleting a topic keeps its highlights saved. They remain in Sources and any other topics.",
  });
  topicActions.append(
    element("h3", { text: "Delete a topic" }),
    deletionNote,
    remove,
    cancelDelete,
  );
  const createName = element("input", {
    attrs: {
      "aria-label": "Create topic name",
      placeholder: "New topic name",
      maxlength: "160",
    },
  });
  const create = element("button", { text: "Create topic" });
  const list = makeList({ ...handlers, externalPaging: true });
  let token = 0,
    visible = false,
    limit = 25,
    collections = [],
    scope = { topic: "all", archive: "active" },
    deletePending = false;
  const more = element("button", {
    className: "show-more",
    text: "Show 25 more",
  });
  more.hidden = true;
  const resetDelete = () => {
    deletePending = false;
    remove.textContent = "Delete topic";
    cancelDelete.hidden = true;
  };
  async function request(message) {
    const r = await browser.runtime.sendMessage({
      type: "organisation",
      ...message,
    });
    if (!r?.ok) throw new Error(r?.error || "Could not update topic.");
    return r;
  }
  async function refresh() {
    if (!visible) return;
    const current = ++token;
    status.textContent = "Loading topics…";
    try {
      const data = await browser.storage.local.get([
        COLLECTIONS_KEY,
        MEMBERSHIPS_KEY,
        LIBRARY_KEY,
      ]);
      const groups = data[COLLECTIONS_KEY] || [],
        validGroups = new Set(
          groups.filter((c) => !c.deleted).map((c) => c.id),
        );
      const memberships = membershipLookup(
        (data[MEMBERSHIPS_KEY] || []).filter((m) =>
          validGroups.has(m.collectionId),
        ),
      );
      let summaries = data[LIBRARY_KEY];
      if (!summaries) {
        const r = await browser.runtime.sendMessage({ type: "library" });
        if (!r?.ok)
          throw new Error(r?.error || "Could not read saved highlights.");
        summaries = r.summaries;
      }
      const counts = new Map([
        ["all", 0],
        ["unsorted", 0],
        ...groups.filter((c) => !c.deleted).map((c) => [c.id, 0]),
      ]);
      const rows = [];
      let count = 0;
      for (const summary of [...summaries].sort(
        (a, b) => b.updatedAt - a.updatedAt,
      )) {
        if (current !== token) return;
        for (const row of [
          ...(await readConversation(summary.conversation)),
        ].sort((a, b) => b.createdAt - a.createdAt)) {
          if (!inScope(row, { archive: scope.archive, colour: scope.colour }, [])) continue;
          counts.set("all", counts.get("all") + 1);
          const ids =
            memberships.get(JSON.stringify([row.conversation, row.id])) ||
            new Set();
          if (!ids.size) counts.set("unsorted", counts.get("unsorted") + 1);
          for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
          if (inScope(row, scope, memberships)) {
            count++;
            if (rows.length < limit) rows.push(row);
          }
        }
      }
      if (current !== token) return;
      collections = groups.filter((c) => !c.deleted);
      if (!counts.has(scope.topic)) {
        scope.topic = "all";
        onScope(scope);
        void refresh();
        return;
      }
      chooser.replaceChildren(
        ...[
          ["all", "All"],
          ["unsorted", "Unsorted"],
          ...collections.map((c) => [c.id, c.name]),
        ].map(([id, name]) =>
          element("option", {
            text: `${name} (${counts.get(id) || 0})`,
            attrs: { value: id },
          }),
        ),
      );
      chooser.value = scope.topic;
      const collection = collections.find((c) => c.id === scope.topic);
      manage.hidden = !collection;
      remove.disabled = !collection;
      deletionNote.textContent = collection
        ? `Delete “${collection.name}” while keeping its highlights saved in Sources and other topics.`
        : "Select a named topic from the topic menu above to delete it. All and Unsorted are views.";
      if (collection && !manage.open) {
        title.value = collection.name;
        description.value = collection.description;
      }
      list.update(rows);
      status.textContent = `${count} ${count === 1 ? "highlight" : "highlights"} · ${rows.length} loaded`;
      more.hidden = count <= limit;
    } catch (e) {
      if (current === token) {
        status.textContent = e.message;
        showError(e);
      }
    }
  }
  chooser.addEventListener("change", () => {
    scope.topic = chooser.value;
    limit = 25;
    resetDelete();
    manage.open = false;
    onScope(scope);
    void refresh();
  });
  more.addEventListener("click", () => {
    limit += 25;
    void refresh();
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await request({
        action: "edit",
        id: scope.topic,
        name: title.value,
        description: description.value,
      });
      manage.open = false;
      await refresh();
    } catch (e) {
      showError(e);
    } finally {
      save.disabled = false;
    }
  });
  remove.addEventListener("click", async () => {
    if (!deletePending) {
      deletePending = true;
      remove.textContent = "Confirm topic deletion";
      cancelDelete.hidden = false;
      return;
    }
    remove.disabled = true;
    try {
      await request({ action: "delete", id: scope.topic });
      scope.topic = "all";
      onScope(scope);
      resetDelete();
      manage.open = false;
      await refresh();
    } catch (e) {
      showError(e);
    } finally {
      remove.disabled = !collections.some((c) => c.id === scope.topic);
    }
  });
  cancelDelete.addEventListener("click", resetDelete);
  create.addEventListener("click", async () => {
    create.disabled = true;
    try {
      const r = await request({ action: "create", name: createName.value });
      createName.value = "";
      scope.topic = r.collection.id;
      onScope(scope);
      await refresh();
    } catch (e) {
      showError(e);
    } finally {
      create.disabled = false;
    }
  });

  node.append(
    element("h2", { text: "Topics" }),
    element("p", {
      className: "view-description",
      text: "Bring highlights together around an idea.",
    }),
    chooser,
    createName,
    create,
    manage,
    topicActions,
    status,
    list.node,
    more,
  );
  return {
    node,
    refresh,
    scope: () => scope,
    setArchive(archive) {
      scope.archive = archive;
      limit = 25;
      void refresh();
    },
    setColour(colour) {
      scope.colour = colour;
      limit = 25;
      void refresh();
    },
    show(value) {
      visible = value;
      node.hidden = !value;
      if (value) void refresh();
      else {
        ++token;
        list.update([]);
      }
    },
  };
}
