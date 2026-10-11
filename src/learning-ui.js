import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { readDraft, writeDraft } from "./editor-drafts.js";
import { requireBackgroundFeature } from "./background-features.js";
import { sourceRevision } from "./review-data.js";
import {
  buildLearningSheet,
  validateLearningSheet,
  learningFields,
  cueFor,
  emptyEntry,
  mergeLearningProposals,
  learningMarkdown,
} from "./learning-data.js";
import { makeLearningExchange } from "./learning-exchange-ui.js";
import { discoveryState } from "./language-discovery.js";
const clone = (value) => JSON.parse(JSON.stringify(value));
const serial = (value) => JSON.stringify(value ?? null);
export function makeLearningEditor(initial, dirty) {
  let row = initial,
    sheet = clone(row.learningSheet ?? null),
    baseline = serial(sheet),
    expected = baseline,
    pending = [],
    proposalRevision,
    proposalBaseline,
    proposalGuard,
    proposalOrigin,
    exchange,
    disposed = false,
    draftVersion = 0;
  const selected = new Set();
  const node = element("section", { className: "learning-editor" });
  const summary = element("h3", { className: "learning-summary" });
  const summaryState = element("span", {
    className: "muted learning-summary-state",
  });
  summary.append(element("span", { text: "Learn English" }), summaryState);
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const list = element("div", { className: "learning-entries" }),
    proposals = element("div", { className: "learning-proposals" });
  const proposalSlot = element("div");
  proposalSlot.append(proposals);
  const build = element("button", {
    text: "Build study sheet",
    className: "primary",
  });
  const add = element("button", { text: "Add expression" });
  const enable = element("button", {
    text: "Enable selected cards for review",
  });
  const save = element("button", {
    text: "Save study sheet",
    className: "primary",
  });
  const discard = element("button", { text: "Discard study sheet changes" });
  const copy = element("button", { text: "Copy study sheet" });
  const download = element("button", { text: "Download study sheet" });
  // const source = element("details", { className: "learning-source" });
  // source.append(element("summary", { text: "Saved source and context" }));
  // const sourceBody = element("div");
  // source.append(sourceBody);
  // function renderSource() {
  //   sourceBody.replaceChildren(element("p", { text: row.anchor.exact }));
  //   for (const field of ["heading", "before", "after"])
  //     if (row.context?.[field])
  //       sourceBody.append(
  //         element("strong", { text: field }),
  //         element("p", { text: row.context[field] }),
  //       );
  //   sourceBody.append(
  //     element("button", {
  //       text: "Open original",
  //       on: { click: () => jump(row) },
  //     }),
  //   );
  // }
  const changed = () => serial(sheet) !== baseline;
  const updateSummary = () => {
    const count = sheet?.entries.length || 0;
    summaryState.textContent = `${count ? `${count} ${count === 1 ? "expression" : "expressions"}` : "Optional expression sheet"}${changed() ? " · Unsaved" : ""}`;
  };
  const persist = () => {
    ++draftVersion;
    updateSummary();
    dirty();
    void writeDraft(row, "learningSheet", {
      sheet: clone(sheet),
      expected,
    }).catch((e) => {
      status.textContent = e.message;
    });
  };
  const touch = () => {
    sheet.updatedAt = Date.now();
    persist();
  };
  const report = (error) => {
    status.textContent = error.message;
  };
  const clearProposals = () => {
    pending = [];
    proposalRevision = proposalBaseline = undefined;
    proposalGuard = undefined;
    proposals.replaceChildren();
    proposalSlot.append(proposals);
    if (proposalOrigin === "assistant") exchange?.clearReview();
    proposalOrigin = undefined;
  };
  function updateCue(entry) {
    entry.card.answer = entry.expression;
    entry.card.question = cueFor(entry);
    entry.card.updatedAt = Date.now();
    if (!entry.card.question) entry.card.enabled = false;
  }
  function render() {
    updateSummary();
    list.replaceChildren();
    build.textContent = sheet?.entries.length
      ? "Rebuild study sheet"
      : "Build study sheet";
    save.disabled = !sheet || !changed();
    enable.hidden = !sheet?.entries.length;
    footer.hidden = !sheet;
    extras.hidden = !sheet?.entries.length;
    enable.disabled = !sheet?.entries.length;
    copy.disabled = download.disabled = !sheet?.entries.length;
    for (const [index, entry] of (sheet?.entries || []).entries()) {
      const item = element("details", { className: "learning-entry" });
      item.open = index === 0;
      item.addEventListener("toggle", () => {
        if (item.open) for (const sibling of list.children)
          if (sibling !== item) sibling.open = false;
      });
      const entrySummary = element("summary", {
        text: `${entry.expression || "New expression"} · ${entry.card.enabled ? "Review on" : "Review off"}`,
      });
      item.append(entrySummary);
      const picked = element("input", {
        attrs: {
          type: "checkbox",
          "aria-label": `Select expression ${index + 1} for review`,
        },
      });
      picked.checked = !selected.has(`exclude:${entry.id}`);
      picked.addEventListener("change", () => {
        picked.checked
          ? selected.delete(`exclude:${entry.id}`)
          : selected.add(`exclude:${entry.id}`);
      });
      const head = element("label", { className: "learning-entry-heading" });
      head.append(
        picked,
        element("strong", { text: `Expression ${index + 1}` }),
      );
      item.append(head);
      for (const [field, label] of [
        ["expression", "English expression"],
        ["englishMeaning", "English meaning"],
        ["banglaMeaning", "Bangla meaning"],
        ["example", "Usage example"],
        ["notes", "Usage notes"],
      ]) {
        const input = element("textarea", {
          attrs: {
            "aria-label": `${label} ${index + 1}`,
            rows: field === "expression" ? "1" : "2",
            maxlength: field === "expression" ? "200" : "2000",
            placeholder:
              field === "expression"
                ? "Full English expression"
                : "Not in source — add if useful",
          },
        });
        input.value = entry[field];
        const labelNode = element("label", {
          className: "review-field",
          text: label,
        });
        const provenance = element("small", {
          className: "muted",
          text: entry[field]
            ? entry.provenance[field].kind === "model"
              ? `AI suggestion · ${entry.provenance[field].model} · check accuracy`
              : entry.provenance[field].kind === "source"
                ? "Copied from saved source"
                : "Your edit"
            : "Not filled",
        });
        input.addEventListener("input", () => {
          entry[field] = input.value;
          entry.provenance[field] = {
            kind: "manual",
            at: Date.now(),
            sourceRevision: sheet.sourceRevision,
          };
          provenance.textContent = "Your edit";
          if (field === "expression") {
            entry.card.answer = input.value;
            answer.textContent = input.value;
            entrySummary.textContent = `${input.value} · ${entry.card.enabled ? "Review on" : "Review off"}`;
          }
          entry.card.updatedAt = Date.now();
          touch();
          save.disabled = false;
        });
        labelNode.append(input, provenance);
        item.append(labelNode);
      }
      const card = element("details", { className: "learning-card-settings" });
      card.append(element("summary", { text: "Review this expression" }));
      const language = element("select", {
        attrs: { "aria-label": `Recall cue language ${index + 1}` },
      });
      for (const [value, label] of [
        ["bangla", "Bangla cue"],
        ["english", "English cue"],
      ])
        language.append(element("option", { text: label, attrs: { value } }));
      language.value = entry.card.cueLanguage;
      const cue = element("textarea", {
        attrs: {
          "aria-label": `Recall cue ${index + 1}`,
          rows: "3",
          maxlength: "2000",
          placeholder:
            "Unfinished — add a meaning, then build a cue, or write your own",
        },
      });
      cue.value = entry.card.question;
      const answer = element("p", {
        className: "learning-answer",
        text: entry.expression,
      });
      const enabled = element("input", { attrs: { type: "checkbox" } });
      enabled.checked = entry.card.enabled;
      const toggle = element("label", { className: "review-toggle" });
      toggle.append(
        enabled,
        element("span", { text: "Review this expression" }),
      );
      enabled.addEventListener("change", () => {
        if (enabled.checked && !cue.value.trim()) {
          enabled.checked = false;
          status.textContent = "Write a useful cue before enabling this card.";
          return;
        }
        if (enabled.checked && !entry.card.enabled)
          entry.card.enabledAt = Date.now();
        entry.card.enabled = enabled.checked;
        entrySummary.textContent = `${entry.expression} · ${entry.card.enabled ? "Review on" : "Review off"}`;
        entry.card.updatedAt = Date.now();
        touch();
        save.disabled = false;
      });
      cue.addEventListener("input", () => {
        entry.card.question = cue.value;
        if (!cue.value.trim()) {
          entry.card.enabled = false;
          enabled.checked = false;
        }
        entry.card.updatedAt = Date.now();
        touch();
        save.disabled = false;
      });
      language.addEventListener("change", () => {
        entry.card.cueLanguage = language.value;
        updateCue(entry);
        cue.value = entry.card.question;
        enabled.checked = entry.card.enabled;
        touch();
        save.disabled = false;
      });
      card.append(
        language,
        cue,
        element("strong", { text: "Answer · full English expression" }),
        answer,
        element("button", {
          text: "Build cue from meaning",
          on: {
            click: () => {
              updateCue(entry);
              cue.value = entry.card.question;
              enabled.checked = entry.card.enabled;
              touch();
              save.disabled = false;
            },
          },
        }),
        toggle,
      );
      const reference = element("details", { className: "learning-source" });
      reference.append(
        element("summary", { text: "Source occurrence" }),
        element("p", {
          text: `${entry.source.quote} · characters ${entry.source.start}–${entry.source.end}`,
        }),
      );
      const split = element("button", {
        text: "Split / duplicate entry",
        on: {
          click: () => {
            if (sheet.entries.length >= 32) {
              status.textContent =
                "A sheet supports up to 32 entries. Nothing was dropped.";
              return;
            }
            const next = clone(entry);
            next.id = crypto.randomUUID();
            next.card.id = crypto.randomUUID();
            next.card.enabled = false;
            next.card.enabledAt = next.card.updatedAt = Date.now();
            sheet.entries.splice(index + 1, 0, next);
            touch();
            render();
          },
        },
      });
      const remove = element("button", {
        text: "Remove expression",
        className: "danger",
        on: {
          click: () => {
            sheet.entries = sheet.entries.filter((e) => e.id !== entry.id);
            touch();
            render();
          },
        },
      });
      item.append(card, reference, split, remove);
      list.append(item);
    }
  }
  function showProposals() {
    proposals.replaceChildren();
    if (!pending.length && !proposalRevision) return;
    proposalBaseline ??= serial(sheet);
    const external = proposalOrigin === "assistant";
    if (!external) proposals.append(
      element("h4", { text: "Check changes from the saved source" }),
      element("p", {
        className: "muted",
        text: "Tick the fields you want to keep. For a new entry, tick its English expression too. Your sheet stays unchanged until you apply them.",
      }),
    );
    const proposalStatus = element("p", { attrs: { role: "alert", tabindex: "-1" } });
    const proposalError = (message) => {
      proposalStatus.textContent = message;
      proposalStatus.focus();
    };
    const apply = element("button", {
      text: external ? "Add approved suggestions to sheet" : "Apply approved changes",
      className: "primary",
    });
    const updateApply = () => {
      apply.disabled = external && !pending.some((p) => p.approval?.size);
    };
    for (const proposal of pending) {
      const old = sheet?.entries.find((e) => e.id === proposal.existingId),
        item = element("article", { className: "learning-proposal" });
      item.append(element("strong", { text: proposal.entry.expression }));
      item.append(element("p", { className: "muted learning-proposal-kind",
        text: `${old ? "Update an existing expression" : "New expression"} · ${external ? "AI suggestion — check accuracy" : "From saved source"}` }));
      if (!old) {
        const { start, end } = proposal.entry.source;
        const sourceCheck = element("details", { className: "learning-proposal-source" });
        sourceCheck.append(element("summary", { text: "See in saved passage" }),
          element("p", { text: row.anchor.exact.slice(Math.max(0, start - 60), end + 60) }));
        item.append(sourceCheck);
      }
      proposal.approval ||= new Set();
      const fieldLabel = { expression: "English expression", englishMeaning: "English meaning",
        banglaMeaning: "Bangla meaning", example: "Usage example", notes: "Usage notes" };
      for (const f of learningFields) {
        if (!proposal.entry[f] || proposal.entry[f] === old?.[f]) continue;
        const input = element("input", {
          attrs: {
            type: "checkbox",
            "aria-label": `Approve ${f} for ${proposal.entry.expression}`,
          },
        });
        input.checked = proposal.approval.has(f);
        input.addEventListener("change", () => {
          input.checked
            ? proposal.approval.add(f)
            : proposal.approval.delete(f);
          updateApply();
        });
        const label = element("label", { className: "learning-proposal-field" });
        const value = element("span");
        value.append(element("strong", { text: !old && f === "expression" ? "Add this expression" : fieldLabel[f] }));
        if (old || f !== "expression") value.append(element("span", { className: "learning-proposal-value", text: proposal.entry[f] }));
        if (old?.[f]) value.append(element("small", { className: "muted", text: `Currently: ${old[f]}` }));
        label.append(
          input,
          value,
        );
        item.append(label);
      }
      proposals.append(item);
    }
    apply.addEventListener("click", async () => {
      if (proposalGuard) {
        const captured = pending;
        try { await proposalGuard(); } catch (e) { proposalError(e.message); return; }
        if (disposed || pending !== captured) return;
      }
      if (serial(sheet) !== proposalBaseline) {
        proposalError("Your sheet changed after these proposals were shown. Your edits are preserved; rebuild or review a new reply.");
        return;
      }
      if (pending.some((p) => !p.existingId && p.approval.size && !p.approval.has("expression"))) {
        proposalError("Select the English expression for each new entry before applying its fields. Nothing was applied.");
        return;
      }
      const additions = pending.filter(
        (p) => !p.existingId && p.approval.has("expression"),
      );
      if ((sheet?.entries.length || 0) + additions.length > 32) {
        proposalError("A sheet supports 32 entries. Split this source; nothing was dropped.");
        return;
      }
      const next = clone(sheet || { version: 1, sourceRevision: proposalRevision,
        updatedAt: Date.now(), entries: [] });
      for (const p of pending) {
        if (!p.approval.size) continue;
        let entry = next.entries.find((e) => e.id === p.existingId);
        if (!entry) {
          if (!p.approval.has("expression")) continue;
          entry = emptyEntry(p.entry.expression, p.entry.source);
          next.entries.push(entry);
        }
        for (const f of p.approval) {
          entry[f] = p.entry[f];
          entry.provenance[f] = clone(p.entry.provenance[f]);
        }
        // Preserve existing edited cues and schedules. New cards use accepted meanings.
        if (!entry.card.question) {
          entry.card.cueLanguage = entry.banglaMeaning
            ? "bangla"
            : "english";
          updateCue(entry);
        }
        entry.card.answer = entry.expression;
        entry.card.updatedAt = Date.now();
      }
      if (proposalRevision) next.sourceRevision = proposalRevision;
      try { sheet = validateLearningSheet(next); } catch (e) { proposalError(e.message); return; }
      clearProposals();
      touch();
      render();
      status.textContent =
        "Approved fields added to your draft. Save study sheet to keep them.";
      if (external) {
        exchange.applied();
        if (!node.closest("[hidden]")) save.focus();
      }
    });
    updateApply();
    proposals.append(
      proposalStatus,
      apply,
      element("button", {
        text: "Discard proposals",
        on: { click: clearProposals },
      }),
    );
  }
  build.addEventListener("click", async () => {
    build.disabled = true;
    clearProposals();
    try {
      const proposed = await buildLearningSheet(row);
      if (disposed) return;
      if (!sheet?.entries.length) {
        sheet = proposed;
        touch();
        render();
        status.textContent = sheet.entries.length
          ? `${sheet.entries.length} expressions and cards built from saved pairs. No model used. Save study sheet to keep them.`
          : "No clearly marked expression = meaning pairs found. Add entries manually; no facts were invented.";
      } else {
        proposalRevision = proposed.sourceRevision;
        pending = mergeLearningProposals(sheet, proposed);
        showProposals();
        status.textContent =
          "Rebuild proposals ready. Existing entries are preserved until you approve changes.";
      }
    } catch (e) {
      report(e);
    } finally {
      build.disabled = false;
    }
  });
  add.addEventListener("click", async () => {
    try {
      sheet ||= {
        version: 1,
        sourceRevision: await sourceRevision(row),
        updatedAt: Date.now(),
        entries: [],
      };
      if (sheet.entries.length >= 32)
        throw new Error(
          "A sheet supports up to 32 entries. Nothing was dropped.",
        );
      sheet.entries.push(
        emptyEntry("", {
          revision: sheet.sourceRevision,
          start: 0,
          end: row.anchor.exact.length,
          quote: row.anchor.exact,
        }),
      );
      touch();
      render();
    } catch (e) {
      report(e);
    }
  });
  enable.addEventListener("click", () => {
    let count = 0,
      unfinished = 0;
    for (const entry of sheet.entries)
      if (!selected.has(`exclude:${entry.id}`)) {
        if (!entry.card.question.trim()) {
          unfinished++;
          continue;
        }
        if (!entry.card.enabled) entry.card.enabledAt = Date.now();
        entry.card.enabled = true;
        entry.card.updatedAt = Date.now();
        count++;
      }
    touch();
    render();
    status.textContent = `${count} cards enabled in your draft${unfinished ? ` · ${unfinished} unfinished cues skipped` : ""}. Save study sheet to apply.`;
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    const submitted = clone(sheet),
      before = serial(submitted);
    try {
      if (submitted.entries.some((e) => !e.expression.trim()))
        throw new Error(
          "Enter a full English expression for each entry before saving.",
        );
      await requireBackgroundFeature("learningSheet");
      const result = await browser.runtime.sendMessage({
        type: "learning-sheet",
        conversation: row.conversation,
        highlightId: row.id,
        sourceRevision: submitted.sourceRevision,
        sheetRevision: expected,
        sheet: validateLearningSheet(submitted),
      });
      if (!result?.ok)
        throw new Error(
          result?.error ||
            "Could not save study sheet. Your draft is preserved.",
        );
      baseline = expected = before;
      row = { ...row, learningSheet: submitted };
      if (serial(sheet) === before)
        await writeDraft(row, "learningSheet", undefined);
      else persist();
      dirty(false);
      updateSummary();
      status.textContent =
        "Study sheet saved. Enabled cards have independent review schedules.";
    } catch (e) {
      report(e);
    } finally {
      save.disabled = !changed();
    }
  });
  function reset() {
    clearProposals();
    ++draftVersion;
    sheet = clone(row.learningSheet ?? null);
    baseline = expected = serial(sheet);
    void writeDraft(row, "learningSheet", undefined).catch(report);
    render();
    dirty(false);
  }
  discard.addEventListener("click", reset);
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(learningMarkdown(row, sheet));
      status.textContent = "Combined study sheet copied.";
    } catch (e) {
      report(e);
    }
  });
  download.addEventListener("click", () => {
    const url = URL.createObjectURL(
      new Blob([learningMarkdown(row, sheet)], {
        type: "text/markdown;charset=utf-8",
      }),
    );
    const a = element("a", {
      attrs: { href: url, download: "glint-study-sheet.md" },
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  exchange = makeLearningExchange({
    row: () => row, sheet: () => sheet,
    expectedSheet: () => expected,
    stage: (suggestions, revision, guard) => {
      clearProposals();
      pending = suggestions.filter((proposal) => {
        const existing = sheet?.entries.find((entry) => entry.id === proposal.existingId);
        return !existing || learningFields.some((field) => proposal.entry[field] && proposal.entry[field] !== existing[field]);
      });
      proposalRevision = pending.length ? revision : undefined;
      proposalGuard = guard;
      proposalOrigin = "assistant";
      showProposals();
      return { node: proposals, count: pending.length };
    },
    clearStage: () => { if (proposalOrigin === "assistant") clearProposals(); },
  });
  const toolbar = element("div", { className: "learning-toolbar" });
  toolbar.append(build, add);
  const footer = element("div", { className: "learning-footer" });
  footer.append(save, discard);
  const extras = element("details", { className: "learning-exports" });
  extras.append(element("summary", { text: "Copy or download sheet" }), copy, download);
  node.append(
    summary,
    element("p", {
      className: "muted",
      text: "Keep useful words and phrases together. Build from saved expression = meaning pairs, or add your own. Meanings and examples remain editable; review is optional.",
    }),
    toolbar,
    exchange.node,
    status,
    proposalSlot,
    list,
    enable,
    footer,
    // source,
    extras,
  );
  // renderSource();
  render();
  const initialVersion = draftVersion;
  void readDraft(row)
    .then((saved) => {
      if (
        !saved.learningSheet ||
        disposed ||
        initialVersion !== draftVersion ||
        changed()
      )
        return;
      sheet = saved.learningSheet.sheet;
      expected = saved.learningSheet.expected;
      dirty();
      render();
      status.textContent =
        expected !== baseline
          ? "Recovered draft belongs to an older sheet. Your draft is preserved; discard and rebuild before saving."
          : "Unsaved study sheet restored on this device.";
    })
    .catch(report);
  return {
    node,
    changed,
    reset,
    dispose() {
      disposed = true;
      exchange.dispose();
    },
    update(next) {
      const clean = !changed(),
        sheetChanged = discoveryState(row.learningSheet) !== discoveryState(next.learningSheet);
      // Preserve the wire revision check while ignoring transport-only key order.
      // Never rebase a restored draft against genuinely different saved data.
      if (!sheetChanged && discoveryState(JSON.parse(expected)) === discoveryState(next.learningSheet))
        expected = serial(next.learningSheet);
      row = next;
      // renderSource();
      if (clean && sheetChanged && !node.contains(document.activeElement)) {
        sheet = clone(next.learningSheet ?? null);
        baseline = expected = serial(sheet);
        render();
      } else if (sheetChanged)
        status.textContent =
          "The saved sheet changed elsewhere. Your displayed draft is preserved; discard it to load the current sheet before saving.";
    },
  };
}
