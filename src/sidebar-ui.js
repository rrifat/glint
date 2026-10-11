import { readDraft, writeDraft } from "./editor-drafts.js";
import { makeReviewEditor } from "./review-ui.js";
import { makeCollectionPicker } from "./collection-picker.js";
import { COLORS, colorValue } from "./colors.js";
import { loadSavedColors, deleteSavedColor } from "./saved-colors.js";
import { legacySource } from "./sources.js";
import { makeEditorTabs } from "./editor-tabs.js";
import { colourCaption } from "./colour-filter.js";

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
  {
    change,
    jump,
    drafts,
    sourceLink,
    organisationSaved,
    enrich,
    selection,
    editId,
    current = false,
    showSource = false,
    colourLabels = () => ({}),
  },
) {
  let annotation = initial;
  const draftKey = JSON.stringify([initial.conversation, initial.id]);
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
  let customColourSelected = false;
  let colourLoadVersion = 0;
  let select,
    picker,
    note,
    saveNote,
    noteStatus,
    collectionPicker,
    reviewEditor;
  editor.addEventListener("toggle", () => {
    if (!editor.open) {
      if (
        note &&
        (drafts.has(draftKey) ||
          collectionPicker?.dirty() ||
          reviewEditor?.changed())
      ) {
        editor.open = true;
        noteStatus.textContent =
          "Unsaved changes — save or discard before closing.";
      }
      return;
    }
    if (select) return;
    if (organisationSaved) {
      collectionPicker = makeCollectionPicker(annotation, () => {
        if (noteStatus) noteStatus.textContent = "Unsaved";
      });
      reviewEditor = makeReviewEditor(
        annotation,
        (unsaved) => {
          if (noteStatus)
            noteStatus.textContent =
              drafts.has(draftKey) ||
              collectionPicker?.dirty() ||
              reviewEditor?.commonChanged()
                ? "Unsaved highlight changes"
                : reviewEditor?.changed()
                  ? "Unsaved study sheet changes"
                  : unsaved === false
                    ? "Saved"
                    : "Unsaved";
        },
        { jump },
      );
    }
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
        element("option", {
          text: colourCaption(color, colourLabels()),
          attrs: { value: color },
        }),
      );
    select.append(
      element("option", { text: "Custom…", attrs: { value: "custom" } }),
    );
    const colourLabel = element("label", { text: "Colour " });
    const savedStatus = element("span", {
      className: "muted saved-colour-status",
      attrs: { role: "status" },
    });
    const savedManager = element("details", {
      className: "saved-colour-manager",
    });
    savedManager.append(element("summary", { text: "Manage saved colours" }));
    const savedRows = element("div", { className: "saved-colour-list" });
    savedManager.append(savedRows);
    async function refreshColors() {
      const version = ++colourLoadVersion;
      try {
        const colors = await loadSavedColors();
        if (version !== colourLoadVersion) return;
        for (const option of select.options)
          if (COLORS.includes(option.value))
            option.textContent = colourCaption(option.value, colourLabels());
        const value = customColourSelected ? "custom" : annotation.color;
        for (const option of select.querySelectorAll("[data-saved]"))
          option.remove();
        for (const color of colors)
          select.append(
            element("option", {
              text: colourLabels()[colorValue(color)]
                ? colourCaption(color, colourLabels())
                : `Saved ${color}`,
              attrs: { value: color, "data-saved": "" },
            }),
          );
        select.value =
          !customColourSelected &&
          [...select.options].some((option) => option.value === value)
            ? value
            : "custom";
        if (picker) picker.hidden = select.value !== "custom";
        savedRows.replaceChildren(
          ...colors.map((color) =>
            element("button", {
              text: `Delete ${color}`,
              className: "saved-colour-delete",
              attrs: {
                "aria-label": `Delete saved colour ${color}`,
                style: `--saved-colour: ${color}`,
              },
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
      customColourSelected = select.value === "custom";
      picker.hidden = select.value !== "custom";
      if (select.value !== "custom")
        void change(annotation, { color: select.value });
      else picker.focus();
    });
    picker.addEventListener("change", async () => {
      if (await change(annotation, { color: picker.value })) {
        customColourSelected = false;
        await refreshColors();
      }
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
    const noteLabel = element("label", {
      className: "note",
      text: "Your note or takeaway",
    });
    note = element("textarea", {
      attrs: {
        "aria-label": "Highlight note",
        placeholder:
          "Why did you save this? Add an idea, takeaway or something to try.",
        rows: "2",
      },
    });
    note.value = drafts.get(draftKey) ?? annotation.note ?? "";
    const initialNote = note.value;
    void readDraft(annotation)
      .then((saved) => {
        if (
          typeof saved.note === "string" &&
          note.value === initialNote &&
          !drafts.has(draftKey)
        ) {
          note.value = saved.note;
          drafts.set(draftKey, saved.note);
          noteStatus.textContent = "Unsaved draft restored";
        }
      })
      .catch((error) => {
        noteStatus.textContent = error.message;
      });
    noteStatus = element("span", {
      className: "muted",
      attrs: { role: "status" },
    });
    saveNote = element("button", {
      className: "save-note",
      text: organisationSaved ? "Save changes" : "Save note",
      on: {
        click: async () => {
          const value = note.value;
          saveNote.disabled = true;
          let ok;
          try {
            if (collectionPicker) {
              const review = reviewEditor.value();
              await collectionPicker.save(value, review);
              reviewEditor.saved(review);
              await organisationSaved();
              ok = true;
            } else ok = await change(annotation, { note: value });
          } catch (error) {
            noteStatus.textContent = error.message;
            saveNote.disabled = false;
            return;
          }
          if (ok && note.value === value) {
            drafts.delete(draftKey);
            void writeDraft(annotation, "note", undefined).catch((error) => {
              noteStatus.textContent = `Saved, but the temporary draft could not be cleared: ${error.message}`;
            });
            noteStatus.textContent = reviewEditor?.changed()
              ? "Note, topics and review saved · Unsaved expression sheet"
              : "Saved";
          } else if (!ok) noteStatus.textContent = "Not saved — try again";
          saveNote.disabled = false;
        },
      },
    });
    if (collectionPicker) {
      saveNote.disabled = true;
      void collectionPicker.ready.then(() => {
        saveNote.disabled = false;
      });
    }
    note.addEventListener("input", () => {
      drafts.set(draftKey, note.value);
      void writeDraft(annotation, "note", note.value).catch((error) => {
        noteStatus.textContent = error.message;
      });
      noteStatus.textContent = "Unsaved";
    });
    noteLabel.append(note);
    const footer = element("div", { className: "editor-footer" });
    footer.append(saveNote);
    const sourceChoice = editor.querySelector(".source-choice");
    const sections = [
      {
        key: "note",
        label: "Note & colour",
        content: [...(sourceChoice ? [sourceChoice] : []), controls, noteLabel],
      },
    ];
    if (collectionPicker)
      sections.push({
        key: "topics",
        label: "Topics",
        content: [collectionPicker.node],
      });
    if (reviewEditor)
      sections.push(
        { key: "review", label: "Review", content: [reviewEditor.node] },
        {
          key: "english",
          label: "Learn English",
          content: [reviewEditor.learningNode],
        },
      );
    const workspace = makeEditorTabs(sections, (key) => {
      footer.hidden = key === "english";
    });
    editor.append(workspace.node, footer, noteStatus);
    if (organisationSaved)
      footer.append(
        element("button", {
          className: "discard-changes",
          text: "Discard changes",
          on: {
            click: () => {
              drafts.delete(draftKey);
              void writeDraft(annotation, "note", undefined).catch((error) => {
                noteStatus.textContent = error.message;
              });
              note.value = annotation.note || "";
              collectionPicker.reset();
              reviewEditor.reset();
              noteStatus.textContent = "Changes discarded";
              editor.open = false;
            },
          },
        }),
      );
    update(annotation);
  });
  const context = element("details", { className: "saved-context" });
  context.append(element("summary", { text: "Source and context" }));
  const contextBody = element("div", { className: "context-body" });
  context.append(contextBody);
  let contextRevision;
  function renderContext() {
    const revision = JSON.stringify([
      annotation.context ?? null,
      annotation.title,
      annotation.url,
      annotation.source,
    ]);
    if (revision === contextRevision) return;
    contextRevision = revision;
    contextBody.replaceChildren();
    if (annotation.url) {
      contextBody.append(
        element("strong", { text: "Source" }),
        element("p", { text: annotation.title || annotation.url }),
        element("p", { className: "muted", text: annotation.url }),
        element("button", {
          text: "Open original",
          on: { click: () => void jump(annotation) },
        }),
      );
    }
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
  const archive = element("button", {
    className: "archive-highlight",
    text: initial.archived ? "Restore highlight" : "Archive highlight",
    on: {
      click: () => void change(annotation, { archived: !annotation.archived }),
    },
  });
  if (selection) article.append(selection.checkbox(initial));
  const origin = element("p", { className: "card-source muted" });
  if (showSource) article.append(origin);
  article.append(quote, sourceStatus, recoveryStatus, context, editor);
  if (organisationSaved) article.append(archive);
  function update(next) {
    reviewEditor?.update(next);
    if (annotation.color !== next.color) customColourSelected = false;
    annotation = next;
    origin.textContent = `${website(next.url)} · ${next.title || next.url || "Saved page"}`;
    archive.textContent = next.archived
      ? "Restore highlight"
      : "Archive highlight";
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
      next.note || drafts.has(draftKey)
        ? "Edit highlight · Note"
        : "Edit highlight";
    dot.title = colourCaption(next.color, colourLabels());
    if (select)
      for (const option of select.options) {
        if (COLORS.includes(option.value))
          option.textContent = colourCaption(option.value, colourLabels());
        else if (option.hasAttribute("data-saved"))
          option.textContent = colourLabels()[colorValue(option.value)]
            ? colourCaption(option.value, colourLabels())
            : `Saved ${option.value}`;
      }
    if (select && document.activeElement !== select)
      select.value =
        !customColourSelected &&
        [...select.options].some((option) => option.value === next.color)
          ? next.color
          : "custom";
    if (picker && document.activeElement !== picker) {
      picker.value = colorValue(next.color);
      picker.hidden = select.value !== "custom";
    }
    if (note && document.activeElement !== note && !drafts.has(draftKey))
      note.value = next.note || "";
  }
  update(initial);
  if (editId === initial.id && current)
    queueMicrotask(() => {
      editor.open = true;
      editor.dispatchEvent(new Event("toggle"));
    });
  editor.addEventListener("toggle", () => {
    if (!editor.open) reviewEditor?.cancelGeneration();
  });
  return {
    node: article,
    update,
    dispose() {
      reviewEditor?.dispose();
    },
  };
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
    const visible = handlers.externalPaging ? rows : rows.slice(0, limit);
    const cardKey = (a) => JSON.stringify([a.conversation, a.id]);
    const ids = new Set(visible.map(cardKey));
    for (const id of cards.keys())
      if (!ids.has(id)) {
        cards.get(id).dispose();
        cards.delete(id);
      }
    const children = visible.map((annotation) => {
      if (!cards.has(cardKey(annotation)))
        cards.set(cardKey(annotation), makeCard(annotation, handlers));
      const card = cards.get(cardKey(annotation));
      card.update(annotation);
      return card.node;
    });
    if (!handlers.externalPaging && rows.length > limit) {
      more.textContent = `Show 25 more · ${rows.length - limit} remaining`;
      children.push(more);
    }
    reconcile(node, children);
    handlers.selection?.refresh();
  }
  return {
    node,
    dispose() {
      for (const card of cards.values()) card.dispose();
      cards.clear();
      rows = [];
    },
    update(next) {
      rows = [...next].sort((a, b) => b.createdAt - a.createdAt);
      render();
    },
  };
}
