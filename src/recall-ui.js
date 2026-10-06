import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { requireBackgroundFeature } from "./background-features.js";
import { nativeRecall } from "./recall-native.js";
import {
  RECALL_ENABLED_KEY,
  RECALL_MODEL,
  recallProposal,
} from "./recall-proposals.js";

export function makeRecallControls({ row, fields, accept }) {
  const node = element("details", { className: "local-recall" });
  const summary = element("summary", { text: "Local recall · English" });
  const body = element("div", { className: "local-recall-body" });
  const toggle = element("button", { text: "Enable local recall" });
  toggle.disabled = true;
  const generate = element("button", { text: "Generate recall draft" });
  generate.hidden = true;
  const cancel = element("button", { text: "Cancel generation" });
  cancel.hidden = true;
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const proposal = element("div", { className: "recall-proposal" });
  proposal.hidden = true;
  const question = element("textarea", {
    attrs: {
      "aria-label": "Proposed recall question",
      rows: "4",
      maxlength: "2000",
    },
  });
  const answer = element("p", { className: "recall-source-answer" });
  const acceptButton = element("button", {
    text: "Accept draft",
    className: "primary",
  });
  const discard = element("button", { text: "Discard draft" });
  const questionLabel = element("label", {
    className: "review-field",
    text: "Proposed question · editable",
  });
  questionLabel.append(question);
  proposal.append(
    questionLabel,
    element("strong", { text: "Answer · original passage" }),
    answer,
    element("p", {
      className: "muted",
      text: "Check that this exercise is useful before accepting it. Accept fills your review fields; Save changes keeps it.",
    }),
    acceptButton,
    discard,
  );
  body.append(
    element("p", {
      className: "muted",
      text: "Create a fill-in-the-blank exercise from your saved passage. Short highlights use saved English before/after context when available. Total input is limited to 1,200 characters. The model runs on this Mac while you request a draft.",
    }),
    toggle,
    generate,
    cancel,
    status,
    proposal,
  );
  node.append(summary, body);
  let enabled = false,
    supported = false,
    version = 0,
    controller,
    observer,
    snapshot,
    originalFields;
  const stop = () => {
    ++version;
    controller?.abort();
    controller = null;
    observer?.disconnect();
    observer = null;
    browser.storage?.onChanged?.removeListener?.(onStorage);
    cancel.hidden = true;
    generate.disabled = false;
  };
  const clear = (message = "") => {
    stop();
    snapshot = null;
    proposal.hidden = true;
    question.value = "";
    answer.textContent = "";
    generate.textContent = "Generate recall draft";
    status.textContent = message;
  };
  const render = () => {
    toggle.textContent = enabled
      ? "Disable local recall"
      : "Enable local recall";
    generate.hidden = !enabled;
    toggle.disabled = !supported;
  };
  const source = async () => {
    await requireBackgroundFeature("localRecall");
    const result = await browser.runtime.sendMessage({
      type: "recall-source",
      conversation: row().conversation,
      id: row().id,
    });
    if (!result?.ok)
      throw new Error(result?.error || "Could not read the saved passage.");
    return result.source;
  };
  void (async () => {
    const platform = await browser.runtime.getPlatformInfo?.();
    supported = platform?.os === "mac";
    enabled = !!(await browser.storage?.local?.get(RECALL_ENABLED_KEY))?.[
      RECALL_ENABLED_KEY
    ];
    if (!supported) {
      enabled = false;
      status.textContent =
        "Local recall requires Glint for Mac on macOS 13.3 or later. Manual review remains available.";
    } else if (!enabled)
      status.textContent =
        "Optional setup downloads about 651 MB. Open the updated Glint for Mac and choose Set up English recall first.";
    render();
  })().catch((error) => {
    status.textContent = error.message;
    render();
  });
  // Other open cards may have changed the per-browser setting. Refresh on
  // disclosure, without retaining a storage listener for every idle editor.
  node.addEventListener("toggle", () => {
    if (!node.open || !supported) return;
    void browser.storage.local
      .get(RECALL_ENABLED_KEY)
      .then((stored) => {
        enabled = !!stored[RECALL_ENABLED_KEY];
        if (!enabled)
          clear(
            "Optional setup downloads about 651 MB. Open the updated Glint for Mac and choose Set up English recall first.",
          );
        render();
      })
      .catch((error) => {
        status.textContent = error.message;
      });
  });
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      if (!enabled) {
        // Firefox's optional permission must be requested directly from this click.
        const required = browser.runtime
          .getManifest()
          .permissions?.includes("nativeMessaging");
        if (
          !required &&
          !(await browser.permissions.request({
            permissions: ["nativeMessaging"],
          }))
        )
          throw new Error(
            "Native messaging permission was not granted. Manual review remains available.",
          );
        await requireBackgroundFeature("localRecall");
        await nativeRecall(browser, { type: "status" }, { timeout: 5000 });
      }
      enabled = !enabled;
      clear();
      await browser.storage.local.set({ [RECALL_ENABLED_KEY]: enabled });
      status.textContent = enabled
        ? "Ready. Generation is optional and starts only when you request a draft."
        : "Local recall disabled. Saved review material is unchanged.";
    } catch (error) {
      status.textContent = error.message;
    }
    render();
  });
  generate.addEventListener("click", async () => {
    clear();
    const token = version;
    controller = new AbortController();
    const signal = controller.signal;
    generate.disabled = true;
    cancel.hidden = false;
    originalFields = fields();
    status.textContent =
      "Generating on this Mac… First launch may take longer. You can cancel.";
    // Watch only while work is active; removing a card releases its native port.
    observer = new MutationObserver(() => {
      if (!node.isConnected) clear();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    browser.storage?.onChanged?.addListener?.(onStorage);
    try {
      const stored = await browser.storage.local.get(RECALL_ENABLED_KEY);
      if (!stored[RECALL_ENABLED_KEY] || !enabled)
        throw new Error("Enable local recall first.");
      const captured = await source();
      if (token !== version || signal.aborted) return;
      status.textContent =
        "Generating on this Mac… Loading the local model. You can cancel.";
      const result = await nativeRecall(
        browser,
        {
          type: "generate",
          taskVersion: captured.taskVersion,
          passage: captured.passage,
          candidates: captured.candidates,
        },
        { signal },
      );
      if (token !== version || signal.aborted) return;
      status.textContent =
        "Generating on this Mac… Checking that the saved passage is unchanged.";
      const fresh = await source();
      if (token !== version || signal.aborted || !node.isConnected) return;
      if (
        fresh.revision !== captured.revision ||
        fresh.reviewRevision !== captured.reviewRevision
      )
        throw new Error(
          "The saved highlight or review material changed. Generate a new draft.",
        );
      if (fields() !== originalFields)
        throw new Error(
          "Your recall fields changed during generation. They have been preserved. Generate again when ready.",
        );
      const draft = recallProposal(captured, result.choice);
      if (!draft)
        throw new Error(
          "The model could not find a useful recall phrase. Write a question manually or try again.",
        );
      snapshot = captured;
      question.value = draft.question;
      answer.textContent = draft.answer;
      proposal.hidden = false;
      generate.textContent = "Regenerate draft";
      status.textContent =
        "Draft ready. Your existing review fields are unchanged.";
    } catch (error) {
      if (token === version) status.textContent = error.message;
    } finally {
      if (token === version) {
        controller = null;
        observer?.disconnect();
        observer = null;
        browser.storage?.onChanged?.removeListener?.(onStorage);
        cancel.hidden = true;
        generate.disabled = false;
      }
    }
  });
  cancel.addEventListener("click", () => {
    clear();
    status.textContent =
      "Generation cancelled. Your review fields are unchanged.";
  });
  discard.addEventListener("click", () => {
    clear();
    status.textContent = "Draft discarded. Your review fields are unchanged.";
  });
  acceptButton.addEventListener("click", async () => {
    const token = version,
      captured = snapshot;
    acceptButton.disabled = true;
    try {
      if (!captured) return;
      if (
        !(await browser.storage.local.get(RECALL_ENABLED_KEY))[
          RECALL_ENABLED_KEY
        ]
      )
        throw new Error(
          "Local recall is disabled. Your current review fields are unchanged.",
        );
      const fresh = await source();
      if (token !== version || !node.isConnected) return;
      if (
        fresh.revision !== captured.revision ||
        fresh.reviewRevision !== captured.reviewRevision ||
        fields() !== originalFields
      )
        throw new Error(
          "The saved material or your review fields changed. Your current edits are preserved; generate a new draft.",
        );
      if (!question.value.trim())
        throw new Error("Enter a question before accepting this draft.");
      accept({
        question: question.value,
        answer: captured.quote ?? captured.passage,
        generated: {
          model: RECALL_MODEL,
          sourceRevision: captured.revision,
          generatedAt: Date.now(),
        },
      });
      clear();
      status.textContent =
        "Accepted into your review draft. Choose Save changes to keep it.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      acceptButton.disabled = false;
    }
  });
  const onStorage = (changes, area) => {
    if (area === "local" && changes[RECALL_ENABLED_KEY]) {
      enabled = !!changes[RECALL_ENABLED_KEY].newValue && supported;
      if (!enabled) clear();
      render();
    }
  };
  // The storage listener and DOM observer exist only during active generation.
  return {
    node,
    clear,
    dispose() {
      clear();
      browser.storage?.onChanged?.removeListener?.(onStorage);
    },
  };
}
