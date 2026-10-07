import { makeLearningEditor } from "./learning-ui.js";
import { learningMarkdown } from "./learning-data.js";
import { readDraft, writeDraft } from "./editor-drafts.js";
import { makeRecallControls } from "./recall-ui.js";
import { expressionContext } from "./recall-expression.js";
import {
  isRecallModel,
  recallContext,
  recallSourceRevision,
} from "./recall-proposals.js";
import { browser } from "./browser.js";
import { requireBackgroundFeature } from "./background-features.js";
import { element } from "./sidebar-ui.js";
import { LIBRARY_KEY, readConversation } from "./storage.js";
import {
  REVIEW_EVENTS_KEY,
  reviewSchedule,
  reviewMaterial,
  reviewCards,
  sourceRevision,
} from "./review-data.js";
export function makeReviewEditor(row, dirty, options) {
  const node = element("section", { className: "review-editor" });
  const enabled = element("input", { attrs: { type: "checkbox" } });
  enabled.checked = !!row.review?.enabled;
  const label = element("label", { className: "review-toggle" });
  label.append(enabled, element("span", { text: "Review later" }));
  const question = element("textarea", {
    attrs: {
      "aria-label": "Recall question",
      placeholder: "What would you like to remember?",
      maxlength: "2000",
      rows: "2",
    },
  });
  const answer = element("textarea", {
    attrs: {
      "aria-label": "Recall answer",
      placeholder: "Optional answer in your own words",
      maxlength: "2000",
      rows: "3",
    },
  });
  question.value = row.review?.question || "";
  answer.value = row.review?.answer || "";
  const questionLabel = element("label", {
    className: "review-field",
    text: "Recall question",
  });
  questionLabel.append(question);
  const answerLabel = element("label", {
    className: "review-field",
    text: "Recall answer",
  });
  answerLabel.append(answer);
  const learning = makeLearningEditor(row, dirty, options);
  node.append(
    element("h3", { text: "Review question" }),
    element("p", { className: "muted", text: "Remember a fact, idea or explanation from this passage. Review is optional; leave the answer blank to reveal the original passage." }),
    label, questionLabel, answerLabel,
  );
  const original = () =>
    JSON.stringify([
      !!row.review?.enabled,
      row.review?.question || "",
      row.review?.answer || "",
      row.review?.generated || null,
    ]);
  let baseline = original(),
    generated = row.review?.generated;
  const draftStatus = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  node.append(draftStatus);
  const draft = () => ({
    enabled: enabled.checked,
    question: question.value,
    answer: answer.value,
    generated,
  });
  for (const input of [enabled, question, answer])
    input.addEventListener("input", () => {
      dirty();
      void writeDraft(row, "review", draft()).catch((e) => {
        draftStatus.textContent = e.message;
      });
    });
  void readDraft(row)
    .then((saved) => {
      if (saved.review && current() === baseline) {
        enabled.checked = saved.review.enabled;
        question.value = saved.review.question;
        answer.value = saved.review.answer;
        generated = saved.review.generated;
        dirty();
      }
    })
    .catch((e) => {
      draftStatus.textContent = e.message;
    });
  const current = () =>
    JSON.stringify([
      enabled.checked,
      question.value,
      answer.value,
      generated || null,
    ]);
  const editor = {
    node,
    learningNode: learning.node,
    question,
    answer,
    changed: () => current() !== baseline || learning.changed(),
    value() {
      if (!row.review && !enabled.checked && !question.value && !answer.value)
        return undefined;
      return {
        enabled: enabled.checked,
        enabledAt: row.review?.enabled ? row.review.enabledAt : Date.now(),
        updatedAt:
          current() === baseline
            ? row.review?.updatedAt || Date.now()
            : Date.now(),
        question: question.value,
        answer: answer.value,
        ...(generated ? { generated } : {}),
      };
    },
    acceptDraft(draft) {
      question.value = draft.question;
      answer.value = draft.answer;
      generated = draft.generated;
      dirty();
      void writeDraft(row, "review", {
        enabled: enabled.checked,
        question: question.value,
        answer: answer.value,
        generated,
      }).catch((e) => {
        draftStatus.textContent = e.message;
      });
    },
    saved(value) {
      recall.clear();
      row = { ...row, review: value };
      baseline = original();
      if (current() !== baseline) return;
      void writeDraft(row, "review", undefined).catch((e) => {
        draftStatus.textContent = e.message;
      });
    },
    reset() {
      learning.reset();
      recall.clear();
      enabled.checked = !!row.review?.enabled;
      question.value = row.review?.question || "";
      answer.value = row.review?.answer || "";
      generated = row.review?.generated;
      baseline = current();
      void writeDraft(row, "review", undefined).catch((e) => {
        draftStatus.textContent = e.message;
      });
    },
  };
  const recall = makeRecallControls({
    row: () => row,
    fields: () => JSON.stringify([question.value, answer.value]),
    accept: (draft) => editor.acceptDraft(draft),
  });
  node.append(recall.node);
  editor.cancelGeneration = () => { recall.clear(); learning.cancel(); };
  editor.update = (next) => {
    learning.update(next);
    const reviewChanged =
      JSON.stringify(row.review) !== JSON.stringify(next.review);
    const sourceChanged =
      JSON.stringify([
        row.anchor.exact,
        row.url,
        row.scope,
        row.source,
        recallContext(row.anchor.exact, row.context),
        expressionContext(row.anchor.exact, row.context),
      ]) !==
      JSON.stringify([
        next.anchor.exact,
        next.url,
        next.scope,
        next.source,
        recallContext(next.anchor.exact, next.context),
        expressionContext(next.anchor.exact, next.context),
      ]);
    const clean = current() === baseline;
    if (reviewChanged || sourceChanged) recall.clear();
    row = next;
    if (
      reviewChanged &&
      clean &&
      ![question, answer, enabled].includes(document.activeElement)
    ) {
      enabled.checked = !!row.review?.enabled;
      question.value = row.review?.question || "";
      answer.value = row.review?.answer || "";
      generated = row.review?.generated;
    }
    baseline = original();
  };
  editor.dispose = () => { recall.dispose(); learning.dispose(); };
  return editor;
}
export function makeReview({ showError, jump }) {
  const node = element("section", { className: "review-view" });
  node.hidden = true;
  const status = element("p", { attrs: { role: "status" } });
  const start = element("button", { text: "Review up to 5 due highlights" });
  const practice = element("button", { text: "Practise enabled highlights" });
  // Keep the actions unavailable until the first async library scan finishes.
  start.disabled = true;
  practice.disabled = true;
  const end = element("button", { text: "End session" });
  end.hidden = true;
  const card = element("div", { className: "review-session" }),
    suggestions = element("div", { className: "review-suggestions" });
  node.append(
    element("h2", { text: "Review" }),
    element("p", {
      className: "view-description",
      text: "Make a little space to remember what matters.",
    }),
    status,
    start,
    practice,
    end,
    card,
    suggestions,
  );
  let visible = false,
    version = 0,
    available = [],
    eventsSnapshot = [],
    queue = [],
    session = false,
    practising = false,
    current,
    currentCardId,
    revision,
    pendingEvent,
    generation = 0;
  const repeated = new Set();
  async function load() {
    if (!visible || session) return;
    const token = ++version;
    try {
      const data = await browser.storage.local.get([
        LIBRARY_KEY,
        REVIEW_EVENTS_KEY,
      ]);
      let summaries = data[LIBRARY_KEY];
      if (!summaries) {
        const r = await browser.runtime.sendMessage({ type: "library" });
        if (!r?.ok) throw new Error(r?.error || "Could not load review items.");
        summaries = r.summaries;
      }
      const events = data[REVIEW_EVENTS_KEY] || [],
        enabled = [],
        older = [];
      for (const summary of summaries) {
        if (token !== version) return;
        for (const row of await readConversation(summary.conversation)) {
          if (row.archived) continue;
          const cards = reviewCards(row);
          for (const item of cards) enabled.push({ ...item, ...reviewSchedule(row, events, item.cardId) });
          if (!cards.length && row.createdAt < Date.now() - 7 * 86400000) {
            older.push(row);
            older.sort(
              (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
            );
            older.length = Math.min(3, older.length);
          }
        }
      }
      if (token !== version) return;
      eventsSnapshot = events;
      available = enabled.sort(
        (a, b) =>
          a.due - b.due ||
          a.row.conversation.localeCompare(b.row.conversation) ||
          a.row.id.localeCompare(b.row.id),
      );
      const due = available.filter((item) => item.due <= Date.now()).length;
      status.textContent = due
        ? `${due} cards ready to review.`
        : available.length
          ? `Nothing is due. Next review: ${new Date(available[0].due).toLocaleString()}.`
          : "Nothing is due. Mark a highlight for review to start.";
      start.disabled = !due;
      practice.disabled = !available.length;
      suggestions.replaceChildren();
      if (older.length)
        suggestions.append(element("h3", { text: "Revisit older highlights" }));
      for (const row of older) {
        const item = element("article");
        item.append(
          element("p", { text: row.anchor.exact }),
          element("p", { text: row.title || row.url }),
        );
        const enable = element("button", {
          text: "Review later",
          on: {
            click: async () => {
              enable.disabled = true;
              try {
                await requireBackgroundFeature("review");
                const r = await browser.runtime.sendMessage({
                  type: "review",
                  action: "enable",
                  conversation: row.conversation,
                  highlightId: row.id,
                });
                if (!r?.ok)
                  throw new Error(r?.error || "Could not enable review.");
                await load();
              } catch (e) {
                showError(e);
                enable.disabled = false;
              }
            },
          },
        });
        item.append(enable);
        suggestions.append(item);
      }
    } catch (e) {
      if (token === version) showError(e);
    }
  }
  async function present() {
    const token = ++generation;
    card.replaceChildren();
    pendingEvent = null;
    current = null;
    while (queue.length) {
      const item = queue[0],
        row = (await readConversation(item.conversation)).find(
          (r) => r.id === item.id,
        );
      if (token !== generation || !session) return;
      const material = row && reviewMaterial(row, item.cardId);
      if (!material?.enabled || row.archived) {
        queue.shift();
        continue;
      }
      current = row;
      currentCardId = item.cardId;
      revision = await sourceRevision(row);
      const generatedModel = material.generated?.model;
      const generatedRevision = isRecallModel(generatedModel)
        ? await recallSourceRevision(row, generatedModel)
        : revision;
      if (token !== generation) return;
      status.textContent = `${queue.length} left in this ${practising ? "practice" : "review"} session.`;
      const schedule = reviewSchedule(row, eventsSnapshot, item.cardId);
      if (token !== generation) return;
      if (schedule.lastReviewed && material.updatedAt > schedule.lastReviewed)
        card.append(
          element("p", {
            className: "muted",
            text: "Review material changed since your last review. You can restart its schedule after revealing it.",
          }),
        );
      const question = element("p", {
        className: "recall-question",
        text: material.question || "What do you remember about this passage?",
      });
      const reveal = element("button", { text: "Reveal passage and answer" });
      const result = element("div");
      result.hidden = true;
      result.append(element("p", { text: row.anchor.exact }));
      if (material.answer && material.answer !== row.anchor.exact)
        result.append(
          element("strong", {
            text: material.generated
              ? "AI-assisted answer — check against the passage"
              : "Your answer",
          }),
          element("p", { text: material.answer }),
        );
      if (
        material.generated &&
        material.generated.sourceRevision !== generatedRevision
      )
        result.append(
          element("p", {
            text: "The source has changed since this answer was generated. Edit or regenerate it before relying on it.",
          }),
        );
      for (const field of [
        "heading",
        "before",
        "after",
        "question",
        "location",
      ])
        if (row.context?.[field])
          result.append(
            element("p", { text: `${field}: ${row.context[field]}` }),
          );
      if (row.learningSheet) {
        if (row.learningSheet.sourceRevision !== revision) result.append(element("p", { text: "This sheet was built from an older source snapshot. Check its source references and rebuild if needed." }));
        const sheet = element("details", { className: "learning-source" });
        sheet.append(element("summary", { text: "View combined study sheet" }), element("pre", { className: "learning-sheet-text", text: learningMarkdown(row, row.learningSheet) }));
        result.append(sheet);
      }
      result.append(
        element("button", {
          text: "Open original",
          on: { click: () => void jump(row) },
        }),
      );
      reveal.addEventListener("click", async () => {
        const fresh = (await readConversation(row.conversation)).find(
          (r) => r.id === row.id,
        );
        if (token !== generation) return;
        if (
          !fresh ||
          (await sourceRevision(fresh)) !== revision ||
          JSON.stringify(reviewMaterial(fresh, item.cardId)) !== JSON.stringify(material) ||
          fresh.archived
        ) {
          status.textContent =
            "Saved material changed. The current item has been refreshed.";
          await present();
          return;
        }
        result.hidden = false;
        reveal.hidden = true;
      });
      for (const [label, action] of [
        ["Remembered", "remembered"],
        ["Review again", "again"],
        ["Restart schedule", "reset"],
      ]) {
        const button = element("button", {
          text: practising ? `${label} (update schedule)` : label,
          on: { click: () => void record(action, button) },
        });
        result.append(button);
      }
      const skip = element("button", {
        text: practising ? "Next without changing schedule" : "Skip",
        on: {
          click: () => {
            queue.shift();
            void present().catch(showError);
          },
        },
      });
      card.append(element("small", { text: item.cardId ? "English expression card" : "Review question" }));
      if (material.generated)
        card.append(element("small", { text: "AI-assisted recall question" }));
      card.append(
        element("p", { text: row.title || row.url }),
        question,
        reveal,
        result,
        skip,
      );
      return;
    }
    session = false;
    end.hidden = true;
    start.hidden = practice.hidden = suggestions.hidden = false;
    status.textContent = "Session complete.";
    await load();
  }
  async function record(action, button) {
    if (!current) return;
    button.disabled = true;
    const token = generation;
    pendingEvent ||= {
      eventId: crypto.randomUUID(),
      at: Date.now(),
      result: action,
    };
    if (pendingEvent.result !== action) {
      button.disabled = false;
      showError(new Error("Retry the pending review action first."));
      return;
    }
    try {
      await requireBackgroundFeature(currentCardId ? "learningSheet" : "review");
      const r = await browser.runtime.sendMessage({
        type: "review",
        action: "event",
        conversation: current.conversation,
        highlightId: current.id,
        sourceRevision: revision,
        reviewRevision: JSON.stringify(reviewMaterial(current, currentCardId)),
        ...(currentCardId ? { cardId: currentCardId } : {}),
        ...pendingEvent,
      });
      if (!r?.ok)
        throw new Error(
          r?.error || "Could not save review. Retry this action.",
        );
      if (token !== generation) return;
      if (!eventsSnapshot.some((event) => event.id === pendingEvent.eventId))
        eventsSnapshot = [
          ...eventsSnapshot,
          {
            id: pendingEvent.eventId,
            conversation: current.conversation,
            highlightId: current.id,
            ...(currentCardId ? { cardId: currentCardId } : {}),
            at: pendingEvent.at,
            action: pendingEvent.result,
          },
        ];
      const item = queue.shift();
      const identity = JSON.stringify([item.conversation, item.id, item.cardId]);
      if (action === "again" && queue.length && !repeated.has(identity)) {
        repeated.add(identity);
        queue.push(item);
      }
      pendingEvent = null;
      await present();
    } catch (e) {
      showError(e);
      button.disabled = false;
    }
  }
  const begin = async (practise) => {
    try {
      await requireBackgroundFeature("review");
    } catch (e) {
      showError(e);
      return;
    }
    repeated.clear();
    practising = practise;
    queue = available
      .filter((item) => practise || item.due <= Date.now())
      .slice(0, 5)
      .map((item) => ({
        conversation: item.row.conversation,
        id: item.row.id,
        ...(item.cardId ? { cardId: item.cardId } : {}),
      }));
    session = true;
    start.hidden = practice.hidden = suggestions.hidden = true;
    end.hidden = false;
    await present().catch(showError);
  };
  start.addEventListener("click", () => void begin(false));
  practice.addEventListener("click", () => void begin(true));
  end.addEventListener("click", () => {
    ++generation;
    session = false;
    queue = [];
    current = null;
    card.replaceChildren();
    end.hidden = true;
    start.hidden = practice.hidden = suggestions.hidden = false;
    void load();
  });
  return {
    node,
    refresh: load,
    show(value) {
      visible = value;
      node.hidden = !value;
      if (value) void load();
      else {
        ++version;
      }
    },
  };
}
