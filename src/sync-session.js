export const hasSyncWork = (status) =>
  !!(status.pending || status.initializing || status.more);

// Continue only work the helper explicitly reported. No idle polling or retries.
// Closing/hiding the page ends continuation; the durable background queue survives.
export function createSyncSession({
  request,
  visible,
  onStatus,
  onError,
  onBusy,
}) {
  let flight = null,
    stopped = false;
  async function drain() {
    let previous = "",
      stalled = 0;
    while (!stopped && visible()) {
      const { status } = await request({ type: "sync-now" });
      onStatus(status);
      if (status.error || status.paused || !hasSyncWork(status)) return;
      const progress = JSON.stringify([
        status.cursor,
        status.pending,
        status.remainingConversations,
        status.more,
      ]);
      stalled = progress === previous ? stalled + 1 : 0;
      if (stalled >= 2) {
        onError(
          new Error(
            "Sharing stopped making progress. Your changes are saved locally. Choose Sync now to retry.",
          ),
        );
        return;
      }
      previous = progress;
      // Yield between bounded exchanges so the UI can process pause/hide events.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return {
    run() {
      stopped = false;
      if (flight) return flight;
      onBusy(true);
      flight = drain()
        .catch(onError)
        .finally(() => {
          flight = null;
          onBusy(false);
        });
      return flight;
    },
    stop() {
      stopped = true;
    },
  };
}
