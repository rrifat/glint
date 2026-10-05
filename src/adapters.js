import { FILE_PANELS, CHATGPT_PREVIEWS, fileSource } from "./sources.js";

export class GenericAdapter {
  name = "web";
  selector = "";
  get previewSelector() {
    return "";
  }
  contextQuestion() {
    return null;
  }
  documentRoot() {
    return null;
  }
  documentRoots() {
    return [];
  }
  source() {
    return null;
  }
  identity(url = location.href) {
    const u = new URL(url);
    u.hash = "";
    return `${this.name}:${u.href}`;
  }
  root(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return (this.selector && el?.closest(this.selector)) || document.body;
  }
  messageId(root) {
    return root === document.body
      ? null
      : root.getAttribute("data-message-id") || root.id || null;
  }
  roots() {
    return this.selector
      ? [...document.querySelectorAll(this.selector)]
      : [document.body];
  }
}
const providerRoutes = [
  {
    name: "chatgpt",
    hosts: /^(chatgpt\.com|chat\.openai\.com)$/,
    paths: [/\/c\/([^/]+)/],
  },
  { name: "claude", hosts: /^claude\.ai$/, paths: [/\/chat\/([^/]+)/] },
  { name: "gemini", hosts: /^gemini\.google\.com$/, paths: [/\/app\/([^/]+)/] },
  {
    name: "deepseek",
    hosts: /^chat\.deepseek\.com$/,
    paths: [/\/(?:a\/)?chat\/s\/([^/]+)/],
  },
];

function providerRoute(url) {
  const parsed = new URL(url);
  const provider = providerRoutes.find((item) =>
    item.hosts.test(parsed.hostname),
  );
  if (!provider) return null;
  for (const pattern of provider.paths) {
    const match = parsed.pathname.match(pattern);
    if (match?.[1]) return { name: provider.name, id: match[1] };
  }
  return { name: provider.name, id: null };
}

export function stableConversationIdentity(url) {
  try {
    const match = providerRoute(url);
    return match?.id ? `${match.name}:conversation:${match.id}` : null;
  } catch {
    return null;
  }
}

export class ChatGPTAdapter extends GenericAdapter {
  name = "chatgpt";
  selector =
    "[data-message-id], [data-chatgpt-selection-message-id], [data-chatgpt-search-message-ids]";
  get previewSelector() {
    return this.name === "chatgpt" ? CHATGPT_PREVIEWS : "";
  }
  documentRoot(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return this.name === "chatgpt" ? el?.closest(FILE_PANELS) || null : null;
  }
  documentRoots() {
    return this.name === "chatgpt"
      ? [...document.querySelectorAll(FILE_PANELS)]
      : [];
  }
  source(root) {
    return this.name === "chatgpt"
      ? fileSource(root?.getAttribute("data-tab-id"), this.identity())
      : null;
  }
  root(node) {
    return this.documentRoot(node) || super.root(node);
  }
  messageId(root) {
    if (this.source(root)) return null;
    if (this.name !== "chatgpt") return super.messageId(root);
    const explicit =
      root.getAttribute("data-message-id") ||
      root.getAttribute("data-chatgpt-selection-message-id");
    if (explicit) return explicit;
    const ids = [
      ...new Set(
        (root.getAttribute("data-chatgpt-search-message-ids") || "")
          .split(/\s+/)
          .filter(Boolean),
      ),
    ];
    return ids.length === 1 ? ids[0] : null;
  }
  contextQuestion(root) {
    if (this.name !== "chatgpt" || root === document.body || this.source(root))
      return null;
    const parentId = root.getAttribute("data-parent-message-id");
    if (!parentId) return null;
    const questions = this.roots().filter(
      (node) =>
        this.messageId(node) === parentId &&
        node.getAttribute("data-message-author-role") === "user" &&
        !node.closest(this.previewSelector),
    );
    return questions.length === 1 ? questions[0] : null;
  }
  identity(url = location.href) {
    const parsed = new URL(url);
    return (
      stableConversationIdentity(url) ||
      `${this.name}:${parsed.origin}${parsed.pathname}`
    );
  }
}
export class ClaudeAdapter extends ChatGPTAdapter {
  name = "claude";
  selector =
    '[data-message-id], [data-testid="user-message"], .font-claude-response';
}
export class GeminiAdapter extends ChatGPTAdapter {
  name = "gemini";
  selector = "user-query, model-response";
}
export class DeepSeekAdapter extends ChatGPTAdapter {
  name = "deepseek";
  selector = "[data-message-id]";
}
export function adapterFor(url = location.href) {
  let provider;
  try {
    provider = providerRoute(url)?.name;
  } catch {
    return new GenericAdapter();
  }
  return provider === "chatgpt"
    ? new ChatGPTAdapter()
    : provider === "claude"
      ? new ClaudeAdapter()
      : provider === "gemini"
        ? new GeminiAdapter()
        : provider === "deepseek"
          ? new DeepSeekAdapter()
          : new GenericAdapter();
}
