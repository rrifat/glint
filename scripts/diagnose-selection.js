// Paste into the browser console on a page where Glint says "ambiguous or
// unavailable", after selecting the same passage. It reports only page
// structure and counts, never the page's text, and copies the result.
(() => {
  const selection = getSelection();
  if (!selection?.rangeCount || !selection.toString().trim())
    return "Select the passage first, then run this again.";
  const range = selection.getRangeAt(0);
  const quote = selection.toString().replace(/\s+/g, " ").trim();
  const messageSelectors = {
    chatgpt: "[data-message-id], [data-chatgpt-selection-message-id], [data-chatgpt-search-message-ids]",
    claude: '[data-message-id], [data-testid="user-message"], .font-claude-response',
    gemini: "user-query, model-response",
  };
  const sig = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const attrs = {};
    for (const name of ["id", "role", "data-testid", "data-message-id", "data-message-author-role",
      "data-tab-id", "data-test-render-count", "aria-label", "contenteditable", "aria-hidden"])
      if (el.hasAttribute(name))
        attrs[name] = ["id", "aria-label", "data-message-id", "data-tab-id"].includes(name)
          ? (el.getAttribute(name) ? "(set)" : "(empty)") : el.getAttribute(name);
    const classes = [...el.classList].filter((c) => !/^\[|:/.test(c)).slice(0, 4).join(" ");
    return [el.tagName.toLowerCase(), classes && `.${classes}`, Object.keys(attrs).length && JSON.stringify(attrs)]
      .filter(Boolean).join(" ");
  };
  const chain = (node) => {
    const out = [];
    for (let el = node.nodeType === 1 ? node : node.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.matches("[role], [data-testid], [data-message-id], [contenteditable], section, article, aside, main, iframe, model-response, user-query") || out.length < 3)
        out.push(sig(el));
      if (el.getRootNode() !== document) out.push("(inside a shadow root)");
    }
    return out.slice(0, 25);
  };
  const nearest = (node, selector) =>
    (node.nodeType === 1 ? node : node.parentElement)?.closest(selector) || null;
  const roots = Object.fromEntries(Object.entries(messageSelectors).map(([name, selector]) => {
    const start = nearest(range.startContainer, selector), end = nearest(range.endContainer, selector);
    return [name, { startRoot: sig(start), sameRootAtEnd: !!start && start === end,
      messageId: start ? !!(start.getAttribute("data-message-id") || start.id) : null,
      rootsOnPage: document.querySelectorAll(selector).length }];
  }));
  // Where else does the same text appear? Counts only, with each place's region.
  const norm = (s) => s.replace(/\s+/g, " ");
  const places = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.currentNode; el; el = walker.nextNode()) {
    if (!norm(el.textContent).includes(quote)) continue;
    // Keep only the innermost elements that contain the whole quote.
    if ([...el.children].some((c) => norm(c.textContent).includes(quote))) continue;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    places.push({
      visible: style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0,
      ariaHidden: !!el.closest("[aria-hidden=true]"),
      editable: !!el.closest("[contenteditable=true], [contenteditable=''], textarea"),
      containsSelection: el.contains(range.commonAncestorContainer) || range.intersectsNode(el),
      region: chain(el).slice(-6),
    });
  }
  // What Glint itself sees on ChatGPT: the attributes it reads for message
  // identity, and whether the selection sits in an area it treats as a preview.
  const chatgptRoot = nearest(range.startContainer, messageSelectors.chatgpt);
  const idAttrs = ["data-message-id", "data-chatgpt-selection-message-id", "data-chatgpt-search-message-ids"];
  const glint = {
    rootIdAttributes: chatgptRoot ? Object.fromEntries(idAttrs.filter((a) => chatgptRoot.hasAttribute(a)).map((a) => {
      const value = chatgptRoot.getAttribute(a) || "";
      const sameElsewhere = value
        ? [...document.querySelectorAll(`[${a}]`)].filter((el) => el !== chatgptRoot && el.getAttribute(a) === value).length
        : 0;
      return [a, { ids: value.split(/\s+/).filter(Boolean).length, sameValueOnOtherElements: sameElsewhere }];
    })) : null,
    rootContainsOtherRoots: chatgptRoot ? chatgptRoot.querySelectorAll(messageSelectors.chatgpt).length : null,
    insideFilePanel: !!nearest(range.startContainer, '[role="tabpanel"][data-tab-id^="chatgpt-file:"]'),
    tabIdPrefix: (() => {
      const t = nearest(range.startContainer, "[data-tab-id]")?.getAttribute("data-tab-id") || "";
      return t ? t.split(":")[0] : null;
    })(),
    focusAreas: (() => {
      const out = [];
      for (let el = nearest(range.startContainer, "[data-app-shell-focus-area]"); el;
        el = el.parentElement?.closest("[data-app-shell-focus-area]"))
        out.push(el.getAttribute("data-app-shell-focus-area"));
      return out;
    })(),
  };
  const frames = document.querySelectorAll("iframe").length;
  const report = {
    host: location.hostname,
    selectionLength: quote.length,
    selectionInOneTextNode: range.startContainer === range.endContainer,
    startChain: chain(range.startContainer),
    endChainDiffers: JSON.stringify(chain(range.startContainer)) !== JSON.stringify(chain(range.endContainer)),
    messageRoots: roots,
    sameTextPlaces: places.length,
    places: places.slice(0, 8),
    iframesOnPage: frames,
    glint,
  };
  const text = JSON.stringify(report, null, 1);
  try { copy(text); } catch {}
  return text;
})();
