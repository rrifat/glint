import { readDraft, writeDraft } from "./editor-drafts.js";
import { browser } from "./browser.js";
import { requireBackgroundFeature } from "./background-features.js";
import { element } from "./sidebar-ui.js";
const drafts = new Map();
export function makeCollectionPicker(annotation, onDirty) {
  const key = JSON.stringify([annotation.conversation, annotation.id]);
  const node = element("section", { className: "collection-picker" });
  const filter = element("input", {
    attrs: {
      type: "search",
      placeholder: "Find a topic",
      "aria-label": "Find a topic",
      maxlength: "160",
    },
  });
  const list = element("div", { className: "collection-options" });
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const name = element("input", {
    attrs: {
      placeholder: "New topic name",
      "aria-label": "New topic name",
      maxlength: "160",
    },
  });
  const create = element("button", {
    text: "Create topic",
    attrs: { type: "button" },
  });
  let selected = new Set(),
    initial = new Set(),
    collections = [],
    loaded = false;
  const render = () => {
    list.replaceChildren(
      ...collections
        .filter(
          (c) =>
            !c.deleted &&
            c.name
              .toLocaleLowerCase()
              .includes(filter.value.toLocaleLowerCase()),
        )
        .map((c) => {
          const label = element("label");
          const input = element("input", { attrs: { type: "checkbox" } });
          input.checked = selected.has(c.id);
          input.addEventListener("change", () => {
            if (input.checked) selected.add(c.id);
            else selected.delete(c.id);
            drafts.set(key, new Set(selected));
            status.textContent = "Unsaved topic changes — choose Save changes.";
            void writeDraft(annotation, "collections", [...selected]).catch(
              (e) => {
                status.textContent = e.message;
              },
            );
            onDirty();
          });
          label.append(input, element("span", { text: c.name }));
          return label;
        }),
    );
  };
  async function request(message) {
    const r = await browser.runtime.sendMessage({
      type: "organisation",
      ...message,
    });
    if (!r?.ok)
      throw new Error(r?.error || "Could not organise this highlight.");
    return r;
  }
  async function load() {
    try {
      const result = await request({ action: "read" });
      collections = result.collections;
      if (!loaded) {
        initial = new Set(
          result.memberships
            .filter(
              (m) =>
                m.active &&
                m.conversation === annotation.conversation &&
                m.highlightId === annotation.id,
            )
            .map((m) => m.collectionId),
        );
        const saved = await readDraft(annotation);
        selected = new Set(drafts.get(key) || saved.collections || initial);
        loaded = true;
      }
      render();
      status.textContent =
        selected.size !== initial.size ||
        [...selected].some((id) => !initial.has(id))
          ? "Unsaved topic changes — choose Save changes."
          : collections.some((c) => !c.deleted)
            ? ""
            : "Create a topic to organise this highlight.";
    } catch (e) {
      status.textContent = e.message;
    }
  }
  create.addEventListener("click", async () => {
    create.disabled = true;
    try {
      const result = await request({ action: "create", name: name.value });
      selected.add(result.collection.id);
      name.value = "";
      drafts.set(key, new Set(selected));
      await writeDraft(annotation, "collections", [...selected]);
      onDirty();
      await load();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      create.disabled = false;
    }
  });
  filter.addEventListener("input", render);
  node.append(
    element("h3", { text: "Topics" }),
    element("p", {
      className: "muted",
      text: "Choose Save changes to apply topic selections. Topic counts include saved highlights.",
    }),
    filter,
    list,
    name,
    create,
    status,
  );
  const ready = load();
  return {
    node,
    ready,
    async save(note, review) {
      if (!loaded)
        throw new Error(
          "Topics have not loaded. Try opening the editor again.",
        );
      const submitted = new Set(selected);
      await requireBackgroundFeature("saveHighlight");
      await request({
        action: "save-highlight",
        conversation: annotation.conversation,
        highlightId: annotation.id,
        note,
        ...(review === undefined ? {} : { review }),
        collectionIds: [...submitted],
      });
      initial = submitted;
      status.textContent = "Topics saved";
      if (
        selected.size === submitted.size &&
        [...selected].every((id) => submitted.has(id))
      ) {
        drafts.delete(key);
        await writeDraft(annotation, "collections", undefined);
      }
    },
    reset() {
      selected = new Set(initial);
      drafts.delete(key);
      void writeDraft(annotation, "collections", undefined).catch((e) => {
        status.textContent = e.message;
      });
      render();
    },
    dirty() {
      return (
        selected.size !== initial.size ||
        [...selected].some((id) => !initial.has(id))
      );
    },
  };
}
