import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { requireBackgroundFeature } from "./background-features.js";
import { makeRecallModelPicker } from "./recall-model-ui.js";
import { makeRecallSettings } from "./recall-settings-ui.js";
import {
  expressionProposal,
  expressionModel,
  expressionPairs,
  focusExpression,
  pairedRecallProposal,
} from "./recall-expression.js";
import { nativeRecall } from "./recall-native.js";
import {
  RECALL_ENABLED_KEY,
  RECALL_MODEL,
  RECALL_MODEL_KEY,
  RECALL_MODELS,
  recallProposal,
} from "./recall-proposals.js";

export function makeRecallControls({ row, fields, accept }) {
  const node = element("details", { className: "local-recall" });
  const summary = element("summary", { text: "Experimental local drafts" });
  const body = element("div", { className: "local-recall-body" });
  const toggle = element("button", { text: "Enable local recall" });
  toggle.disabled = true;
  const generate = element("button", { text: "Generate recall draft" });
  generate.hidden = true;
  const cancel = element("button", { text: "Cancel generation" });
  cancel.hidden = true;
  const status = element("p", {
    className: "muted recall-status",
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
  const draftAnswer = element("textarea", {
    className: "recall-draft-answer",
    attrs: {
      "aria-label": "Proposed recall answer",
      rows: "4",
      maxlength: "2000",
    },
  });
  const draftAnswerLabel = element("label", {
    className: "review-field",
    text: "Proposed answer · editable",
  });
  draftAnswerLabel.append(draftAnswer);
  draftAnswerLabel.hidden = true;
  const answerHeading = element("strong", {
    text: "Answer · original passage",
  });
  const sourcePreview = element("details", {
    className: "recall-expression-source",
  });
  sourcePreview.append(
    element("summary", { text: "Source used for this draft" }),
  );
  const sourceText = element("p", { className: "recall-source-answer" });
  sourcePreview.append(sourceText);
  sourcePreview.hidden = true;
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
    answerHeading,
    answer,
    draftAnswerLabel,
    sourcePreview,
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
      text: "Choose an exercise from your saved highlight. Expression learning can use saved English/Bengali context and draft meanings or examples. Original highlights stay unchanged. Generation runs on this Mac only when requested.",
    }),
    toggle,
    generate,
    cancel,
    status,
    proposal,
  );
  const models = makeRecallModelPicker({
    onChange: () => clear("Model changed. Generate a new draft when ready."),
  });
  const settings = makeRecallSettings(() => {
    clear("Response settings changed. Generate a new draft.");
    render();
  });
  const targets = element("select", {
    attrs: { "aria-label": "Expression to practise" },
  });
  const targetLabel = element("label", {
    className: "review-field",
    text: "Expression to practise",
  });
  targetLabel.append(targets);
  const targetHelp = element("p", { className: "muted" });
  const targetSection = element("div", { className: "recall-task-settings" });
  targetSection.append(targetLabel, targetHelp);
  targetSection.hidden = true;
  let targetQuote;
  const refreshTargets = () => {
    const quote = row().anchor.exact;
    if (quote !== targetQuote) {
      const previous = targets.value;
      targets.replaceChildren(
        ...expressionPairs(quote).map((pair) =>
          element("option", {
            text: pair.expression,
            attrs: { value: pair.id },
          }),
        ),
      );
      if ([...targets.options].some((option) => option.value === previous))
        targets.value = previous;
      targetQuote = quote;
    }
    const preferences = settings.read();
    targetSection.hidden =
      !enabled || preferences.mode !== "expression" || !targets.options.length;
    const sourceBased =
      !targetSection.hidden &&
      preferences.options?.exercise === "expression" &&
      preferences.options?.detail === "brief";
    models.node.hidden = !enabled || sourceBased;
    models.manage.hidden = sourceBased;
    targetHelp.textContent = sourceBased
      ? "Uses this expression's saved Bengali meaning as the recall cue. No model is used for this draft."
      : "Uses only this complete expression and its paired meaning for AI drafting. Questions are built by Glint; check AI meanings and examples.";
  };
  targets.addEventListener("change", () =>
    clear("Expression changed. Generate a new draft."),
  );
  body.insertBefore(models.manage, generate);
  body.insertBefore(models.node, generate);
  body.insertBefore(settings.node, generate);
  body.insertBefore(targetSection, generate);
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
    draftAnswer.value = "";
    sourceText.textContent = "";
    generate.textContent = "Generate recall draft";
    status.textContent = message;
    refreshTargets();
  };
  const render = () => {
    toggle.textContent = enabled
      ? "Disable local recall"
      : "Enable local recall";
    generate.hidden = !enabled;
    models.node.hidden = !enabled;
    settings.node.hidden = !enabled;
    toggle.disabled = !supported;
    refreshTargets();
  };
  const source = async () => {
    await requireBackgroundFeature("localRecall");
    const preferences = settings.read();
    if (preferences.mode === "expression")
      await requireBackgroundFeature("expressionRecall");
    const result = await browser.runtime.sendMessage({
      type: "recall-source",
      conversation: row().conversation,
      id: row().id,
      ...preferences,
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
        if (enabled) void models.load();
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
    if (enabled) void models.load();
    else models.stop();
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
      const focused =
        captured.taskVersion === 2 && targets.options.length
          ? focusExpression(captured, targets.value)
          : captured;
      const fromPair =
        captured.taskVersion === 2 &&
        focused.savedMeaning &&
        captured.options.exercise === "expression" &&
        captured.options.detail === "brief";
      captured.fromPair = !!fromPair;
      const chosenModel = fromPair ? null : await models.id();
      captured.modelPreference = chosenModel;
      if (token !== version || signal.aborted) return;
      if (captured.taskVersion === 2 && !fromPair) {
        const capabilities = await nativeRecall(
          browser,
          { type: "status", ...(chosenModel ? { modelId: chosenModel } : {}) },
          { signal, timeout: 5000 },
        );
        if (capabilities.expressionRecall !== 1)
          throw new Error(
            "Update Glint for Mac and repair a model to enable expression learning. Existing fill-in-the-blank recall remains available.",
          );
      }
      if (token !== version || signal.aborted) return;
      status.textContent = fromPair
        ? "Building recall from the saved expression and meaning…"
        : "Generating on this Mac… Loading the local model. You can cancel.";
      const result = fromPair
        ? null
        : await nativeRecall(
            browser,
            {
              type: "generate",
              taskVersion: captured.taskVersion,
              ...(captured.taskVersion === 2
                ? {
                    quote: focused.quote,
                    ...(focused.targetExpression ? { targetExpression: focused.targetExpression } : {}),
                    context: focused.context,
                    options: captured.options,
                  }
                : {
                    passage: captured.passage,
                    candidates: captured.candidates,
                  }),
              ...(chosenModel ? { modelId: chosenModel } : {}),
            },
            { signal },
          );
      if (token !== version || signal.aborted) return;
      const resultID = result?.modelId || "qwen3-0.6b-q8";
      const expectedModel =
        Object.hasOwn(RECALL_MODELS, resultID) &&
        (captured.taskVersion === 2
          ? expressionModel(RECALL_MODELS[resultID].reviewModel)
          : RECALL_MODELS[resultID].reviewModel);
      if (
        !fromPair &&
        (!expectedModel ||
          (chosenModel && resultID !== chosenModel) ||
          (captured.taskVersion === 2 &&
            result.reviewModel !== expectedModel) ||
          (result.reviewModel && result.reviewModel !== expectedModel))
      )
        throw new Error(
          "The helper did not use the selected model. Update Glint for Mac, refresh models and try again.",
        );
      captured.generatedModel = expectedModel;
      status.textContent =
        "Generating on this Mac… Checking that the saved passage is unchanged.";
      const fresh = await source();
      if (token !== version || signal.aborted || !node.isConnected) return;
      if (
        fresh.revision !== captured.revision ||
        fresh.reviewRevision !== captured.reviewRevision ||
        (!fromPair && (await models.id()) !== captured.modelPreference)
      )
        throw new Error(
          "The saved highlight or review material changed. Generate a new draft.",
        );
      if (fields() !== originalFields)
        throw new Error(
          "Your recall fields changed during generation. They have been preserved. Generate again when ready.",
        );
      const draft = fromPair
        ? pairedRecallProposal(focused)
        : captured.taskVersion === 2
          ? expressionProposal(focused, result.draft)
          : recallProposal(captured, result.choice);
      if (!draft)
        throw new Error(
          `${RECALL_MODELS[resultID].name} could not find a useful ${captured.taskVersion === 2 ? "expression-learning draft" : "recall phrase"}. Write a question manually or try another model.`,
        );
      snapshot = captured;
      question.value = draft.question;
      answer.textContent = draft.answer;
      draftAnswer.value = draft.answer;
      draftAnswerLabel.hidden = captured.taskVersion !== 2;
      answer.hidden = answerHeading.hidden = captured.taskVersion === 2;
      sourcePreview.hidden = captured.taskVersion !== 2;
      if (captured.taskVersion === 2)
        sourceText.textContent = `Original highlight: ${captured.quote}\n\nBefore used: ${focused.context.before}\n\nAfter used: ${focused.context.after}\n\nSelected expression: ${draft.expression}\n\n${fromPair ? "Saved meaning" : "AI draft meaning"}: ${draft.meaning}${draft.example ? `\n\nAI draft example: ${draft.example}` : ""}`;
      proposal.hidden = false;
      generate.textContent = "Regenerate draft";
      status.textContent = fromPair
        ? "Draft ready · from the saved English/Bengali pair. No model used. Your existing review fields are unchanged."
        : `Draft ready · ${RECALL_MODELS[resultID].name}. Question built by Glint; check the AI meaning and example. Your existing review fields are unchanged.`;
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
        fields() !== originalFields ||
        (!captured.fromPair && (await models.id()) !== captured.modelPreference)
      )
        throw new Error(
          "The saved material or your review fields changed. Your current edits are preserved; generate a new draft.",
        );
      if (!question.value.trim())
        throw new Error("Enter a question before accepting this draft.");
      if (captured.taskVersion === 2 && !draftAnswer.value.trim())
        throw new Error("Enter an answer before accepting this draft.");
      if (
        question.value.length > 2000 ||
        (captured.taskVersion === 2 && draftAnswer.value.length > 2000)
      )
        throw new Error(
          "Keep the proposed question and answer within 2,000 characters each.",
        );
      accept({
        question: question.value,
        answer:
          captured.taskVersion === 2
            ? draftAnswer.value
            : (captured.quote ?? captured.passage),
        generated: captured.fromPair
          ? undefined
          : {
              model: captured.generatedModel || RECALL_MODEL,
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
    if (area === "local" && changes[RECALL_MODEL_KEY])
      clear("Model choice changed. Generate a new draft.");
    if (area === "local" && changes[RECALL_ENABLED_KEY]) {
      enabled = !!changes[RECALL_ENABLED_KEY].newValue && supported;
      if (!enabled) {
        clear();
        models.stop();
      }
      render();
    }
  };
  // The storage listener and DOM observer exist only during active generation.
  return {
    node,
    clear,
    dispose() {
      models.dispose();
      clear();
      browser.storage?.onChanged?.removeListener?.(onStorage);
    },
  };
}
