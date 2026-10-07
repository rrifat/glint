import { RECALL_HOST } from "./recall-proposals.js";

export function nativeRecall(
  browser,
  message,
  { signal, timeout = 35000 } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Local recall cancelled."));
      return;
    }
    if (!browser.runtime.connectNative) {
      reject(
        new Error(
          "This browser does not expose native messaging. Update Glint and your browser.",
        ),
      );
      return;
    }
    let port,
      timer,
      finished = false;
    const id = crypto.randomUUID();
    const done = (error, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      port?.onMessage.removeListener(received);
      port?.onDisconnect.removeListener(disconnected);
      try {
        port?.disconnect();
      } catch {
        /* Already disconnected. */
      }
      error ? reject(error) : resolve(result);
    };
    const cancel = () => done(new Error("Local recall cancelled."));
    const received = (result) => {
      if (result?.id !== id) return;
      if (!result.ok) {
        done(new Error(result.error || "Could not generate local recall."));
        return;
      }
      if (
        result.protocol !== 1 ||
        result.taskVersion !==
          (message.type === "generate" ? message.taskVersion : 1)
      ) {
        done(new Error("Update local recall using Glint for Mac."));
        return;
      }
      done(null, result);
    };
    const disconnected = () => {
      const detail =
        port?.error?.message || browser.runtime.lastError?.message || "";
      done(
        new Error(
          /host|native|connect/i.test(detail) || !detail
            ? "Open the updated Glint for Mac and choose Set up English recall, then retry."
            : detail,
        ),
      );
    };
    try {
      port = browser.runtime.connectNative(RECALL_HOST);
      port.onMessage.addListener(received);
      port.onDisconnect.addListener(disconnected);
      signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(
        () =>
          done(
            new Error(
              "Local recall took too long. Try a shorter passage or run setup again.",
            ),
          ),
        timeout,
      );
      port.postMessage({ ...message, id });
    } catch (error) {
      done(error);
    }
  });
}
