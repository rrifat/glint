import { readDraft, writeDraft } from "./editor-drafts.js";
import { COLORS, colorValue } from "./colors.js";
import { loadSavedColors, deleteSavedColor } from "./saved-colors.js";
import { legacySource } from "./sources.js";
import { makeEditorTabs } from "./editor-tabs.js";
import { colourCaption, colourTitle } from "./colour-filter.js";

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
// One card menu is open at a time; outside clicks and Escape close it.
let openMenu = null;
function closeMenu(focus = false) {
  if (!openMenu) return;
  const { menu, button } = openMenu;
  openMenu = null;
  menu.hidden = true;
  button.setAttribute("aria-expanded", "false");
  if (focus) button.focus();
}
if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    if (openMenu && !openMenu.root.contains(event.target)) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && openMenu) closeMenu(true);
  });
}
const dots =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>';
const copyIcon =
  '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 3.6V3.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3.5V9A1.5 1.5 0 0 0 4 10.5h.1"/></svg>';
// A copy button and its status text. `text()` is read at click time, so the
// button always copies the current saved passage, unchanged.
export function makeCopyButton(text) {
  const copied = element("span", {
    className: "card-copied",
    attrs: { role: "status" },
  });
  const copy = element("button", {
    className: "card-copy",
    attrs: { type: "button", "aria-label": "Copy text", title: "Copy text" },
  });
  copy.innerHTML = copyIcon;
  let copiedTimer;
  copy.addEventListener("click", async () => {
    clearTimeout(copiedTimer);
    try {
      await navigator.clipboard.writeText(text());
      copied.textContent = "Copied";
    } catch (error) {
      copied.textContent = "Could not copy";
    }
    copiedTimer = setTimeout(() => (copied.textContent = ""), 2000);
  });
  return { copied, copy };
}
export function makeMenu(label, items) {
  const root = element("div", { className: "menu-anchor" });
  const button = element("button", {
    className: "menu-button",
    attrs: {
      type: "button",
      "aria-label": label,
      "aria-haspopup": "menu",
      "aria-expanded": "false",
    },
  });
  button.innerHTML = dots;
  const menu = element("div", {
    className: "menu",
    attrs: { role: "menu", "aria-label": label },
  });
  menu.hidden = true;
  const entries = items.map(({ text, className, action }) => {
    const item = element("button", {
      className: `menu-item${className ? ` ${className}` : ""}`,
      text,
      attrs: { type: "button", role: "menuitem", tabindex: "-1" },
    });
    item.addEventListener("click", () => {
      closeMenu();
      action();
    });
    menu.append(item);
    return item;
  });
  const visible = () => entries.filter((item) => !item.hidden);
  button.addEventListener("click", () => {
    if (openMenu?.menu === menu) return closeMenu();
    closeMenu();
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    openMenu = { menu, button, root };
    visible()[0]?.focus();
  });
  menu.addEventListener("keydown", (event) => {
    const list = visible();
    const index = list.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      list[(index + step + list.length) % list.length]?.focus();
    } else if (event.key === "Tab") closeMenu();
  });
  root.append(button, menu);
  return { node: root, button, items: entries };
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
  const quoteText = element("span", { className: "quote-mark" });
  quote.append(quoteText);
  const notePreview = element("p", { className: "card-note" });
  const editor = element("details", { className: "editor" });
  const recoveryStatus = element("p", { className: "muted" });
  const sourceStatus = element("p", { className: "muted source-status" });
  recoveryStatus.hidden = true;
  const summary = element("summary", { className: "panel-summary" });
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
    noteStatus;
  editor.addEventListener("toggle", () => {
    if (!editor.open) {
      if (
        note &&
        drafts.has(draftKey)
      ) {
        editor.open = true;
        noteStatus.textContent =
          "Unsaved changes — save or discard before closing.";
      }
      return;
    }
    if (select) return;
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
            ok = await change(annotation, { note: value });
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
            noteStatus.textContent = "Saved";
          } else if (!ok) noteStatus.textContent = "Not saved — try again";
          saveNote.disabled = false;
        },
      },
    });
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
    const workspace = makeEditorTabs(sections);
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
              noteStatus.textContent = "Changes discarded";
              editor.open = false;
            },
          },
        }),
      );
    update(annotation);
  });
  const context = element("details", { className: "saved-context" });
  context.append(
    element("summary", {
      className: "panel-summary",
      text: "Source and context",
    }),
  );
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
  const openEditor = () => {
    if (!editor.open) {
      editor.open = true;
      editor.dispatchEvent(new Event("toggle"));
    }
    (note || select)?.focus();
  };
  const check = selection?.checkbox(initial);
  const menu = makeMenu("Highlight actions", [
    { text: "Edit note and colour", action: openEditor },
    ...(check
      ? [
          {
            text: "Select",
            className: "select-item",
            action: () => check.querySelector("input").click(),
          },
        ]
      : []),
    {
      text: "Source and context",
      action: () => {
        context.open = !context.open;
        context.dispatchEvent(new Event("toggle"));
      },
    },
    { text: "Open original page", action: () => void jump(annotation) },
    ...(organisationSaved
      ? [
          {
            text: initial.archived ? "Restore highlight" : "Archive highlight",
            className: "archive-highlight",
            action: () =>
              void change(annotation, { archived: !annotation.archived }),
          },
        ]
      : []),
    {
      text: "Remove highlight",
      className: "remove",
      action: () => void change(annotation, {}, "delete"),
    },
  ]);
  const archive = menu.items.find((item) =>
    item.classList.contains("archive-highlight"),
  );
  const selectItem = menu.items.find((item) =>
    item.classList.contains("select-item"),
  );
  check
    ?.querySelector("input")
    .addEventListener("change", (event) => {
      selectItem.textContent = event.target.checked ? "Deselect" : "Select";
    });
  const colourName = element("p", { className: "card-colour-name" });
  // One click copies the saved passage exactly, with nothing added.
  const { copied, copy } = makeCopyButton(() => annotation.anchor.exact);
  const actions = element("div", { className: "card-actions" });
  actions.append(copied, copy, menu.node);
  const top = element("div", { className: "card-top" });
  top.append(colourName, actions);
  const origin = element("span", { className: "card-source" });
  const foot = element("div", { className: "card-foot" });
  if (check) foot.append(check);
  foot.append(origin);
  article.append(
    top,
    quote,
    notePreview,
    foot,
    sourceStatus,
    recoveryStatus,
    context,
    editor,
  );
  function update(next) {
    if (annotation.color !== next.color) customColourSelected = false;
    annotation = next;
    origin.textContent = showSource
      ? `${website(next.url)} · ${next.title || next.url || "Saved page"}`
      : `Saved ${new Date(next.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
    if (archive)
      archive.textContent = next.archived
        ? "Restore highlight"
        : "Archive highlight";
    if (selectItem && check)
      selectItem.textContent = check.querySelector("input").checked
        ? "Deselect"
        : "Select";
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
    // Every card names its colour: the user's name, else the plain colour.
    colourName.textContent = colourTitle(next.color, colourLabels());
    quoteText.textContent = next.anchor.exact;
    notePreview.textContent = next.note || "";
    notePreview.hidden = !next.note;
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
  return {
    node: article,
    update,
    dispose() {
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
