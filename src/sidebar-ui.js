import { COLORS, colorValue, colorName } from "./colors.js";
import { loadSavedColors, deleteSavedColor } from "./saved-colors.js";
import { legacySource } from "./sources.js";

export function element(tag, { className, text, attrs = {}, on = {} } = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attrs))
    node.setAttribute(name, value);
  for (const [event, handler] of Object.entries(on))
    node.addEventListener(event, handler);
  return node;
}
export function reconcile(parent, children) {
  children.forEach((child, index) => {
    if (parent.children[index] !== child)
      parent.insertBefore(child, parent.children[index] || null);
  });
  while (parent.children.length > children.length)
    parent.lastElementChild.remove();
}
export function website(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Saved pages";
  }
}
export function makeCard(
  initial,
  { change, jump, drafts, sourceLink, current = false },
) {
  let annotation = initial;
  const article = element("article", { className: "highlight-card" });
  const quote = element("button", {
    className: "quote",
    on: { click: () => void jump(annotation) },
  });
  const editor = element("details", { className: "editor" });
  const recoveryStatus = element("p", { className: "muted" });
  const sourceStatus = element("p", { className: "muted source-status" });
  recoveryStatus.hidden = true;
  const summary = element("summary");
  const label = element("span", { text: "Edit highlight" });
  const dot = element("span", {
    className: "colour-dot",
    attrs: { "aria-hidden": "true" },
  });
  summary.append(dot, label);
  editor.append(summary);
  let select, picker, note, saveNote, noteStatus;
  editor.addEventListener("toggle", () => {
    if (!editor.open || select) return;
    if (current && legacySource(annotation) && sourceLink) {
      const choices = element("div", { className: "source-choice" });
      const explanation = element("p", {
        className: "muted",
        text: "Choose where this older highlight belongs. Confirmation replaces it with a linked copy, keeping its colour and saved note.",
      });
      const result = element("p", {
        className: "muted",
        attrs: { role: "status" },
      });
      const confirm = element("button", {
        text: "Confirm source",
        attrs: { hidden: "" },
      });
      const cancel = element("button", {
        text: "Cancel",
        attrs: { hidden: "" },
      });
      let preview, destination;
      const buttons = [
        ["document", "Link to open document"],
        ["conversation", "Use in conversation"],
      ].map(([value, text]) =>
        element("button", {
          text,
          on: {
            click: async () => {
              preview = null;
              confirm.hidden = cancel.hidden = true;
              buttons.forEach((b) => (b.disabled = true));
              try {
                preview = await sourceLink(annotation, value);
                destination = value;
                result.textContent = `Found one matching passage in ${preview.name}. Confirm this source.`;
                confirm.hidden = cancel.hidden = false;
              } catch (error) {
                result.textContent = error.message;
              } finally {
                buttons.forEach((b) => (b.disabled = false));
              }
            },
          },
        }),
      );
      cancel.addEventListener("click", () => {
        preview = null;
        confirm.hidden = cancel.hidden = true;
        result.textContent = "";
      });
      confirm.addEventListener("click", async () => {
        if (!preview) return;
        confirm.disabled = cancel.disabled = true;
        buttons.forEach((b) => (b.disabled = true));
        try {
          await sourceLink(annotation, destination, preview);
          result.textContent = "Source linked.";
        } catch (error) {
          result.textContent = error.message;
        } finally {
          preview = null;
          confirm.hidden = cancel.hidden = true;
          confirm.disabled = cancel.disabled = false;
          buttons.forEach((b) => (b.disabled = false));
        }
      });
      choices.append(explanation, ...buttons, result, confirm, cancel);
      editor.append(choices);
    }
    const controls = element("div", { className: "actions" });
    select = element("select", { attrs: { "aria-label": "Highlight colour" } });
    for (const color of COLORS)
      select.append(
        element("option", { text: colorName(color), attrs: { value: color } }),
      );
    select.append(
      element("option", { text: "Custom…", attrs: { value: "custom" } }),
    );
    const colourLabel = element("label", { text: "Colour " });
    const savedStatus = element("span", {
      className: "muted",
      attrs: { role: "status" },
    });
    const savedManager = element("details");
    savedManager.append(element("summary", { text: "Manage saved colours" }));
    const savedRows = element("div");
    savedManager.append(savedRows);
    async function refreshColors() {
      try {
        const colors = await loadSavedColors();
        const value = select.value;
        for (const option of select.querySelectorAll("[data-saved]"))
          option.remove();
        for (const color of colors)
          select.append(
            element("option", {
              text: `Saved ${color}`,
              attrs: { value: color, "data-saved": "" },
            }),
          );
        select.value = [...select.options].some(
          (option) => option.value === value,
        )
          ? value
          : "custom";
        if (picker) picker.hidden = select.value !== "custom";
        savedRows.replaceChildren(
          ...colors.map((color) =>
            element("button", {
              text: `Delete ${color}`,
              attrs: { "aria-label": `Delete saved colour ${color}` },
              on: {
                click: async (event) => {
                  const button = event.currentTarget;
                  button.disabled = true;
                  try {
                    await deleteSavedColor(color);
                    await refreshColors();
                    savedManager.querySelector("summary").focus();
                    savedStatus.textContent =
                      "Saved colour deleted. Existing highlights are unchanged.";
                  } catch (error) {
                    savedStatus.textContent = error.message;
                    button.disabled = false;
                  }
                },
              },
            }),
          ),
        );
        savedManager.hidden = !colors.length;
        savedStatus.textContent = "Custom colours are saved for reuse.";
      } catch (error) {
        savedStatus.textContent = error.message;
      }
    }
    void refreshColors();
    select.addEventListener("focus", () => void refreshColors());
    colourLabel.append(select);
    picker = element("input", {
      attrs: { type: "color", "aria-label": "Custom highlight colour" },
    });
    select.addEventListener("change", () => {
      picker.hidden = select.value !== "custom";
      if (select.value !== "custom")
        void change(annotation, { color: select.value });
      else picker.focus();
    });
    picker.addEventListener("change", async () => {
      if (await change(annotation, { color: picker.value }))
        await refreshColors();
    });
    controls.append(
      colourLabel,
      picker,
      savedStatus,
      savedManager,
      element("button", {
        className: "remove",
        text: "Remove",
        attrs: { title: "Remove highlight" },
        on: { click: () => void change(annotation, {}, "delete") },
      }),
    );
    const noteLabel = element("label", { className: "note", text: "Note" });
    note = element("textarea", {
      attrs: {
        "aria-label": "Highlight note",
        placeholder: "Add a thought…",
        rows: "2",
      },
    });
    note.value = drafts.get(annotation.id) ?? annotation.note ?? "";
    noteStatus = element("span", {
      className: "muted",
      attrs: { role: "status" },
    });
    saveNote = element("button", {
      className: "save-note",
      text: "Save note",
      on: {
        click: async () => {
          const value = note.value;
          saveNote.disabled = true;
          const ok = await change(annotation, { note: value });
          if (ok && note.value === value) {
            drafts.delete(annotation.id);
            noteStatus.textContent = "Saved";
          } else if (!ok) noteStatus.textContent = "Not saved — try again";
          saveNote.disabled = false;
        },
      },
    });
    note.addEventListener("input", () => {
      drafts.set(annotation.id, note.value);
      noteStatus.textContent = "Unsaved";
    });
    noteLabel.append(note);
    editor.append(controls, noteLabel, saveNote, noteStatus);
    update(annotation);
  });
  const context = element("details", { className: "saved-context" });
  context.append(element("summary", { text: "Show context" }));
  const contextBody = element("div", { className: "context-body" });
  context.append(contextBody);
  let contextRevision;
  function renderContext() {
    const revision = JSON.stringify(annotation.context ?? null);
    if (revision === contextRevision) return;
    contextRevision = revision;
    contextBody.replaceChildren();
    const snapshot = annotation.context;
    if (!snapshot) {
      contextBody.append(
        element("p", {
          className: "muted",
          text: "No context was captured for this highlight.",
        }),
      );
      return;
    }
    const labels = {
      heading: "Heading",
      before: "Before passage",
      after: "After passage",
      question: "Related question",
      location: "Location",
    };
    for (const [field, label] of Object.entries(labels)) {
      if (!snapshot[field]) continue;
      contextBody.append(
        element("strong", { text: label }),
        element("p", { text: snapshot[field] }),
      );
    }
    contextBody.append(
      element("p", {
        className: "muted",
        text: `Saved snapshot · ${new Date(snapshot.capturedAt).toLocaleString()} · ${snapshot.status === "missing" ? "Context unavailable" : snapshot.status === "partial" ? "Partial context" : "Surrounding paragraphs captured"}${snapshot.truncated.length ? " · Some text shortened" : ""}`,
      }),
    );
    if (!snapshot.question && annotation.provider !== "web")
      contextBody.append(
        element("p", {
          className: "muted",
          text: "Related question not established.",
        }),
      );
  }
  context.addEventListener("toggle", () => {
    if (context.open) renderContext();
  });
  article.append(quote, sourceStatus, recoveryStatus, context, editor);
  function update(next) {
    annotation = next;
    if (context.open) renderContext();
    sourceStatus.hidden = !legacySource(next) && next.scope !== "document";
    sourceStatus.textContent = legacySource(next)
      ? "Unresolved · source not recorded. Choose a source in Edit highlight."
      : next.scope === "document"
        ? `${next.source.name} · ${
            !current
              ? "File highlight"
              : next.sourceStatus === "matched"
                ? "Matched in original file"
                : next.sourceStatus === "closed"
                  ? "Unresolved · open the original file"
                  : "Unresolved · passage missing, changed or ambiguous"
          }`
        : "";
    recoveryStatus.hidden = !next.recovery;
    recoveryStatus.textContent =
      !current || next.scope === "document" || legacySource(next)
        ? "Linked copy · edits are independent of the original"
        : next.recoveryStatus === "matched"
          ? "Linked copy · matched in loaded text"
          : next.recoveryStatus === "ambiguous"
            ? "Linked copy · unresolved: ambiguous match"
            : "Linked copy · unresolved: passage not found in loaded text";
    article.style.setProperty("--accent", colorValue(next.color));
    quote.textContent = next.anchor.exact;
    quote.title = current ? "Go to passage" : "Open saved page";
    label.textContent =
      next.note || drafts.has(next.id)
        ? "Edit highlight · Note"
        : "Edit highlight";
    dot.title = colorName(next.color);
    if (select && document.activeElement !== select)
      select.value = [...select.options].some(
        (option) => option.value === next.color,
      )
        ? next.color
        : "custom";
    if (picker && document.activeElement !== picker) {
      picker.value = colorValue(next.color);
      picker.hidden = select.value !== "custom";
    }
    if (note && document.activeElement !== note && !drafts.has(next.id))
      note.value = next.note || "";
  }
  update(initial);
  return { node: article, update };
}

export function makeList(handlers) {
  const node = element("div");
  const cards = new Map();
  let rows = [],
    limit = 25;
  const more = element("button", {
    className: "show-more",
    on: {
      click: () => {
        limit += 25;
        render();
      },
    },
  });
  function render() {
    const visible = rows.slice(0, limit);
    const ids = new Set(visible.map((a) => a.id));
    for (const id of cards.keys()) if (!ids.has(id)) cards.delete(id);
    const children = visible.map((annotation) => {
      if (!cards.has(annotation.id))
        cards.set(annotation.id, makeCard(annotation, handlers));
      const card = cards.get(annotation.id);
      card.update(annotation);
      return card.node;
    });
    if (rows.length > limit) {
      more.textContent = `Show 25 more · ${rows.length - limit} remaining`;
      children.push(more);
    }
    reconcile(node, children);
  }
  return {
    node,
    update(next) {
      rows = [...next].sort((a, b) => b.createdAt - a.createdAt);
      render();
    },
  };
}
