import { element } from "./sidebar-ui.js";
import { readDraft, writeDraft } from "./editor-drafts.js";
import { readConversation } from "./storage.js";
import { discoveryState } from "./language-discovery.js";
import {
  prepareLearningExchange,
  readLearningResponse,
  checkExchangeState,
  EXTERNAL_RESPONSE_LIMIT,
} from "./learning-exchange.js";

export function makeLearningExchange({ row, sheet, expectedSheet, stage, clearStage }) {
  const node = element("details", { className: "learning-exchange" });
  const status = element("p", {
    className: "muted exchange-status",
    attrs: { role: "status" },
  });
  const progress = element("ol", {
    className: "exchange-progress",
    attrs: { "aria-label": "AI assistant steps" },
  });
  for (const text of ["Copy", "Paste", "Review"])
    progress.append(element("li", { text }));
  const panels = ["Copy a request", "Paste the reply", "Review suggestions"].map((title, index) => {
    const panel = element("section", {
      className: "exchange-step",
      attrs: { "data-step": String(index + 1) },
    });
    const heading = element("h4", {
      text: `${index + 1}. ${title}`,
      attrs: { tabindex: "-1" },
    });
    panel.append(heading);
    return panel;
  });
  const instructions = element("textarea", {
    attrs: {
      "aria-label": "AI assistant learning preferences",
      rows: "2",
      maxlength: "400",
      placeholder: "For example: British / Australian everyday conversation",
    },
  });
  const label = element("input", {
    attrs: {
      "aria-label": "AI assistant or model used",
      maxlength: "120",
      placeholder: "Optional — for your records",
    },
  });
  const preferences = element("details", { className: "exchange-options" });
  const styleLabel = element("label", { className: "review-field", text: "Style preferences (optional)" });
  styleLabel.append(instructions);
  const modelLabel = element("label", { className: "review-field", text: "Assistant name (optional)" });
  modelLabel.append(label);
  preferences.append(element("summary", { text: "Request preferences" }), styleLabel, modelLabel);
  const copy = element("button", { text: "Copy request", className: "primary" });
  const requestArea = element("details", { className: "exchange-request" });
  const request = element("textarea", {
    attrs: { "aria-label": "Learning request to copy", readonly: "", rows: "6" },
  });
  requestArea.hidden = true;
  requestArea.append(element("summary", { text: "View copied request" }), request);
  const manualNext = element("button", { text: "I've copied the request" });
  manualNext.hidden = true;
  const response = element("textarea", {
    attrs: {
      "aria-label": "Assistant reply",
      rows: "6",
      maxlength: String(EXTERNAL_RESPONSE_LIMIT),
      placeholder: "Paste the reply your assistant generated after you sent it Glint's request.",
    },
  });
  const preview = element("button", { text: "Review suggestions", className: "primary" });
  const back = element("button", { text: "Back to request" });
  const reviewContent = element("div", { className: "exchange-suggestions" });
  const editReply = element("button", { text: "Back to reply" });
  const forget = element("button", { text: "Discard assistant draft", className: "quiet" });
  let receipt, disposed = false, sequence = 0, restored = false, edited = false,
    currentStep = 1, busy = false;
  const updateButtons = () => {
    copy.disabled = busy;
    preview.disabled = busy || !receipt || !response.value.trim();
    instructions.disabled = label.disabled = busy;
    forget.hidden = !receipt && !response.value && !label.value && !instructions.value;
  };
  const showStep = (step, focus = false) => {
    currentStep = step;
    panels.forEach((panel, index) => {
      panel.hidden = index + 1 !== step;
      if (index + 1 === step) progress.children[index].setAttribute("aria-current", "step");
      else progress.children[index].removeAttribute("aria-current");
    });
    updateButtons();
    if (focus && node.open && !node.closest("[hidden]"))
      panels[step - 1].querySelector("h4").focus();
  };
  const error = (e) => { if (!disposed) status.textContent = e.message; };
  const persist = async () => {
    if (new TextEncoder().encode(response.value).length > EXTERNAL_RESPONSE_LIMIT)
      throw new Error("The reply exceeds 128 KiB. Ask your assistant for a shorter reply before reviewing it.");
    await writeDraft(row(), "learningExchange", receipt || response.value || label.value || instructions.value
      ? { receipt, response: response.value, label: label.value, instructions: instructions.value }
      : undefined);
  };
  const stateGuard = async (capturedReceipt) => {
    const capturedRow = row(), capturedSheet = discoveryState(sheet());
    await checkExchangeState(capturedReceipt, capturedRow, sheet());
    const fresh = (await readConversation(capturedRow.conversation)).find((item) => item.id === capturedRow.id);
    if (!fresh) throw new Error("This highlight was deleted. Nothing was applied.");
    if (discoveryState(JSON.parse(expectedSheet())) !== discoveryState(fresh.learningSheet))
      throw new Error("The saved sheet changed elsewhere. Reconcile or discard the older draft before copying a new request; your work is preserved.");
    await checkExchangeState(capturedReceipt, fresh, sheet());
    if (disposed || capturedSheet !== discoveryState(sheet()) || receipt?.requestId !== capturedReceipt.requestId)
      throw new Error("Your request or sheet changed. Review the current reply again.");
  };
  const restore = async () => {
    if (restored) return;
    restored = true;
    const token = sequence;
    try {
      const saved = (await readDraft(row())).learningExchange;
      if (!saved || disposed || edited || token !== sequence) return;
      if (typeof saved.response !== "string" || typeof saved.label !== "string" || typeof saved.instructions !== "string" ||
          saved.label.length > 120 || saved.instructions.length > 400 ||
          new TextEncoder().encode(saved.response).length > EXTERNAL_RESPONSE_LIMIT)
        throw new Error("The saved assistant draft is invalid. Discard it and copy a new request.");
      response.value = saved.response;
      label.value = saved.label;
      instructions.value = saved.instructions;
      updateButtons();
      if (saved.receipt) {
        const prepared = await prepareLearningExchange(row(), sheet(), "", saved.receipt);
        if (disposed || edited || token !== sequence) return;
        receipt = prepared.receipt;
        request.value = prepared.prompt;
        requestArea.hidden = false;
        showStep(2);
        status.textContent = response.value
          ? "Your reply is restored. Choose Review suggestions to turn it into readable study entries."
          : "Your request is restored. Paste it into your assistant, then bring its reply back here. Use Back to request to copy it again.";
      }
    } catch (e) {
      if (!disposed && !edited && token === sequence) {
        if (response.value) showStep(2);
        error(e);
      }
    }
  };
  node.addEventListener("toggle", () => { if (node.open) void restore(); });
  for (const input of [instructions, label, response])
    input.addEventListener("input", () => {
      edited = true;
      updateButtons();
      void persist().catch(error);
    });
  copy.addEventListener("click", async () => {
    busy = true;
    updateButtons();
    const token = ++sequence, currentRow = row(), currentSheet = discoveryState(sheet());
    edited = true;
    try {
      let reuse = receipt && receipt.instructions === instructions.value;
      if (reuse) {
        try { await stateGuard(receipt); } catch { reuse = false; }
        if (disposed || token !== sequence) return;
      }
      if (!reuse) {
        const next = await prepareLearningExchange(currentRow, sheet(), instructions.value);
        if (disposed || token !== sequence) return;
        if (currentSheet !== discoveryState(sheet())) throw new Error("Your sheet changed. Copy a new request.");
        const previous = receipt, oldResponse = response.value;
        receipt = next.receipt;
        try {
          await stateGuard(receipt);
          if (disposed || token !== sequence) return;
          response.value = "";
          await persist();
        } catch (e) {
          if (!disposed && token === sequence) {
            receipt = previous;
            response.value = oldResponse;
          }
          throw e;
        }
        if (disposed || token !== sequence) return;
        clearStage();
        request.value = next.prompt;
        requestArea.hidden = false;
      }
      if (disposed || token !== sequence) return;
      try {
        await navigator.clipboard.writeText(request.value);
      } catch {
        if (disposed || token !== sequence) return;
        requestArea.open = true;
        manualNext.hidden = false;
        status.textContent = "Copy wasn't available. Copy the selected request below, then choose I've copied the request.";
        request.focus();
        request.select();
        return;
      }
      if (disposed || token !== sequence) return;
      manualNext.hidden = true;
      showStep(2, true);
      status.textContent = "Request copied. Paste it into a new chat with your AI assistant. Copy its whole reply, then return here.";
    } catch (e) { if (token === sequence) error(e); }
    finally {
      if (!disposed && token === sequence) { busy = false; updateButtons(); }
    }
  });
  manualNext.addEventListener("click", async () => {
    const token = sequence;
    try {
      await stateGuard(receipt);
      if (disposed || token !== sequence) return;
      showStep(2, true);
      status.textContent = "Paste the request into a new chat with your assistant. Copy its whole reply and paste it below.";
    } catch (e) { if (token === sequence) error(e); }
  });
  back.addEventListener("click", () => {
    ++sequence;
    busy = false;
    showStep(1, true);
  });
  editReply.addEventListener("click", () => {
    ++sequence;
    busy = false;
    clearStage();
    showStep(2, true);
    status.textContent = "Paste the complete reply, then review it again. Your study entries are unchanged.";
  });
  preview.addEventListener("click", async () => {
    busy = true;
    updateButtons();
    const capturedReceipt = receipt, token = sequence,
      capturedResponse = response.value, capturedLabel = label.value;
    const responseGuard = async () => {
      await stateGuard(capturedReceipt);
      if (token !== sequence || response.value !== capturedResponse || label.value !== capturedLabel)
        throw new Error("Your assistant reply changed. Go back to the reply and review it again; nothing was applied.");
    };
    try {
      await responseGuard();
      if (disposed || token !== sequence) return;
      const pending = readLearningResponse(capturedResponse, capturedReceipt, row(), sheet(), capturedLabel);
      await persist();
      if (disposed || token !== sequence || response.value !== capturedResponse || label.value !== capturedLabel) return;
      const proposals = stage(pending, capturedReceipt.sourceRevision, responseGuard);
      if (proposals.count) {
        reviewContent.append(proposals.node);
        showStep(3, true);
        status.textContent = `${proposals.count} ${proposals.count === 1 ? "expression" : "expressions"} ready to check. Nothing has been added to your sheet yet.`;
      } else status.textContent = pending.length
        ? "These suggestions already match your sheet. There are no changes to add."
        : "The assistant returned no suggestions. Your existing work is unchanged.";
    } catch (e) { if (token === sequence) error(e); }
    finally { if (!disposed && token === sequence) { busy = false; updateButtons(); } }
  });
  forget.addEventListener("click", async () => {
    const token = ++sequence;
    edited = true;
    receipt = undefined;
    request.value = response.value = label.value = instructions.value = "";
    requestArea.hidden = true;
    manualNext.hidden = true;
    busy = false;
    clearStage();
    showStep(1, true);
    try {
      await persist();
      if (!disposed && token === sequence) status.textContent = "Assistant draft discarded. Your study entries are unchanged.";
    } catch (e) { if (token === sequence) error(e); }
  });
  panels[0].append(
    element("p", { text: "Copy the request into a new chat with your AI assistant. It asks for suggestions for this whole sheet." }),
    element("p", { className: "muted", text: "Includes this saved passage, its surrounding context and current study entries. You choose whether to share it with your assistant." }),
    preferences, copy, requestArea, manualNext,
  );
  const responseLabel = element("label", { className: "review-field", text: "Reply from your assistant" });
  responseLabel.append(response);
  const pasteActions = element("div", { className: "exchange-actions" });
  pasteActions.append(preview, back);
  panels[1].append(
    element("p", { text: "Paste the reply your AI assistant generated after receiving Glint's request. Intro text and code blocks are accepted; Glint turns the result into readable suggestions." }),
    responseLabel, pasteActions,
  );
  panels[2].append(
    element("p", { text: "Tick the meanings and examples you want to keep, then add them to your sheet. Save the sheet to keep the changes." }),
    element("p", { className: "muted", text: "AI suggestions can be wrong. Check meaning and usage before keeping them." }),
    reviewContent, editReply,
  );
  node.append(
    element("summary", { text: "Use your AI assistant" }),
    element("p", { className: "muted", text: "Find useful expressions, meanings and examples through copy and paste. You choose the assistant; Glint sends nothing automatically." }),
    progress, ...panels, status, forget,
  );
  showStep(1);
  return {
    node,
    clearReview() {
      if (currentStep === 3) {
        showStep(2);
        status.textContent = "Suggestions set aside. Review the reply again when you're ready; your sheet is unchanged.";
      }
    },
    applied() {
      node.open = false;
      status.textContent = "Suggestions added to your draft. Review the sheet and save it below.";
    },
    dispose() { disposed = true; ++sequence; },
  };
}
