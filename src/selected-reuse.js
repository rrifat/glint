import { learningMarkdown } from "./learning-data.js";
import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { readConversation } from "./storage.js";
const key = (row) => JSON.stringify([row.conversation, row.id]);
const markdown = (text) => String(text).replace(/[\\`*_{}\[\]<>#!|]/g, "\\$&");
export function formatSelection(
  rows,
  { mode = "sources", notes = true, context = false, task = "" } = {},
) {
  const sections = [];
  if (mode === "ai" && task.trim())
    sections.push(`Task from user:\n${task.trim()}`);
  for (const row of rows) {
    const title = row.title || "Saved passage";
    let source = "";
    try {
      const url = new URL(row.url);
      if (["http:", "https:"].includes(url.protocol)) source = url.href;
    } catch {}
    const chunks = [];
    if (mode === "markdown") {
      const runs = row.anchor.exact.match(/`+/g) || [];
      const fence = "`".repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
      chunks.push(
        `## ${markdown(title)}\n\n${fence}text\n${row.anchor.exact}\n${fence}`,
      );
      if (source)
        chunks.push(
          `Source: ${source.replace(/[<>]/g, (c) => encodeURIComponent(c))}`,
        );
    } else
      chunks.push(
        `Saved passage — ${title}\n${row.anchor.exact}`,
        source ? `Source: ${source}` : "Source URL unavailable",
      );
    if (row.source?.name)
      chunks.push(
        `Document: ${mode === "markdown" ? markdown(row.source.name) : row.source.name}`,
      );
    chunks.push(`Captured: ${new Date(row.createdAt).toISOString()}`);
    if (row.learningSheet) chunks.push(learningMarkdown(row, row.learningSheet, { notes, context }));
    if (notes && row.note)
      chunks.push(
        `User note:\n${mode === "markdown" ? markdown(row.note) : row.note}`,
      );
    if (context) {
      const fields = [
        "heading",
        "before",
        "after",
        "question",
        "location",
      ].filter((f) => row.context?.[f]);
      chunks.push(
        fields.length
          ? `Saved source context${row.recovery ? " (from original capture)" : ""}:\n${fields.map((f) => `${f}: ${mode === "markdown" ? markdown(row.context[f]) : row.context[f]}`).join("\n")}`
          : "Saved source context: unavailable",
      );
    }
    sections.push(chunks.join("\n\n"));
  }
  return sections.join("\n\n---\n\n");
}
export function makeReuse({ showError, deleteHighlights }) {
  const selected = new Map();
  let order = [],
    snapshots = [],
    version = 0,
    open = false;
  const node = element("section", { className: "selected-reuse" });
  const count = element("p", { attrs: { role: "status" } });
  const clear = element("button", {
      text: "Clear",
      className: "clear-selection",
      attrs: { "aria-label": "Clear selection" },
    }),
    preview = element("button", {
      text: "Copy or export",
      className: "reuse-open",
    });
  const panel = element("section", { className: "reuse-preview" });
  panel.hidden = true;
  const mode = element("select", { attrs: { "aria-label": "Output format" } });
  for (const [value, text] of [
    ["sources", "Copy with sources"],
    ["ai", "Copy for AI"],
    ["markdown", "Markdown download"],
  ])
    mode.append(element("option", { text, attrs: { value } }));
  const notes = element("input", { attrs: { type: "checkbox" } });
  notes.checked = true;
  const context = element("input", { attrs: { type: "checkbox" } });
  const noteLabel = element("label", { text: "Include notes " });
  noteLabel.append(notes);
  const contextLabel = element("label", { text: "Include context " });
  contextLabel.append(context);
  const task = element("textarea", {
    attrs: {
      "aria-label": "Optional task for AI",
      placeholder: "Optional task for AI",
      maxlength: "4000",
    },
  });
  task.hidden = true;
  const list = element("ol");
  const output = element("textarea", {
    attrs: { "aria-label": "Exact output preview", readonly: "", rows: "10" },
  });
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const action = element("button", { text: "Copy" }),
    close = element("button", { text: "Close preview" });
  const checks = new Map();
  let deleteTargets = null,
    deleteBusy = false;
  const deletion = element("button", {
    className: "delete-highlight",
    text: "Delete",
  });
  const cancelDelete = element("button", { text: "Cancel deletion" });
  cancelDelete.hidden = true;
  const deleteStatus = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  deletion.hidden = !deleteHighlights;
  function resetDeletion() {
    deleteTargets = null;
    deletion.textContent = "Delete";
    cancelDelete.hidden = true;
    deleteStatus.textContent = "";
  }
  function forget(row) {
    if (!deleteBusy) resetDeletion();
    const id = key(row);
    selected.delete(id);
    order = order.filter((k) => k !== id);
    snapshots = snapshots.filter((r) => key(r) !== id);
    ++version;
    if (open) render();
    update();
  }
  function update() {
    const visible = new Set();
    for (const [id, inputs] of checks)
      for (const input of inputs)
        if (input.isConnected && !input.closest("[hidden]")) visible.add(id);
    const outside = [...selected.keys()].filter(
      (id) => !visible.has(id),
    ).length;
    count.textContent = outside
      ? `${selected.size} selected · ${outside} outside current view`
      : `${selected.size} selected`;
    // The bar appears only while something is selected or being exported.
    node.hidden = !selected.size && !open;
    node.ownerDocument.body?.classList.toggle("selecting", selected.size > 0);
    preview.disabled = clear.disabled = deleteBusy || !selected.size;
    deletion.disabled = deleteBusy || !selected.size;
    cancelDelete.disabled = deleteBusy;
    for (const [id, inputs] of checks)
      for (const input of inputs) {
        if (!input.isConnected) {
          inputs.delete(input);
          continue;
        }
        input.checked = selected.has(id);
        input.disabled = deleteBusy;
      }
  }
  function render() {
    const rows = order
      .map((id) => snapshots.find((r) => key(r) === id))
      .filter(Boolean);
    list.replaceChildren(
      ...order.map((id, index) => {
        const row = rows.find((r) => key(r) === id);
        const item = element("li");
        item.append(
          element("p", {
            text: row
              ? `${row.title || row.url}\n${row.anchor.exact}`
              : "Deleted highlight — excluded from output",
          }),
        );
        for (const [label, delta] of [
          ["Move up", -1],
          ["Move down", 1],
        ]) {
          const move = element("button", {
            text: label,
            on: {
              click: () => {
                const other = index + delta;
                [order[index], order[other]] = [order[other], order[index]];
                render();
              },
            },
          });
          move.disabled = index + delta < 0 || index + delta >= order.length;
          item.append(move);
        }
        item.append(
          element("button", {
            text: "Exclude from this output",
            on: {
              click: () => {
                order = order.filter((k) => k !== id);
                render();
              },
            },
          }),
        );
        return item;
      }),
    );
    output.value = formatSelection(rows, {
      mode: mode.value,
      notes: notes.checked,
      context: context.checked,
      task: task.value,
    });
    action.disabled = !rows.length;
    action.textContent =
      mode.value === "markdown" ? "Prepare Markdown download" : "Copy";
    task.hidden = mode.value !== "ai";
    status.textContent = `${rows.length} passages · ${Array.from(output.value).length} characters`;
  }
  async function resolve() {
    const groups = new Map(),
      rows = new Map();
    for (const id of order) {
      const [conversation, highlightId] = JSON.parse(id);
      if (!groups.has(conversation)) groups.set(conversation, new Set());
      groups.get(conversation).add(highlightId);
    }
    for (const [conversation, ids] of groups)
      for (const row of await readConversation(conversation))
        if (ids.has(row.id)) rows.set(key(row), row);
    return order.map((id) => rows.get(id)).filter(Boolean);
  }
  preview.addEventListener("click", async () => {
    const token = ++version;
    order = [...selected.keys()];
    try {
      const rows = await resolve();
      if (token !== version) return;
      snapshots = rows;
      open = true;
      node.append(panel);
      panel.hidden = false;
      render();
      mode.focus();
    } catch (e) {
      showError(e);
    }
  });
  action.addEventListener("click", async () => {
    action.disabled = true;
    try {
      const token = version,
        fresh = await resolve();
      if (token !== version || !open) return;
      if (
        JSON.stringify(fresh) !==
        JSON.stringify(
          order
            .map((id) => snapshots.find((r) => key(r) === id))
            .filter(Boolean),
        )
      ) {
        snapshots = fresh;
        render();
        status.textContent =
          "Saved material changed. Check the updated preview, then click the output action again.";
        return;
      }
      if (mode.value === "markdown") {
        const url = URL.createObjectURL(
          new Blob([output.value], { type: "text/markdown;charset=utf-8" }),
        );
        const link = element("a", {
          attrs: { href: url, download: "glint-selected-highlights.md" },
        });
        node.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        status.textContent = "Markdown prepared — check your downloads.";
      } else {
        await navigator.clipboard.writeText(output.value);
        status.textContent = "Copied selected highlights.";
      }
    } catch (e) {
      status.textContent = e.message || "Could not copy. Try again.";
    } finally {
      action.disabled = !order.some((id) =>
        snapshots.some((row) => key(row) === id),
      );
    }
  });
  clear.addEventListener("click", () => {
    resetDeletion();
    selected.clear();
    ++version;
    open = false;
    panel.hidden = true;
    panel.remove();
    order = [];
    snapshots = [];
    update();
  });
  cancelDelete.addEventListener("click", () => {
    resetDeletion();
    deletion.focus();
  });
  deletion.addEventListener("click", async () => {
    if (!deleteTargets) {
      deleteTargets = [...selected.values()];
      deletion.textContent = `Confirm delete ${deleteTargets.length} highlights`;
      cancelDelete.hidden = false;
      deleteStatus.textContent =
        "This deletes all selected highlights, including selections outside the current search or view. This cannot be undone.";
      return;
    }
    const targets = deleteTargets;
    deleteBusy = true;
    update();
    try {
      const result = await deleteHighlights(targets);
      for (const row of result.deleted) forget(row);
      resetDeletion();
      deleteStatus.textContent = result.error
        ? `${result.deleted.length} deleted. Stopped: ${result.error} Remaining selections are kept for retry.`
        : `${result.deleted.length} highlights deleted.`;
    } catch (error) {
      deleteStatus.textContent = error.message;
    } finally {
      deleteBusy = false;
      update();
    }
  });
  close.addEventListener("click", () => {
    ++version;
    open = false;
    panel.hidden = true;
    panel.remove();
    order = [];
    snapshots = [];
    preview.focus();
  });
  mode.addEventListener("change", () => {
    context.checked = mode.value === "ai";
    render();
  });
  for (const input of [notes, context, task])
    input.addEventListener("input", render);
  panel.append(
    element("h2", { text: "Selected highlights" }),
    mode,
    noteLabel,
    contextLabel,
    task,
    list,
    output,
    status,
    action,
    close,
  );
  node.append(count, preview, clear, deletion, cancelDelete, deleteStatus);
  update();
  return {
    node,
    refresh: update,
    forget,
    select(rows) {
      if (deleteBusy) return;
      resetDeletion();
      for (const row of rows)
        selected.set(key(row), { conversation: row.conversation, id: row.id });
      update();
    },
    checkbox(row) {
      const id = key(row),
        label = element("label", { className: "select-highlight" }),
        input = element("input", {
          attrs: {
            type: "checkbox",
            "aria-label": "Select highlight for reuse",
          },
        });
      input.checked = selected.has(id);
      if (!checks.has(id)) checks.set(id, new Set());
      checks.get(id).add(input);
      input.addEventListener("change", () => {
        if (deleteBusy) return;
        resetDeletion();
        if (input.checked)
          selected.set(id, { conversation: row.conversation, id: row.id });
        else selected.delete(id);
        update();
      });
      label.append(input, element("span", { text: "Select for reuse" }));
      return label;
    },
  };
}
