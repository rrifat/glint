import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { readConversation } from "./storage.js";
import { sourceRevision } from "./review-data.js";
import { nativeRecall } from "./recall-native.js";
import { requireBackgroundFeature } from "./background-features.js";
import {
  RECALL_ENABLED_KEY,
  RECALL_MODEL_KEY,
  RECALL_MODELS,
} from "./recall-proposals.js";
import {
  prepareDiscovery,
  discoveryCandidates,
  discoveryModel,
  discoveryState as serial,
} from "./language-discovery.js";
export function makeLanguageDiscovery({
  row,
  sheet,
  add,
  modelId,
  openSettings,
}) {
  const node = element("section", { className: "language-discovery" });
  const find = element("button", { text: "Find useful language" });
  const cancel = element("button", { text: "Cancel discovery" });
  cancel.hidden = true;
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const results = element("div", { className: "discovery-results" });
  const selectAll = element("button", { text: "Select all new suggestions" });
  const accept = element("button", {
    text: "Add selected to sheet",
    className: "primary",
  });
  selectAll.hidden = accept.hidden = true;
  node.append(
    element("h4", { text: "Discover from a passage" }),
    element("p", {
      className: "muted",
      text: "Experimental: find reusable English chunks in your saved highlight, using nearby English/Bangla context. Inspect the source sentence, then choose what to keep. Meanings and examples stay unfilled.",
    }),
    find,
    element("button", { text: "Model settings", on: { click: openSettings } }),
    cancel,
    status,
    results,
    selectAll,
    accept,
  );
  let controller,
    observer,
    version = 0,
    snapshot,
    disposed = false,
    applying = false;
  const cancelWork = (message) => {
    if (controller && message) status.textContent = message;
    ++version;
    controller?.abort();
    controller = null;
    observer?.disconnect();
    observer = null;
    browser.storage?.onChanged?.removeListener?.(onStorage);
    find.disabled = applying;
    cancel.hidden = true;
  };
  const onStorage = (changes, area) => {
    if (
      area === "local" &&
      (changes[RECALL_MODEL_KEY] ||
        changes[RECALL_ENABLED_KEY] ||
        changes[`annotations:${row().conversation}`])
    )
      cancelWork(
        "Saved material or model settings changed. Your sheet is preserved; find useful language again.",
      );
  };
  async function checkFresh(captured) {
    const fresh = (await readConversation(captured.conversation)).find(
      (r) => r.id === captured.id,
    );
    if (
      !fresh ||
      fresh.archived ||
      (await sourceRevision(fresh)) !== captured.revision ||
      serial(fresh.learningSheet) !== captured.savedSheet
    )
      throw new Error(
        "The saved source or sheet changed. Your entries are preserved; find useful language again.",
      );
    if (
      serial(sheet()) !== captured.draftSheet ||
      (await sourceRevision(row())) !== captured.revision ||
      serial(sheet()) !== captured.draftSheet
    )
      throw new Error(
        "Your sheet or source changed after discovery. Your edits are preserved; find useful language again.",
      );
  }
  function render(candidates) {
    results.replaceChildren();
    for (const candidate of candidates) {
      const existing = sheet()?.entries.some(
        (e) =>
          e.source.start === candidate.start &&
          e.source.end === candidate.end &&
          e.source.quote === candidate.expression,
      );
      const input = element("input", {
        attrs: {
          type: "checkbox",
          "aria-label": `Keep ${candidate.expression} at ${candidate.start}`,
          "data-candidate": candidate.id,
        },
      });
      input.disabled = !!existing;
      const label = element("label");
      label.append(input, element("strong", { text: candidate.expression }));
      const item = element("article", { className: "discovery-candidate" });
      item.append(
        label,
        element("small", {
          className: "muted",
          text: existing
            ? "Already in sheet · existing edits preserved"
            : "AI-selected chunk · check whether it is useful to you",
        }),
        element("p", {
          className: "discovery-sentence",
          text: candidate.sentence,
        }),
        element("small", {
          className: "muted",
          text: `Saved highlight · characters ${candidate.start}–${candidate.end}`,
        }),
      );
      results.append(item);
    }
    selectAll.hidden = accept.hidden = !candidates.length;
    accept.disabled = true;
    selectAll.disabled = !results.querySelector("input:not(:disabled)");
  }
  const updateSelection = () => {
    accept.disabled =
      applying || !results.querySelector("input:checked:not(:disabled)");
  };
  results.addEventListener("change", updateSelection);
  selectAll.addEventListener("click", () => {
    for (const input of results.querySelectorAll("input:not(:disabled)"))
      input.checked = true;
    updateSelection();
  });
  find.addEventListener("click", async () => {
    cancelWork();
    const token = version,
      work = new AbortController();
    controller = work;
    find.disabled = true;
    cancel.hidden = false;
    snapshot = null;
    render([]);
    status.textContent = "Checking saved source and local model…";
    try {
      const source = prepareDiscovery(row());
      const captured = {
        conversation: row().conversation,
        id: row().id,
        revision: await sourceRevision(row()),
        savedSheet: serial(row().learningSheet),
        draftSheet: serial(sheet()),
      };
      await checkFresh(captured);
      if (
        !(await browser.storage.local.get(RECALL_ENABLED_KEY))[
          RECALL_ENABLED_KEY
        ]
      )
        throw new Error(
          "Open Model settings and enable local AI first. Discovery runs only when requested.",
        );
      await requireBackgroundFeature("languageDiscovery");
      const preferred = await modelId();
      const availability = await nativeRecall(
        browser,
        { type: "status", ...(preferred ? { modelId: preferred } : {}) },
        { signal: work.signal, timeout: 5000 },
      );
      if (availability.languageDiscovery !== 1)
        throw new Error(
          "Update Glint for Mac, then repair a model in Manage models to enable discovery. Weights need no new download.",
        );
      if (token !== version || disposed) return;
      observer = new MutationObserver(() => {
        if (!node.isConnected)
          cancelWork("The highlight editor closed. Your sheet is preserved.");
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
      browser.storage?.onChanged?.addListener?.(onStorage);
      status.textContent = "Finding useful language on this Mac…";
      const result = await nativeRecall(
        browser,
        {
          type: "generate",
          ...source,
          ...(preferred ? { modelId: preferred } : {}),
        },
        { signal: work.signal },
      );
      if (token !== version || disposed) return;
      const model = RECALL_MODELS[result.modelId];
      if (
        !model ||
        (preferred && result.modelId !== preferred) ||
        result.reviewModel !== discoveryModel(model.reviewModel)
      )
        throw new Error(
          "The helper did not confirm the discovery model. No suggestions were added.",
        );
      const candidates = discoveryCandidates(source, result.discoveries);
      await checkFresh(captured);
      if (token !== version || disposed) return;
      snapshot = { ...captured, candidates, model: result.reviewModel };
      render(candidates);
      status.textContent = candidates.length
        ? `${candidates.length} source occurrences suggested by ${model.name}. Choose useful chunks; nothing has been saved.`
        : "No useful chunks were suggested. Your sheet is unchanged; try another passage or add an expression yourself.";
    } catch (error) {
      if (token === version && !disposed) status.textContent = error.message;
    } finally {
      if (token === version) cancelWork();
    }
  });
  cancel.addEventListener("click", () => {
    cancelWork();
    status.textContent = "Discovery cancelled. Your sheet is unchanged.";
  });
  accept.addEventListener("click", async () => {
    if (!snapshot || applying) return;
    const captured = snapshot,
      token = version;
    const selected = new Set(
      [...results.querySelectorAll("input:checked:not(:disabled)")].map(
        (input) => input.dataset.candidate,
      ),
    );
    if (!selected.size) return;
    applying = true;
    find.disabled = accept.disabled = selectAll.disabled = true;
    try {
      await checkFresh(captured);
      if (disposed || token !== version) return;
      const count = await add(
        captured.candidates.filter((c) => selected.has(c.id)),
        captured.model,
        captured.revision,
      );
      if (disposed) return;
      snapshot = null;
      render([]);
      status.textContent = `${count} chunks added to your draft. Existing entries kept. Add meanings or examples if useful, then Save study sheet. Review remains off for new entries.`;
    } catch (error) {
      if (!disposed) status.textContent = error.message;
    } finally {
      applying = false;
      find.disabled = false;
      updateSelection();
    }
  });
  return {
    node,
    cancel: () =>
      cancelWork(
        "Your source, sheet or editor settings changed. Your entries are preserved; find useful language again.",
      ),
    clear() {
      cancelWork();
      snapshot = null;
      render([]);
      status.textContent = "";
    },
    dispose() {
      disposed = true;
      cancelWork();
    },
  };
}
