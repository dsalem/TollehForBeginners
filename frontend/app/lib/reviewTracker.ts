import type { createGameHistory } from "./gameHistory";
import { pending, preserveResults, type ReviewRequest, type RolloutStatus } from "./rollouts.ts";

export type Archive = ReturnType<typeof createGameHistory>;
type Snapshot = {
  report?: RolloutStatus;
  error?: string;
  saving?: number;
  cacheFailed?: boolean;
};

// A subscription is only for rendering. Once started, a review can finish
// downloading to the archive after the user leaves results for another game.
export function createReviewTracker(archive: Archive, request: ReviewRequest) {
  const reviews = new Map<string, ReturnType<typeof makeReview>>();
  function makeReview(id: string, cached?: RolloutStatus) {
    const url = "/games/" + encodeURIComponent(id) + "/rollouts";
    const listeners = new Set<() => void>();
    let current: Snapshot = { report: cached };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    let active = false;
    let retries = 0;
    function update(patch: Partial<Snapshot>) {
      current = { ...current, ...patch };
      listeners.forEach(callback => callback());
    }
    async function refresh(full?: number) {
      if (current.saving != null) return;
      clearTimeout(timer);
      active = true;
      const token = ++generation;
      update({ saving: full, error: undefined });
      try {
        const response = full == null
          ? await request<RolloutStatus>(url)
          : await request<RolloutStatus>(url + "/" + full, { method: "POST" });
        if (token !== generation) return;
        retries = 0;
        const report = preserveResults(current.report, response);
        const changed = JSON.stringify(report) !== JSON.stringify(current.report);
        update({ report, saving: undefined });
        if (changed || current.cacheFailed) {
          try {
            await archive.cacheRollouts(id, report);
            if (token === generation && current.cacheFailed) update({ cacheFailed: false });
          } catch {
            if (token === generation) update({ cacheFailed: true });
          }
        }
        if (token !== generation) return;
        if (report.turns.some(pending)) timer = setTimeout(() => void refresh(), 3500);
        else active = false;
      } catch (error) {
        if (token !== generation) return;
        const status = (error as { status?: number })?.status;
        // If the connection drops, keep checking work already accepted, but
        // never repeat a POST automatically or poll expired matches forever.
        active = status !== 404 && status !== 409 && retries < 3 &&
          (current.report?.turns.some(pending) ?? (full == null && status !== 503));
        if (active) timer = setTimeout(() => void refresh(), 5000 * 2 ** retries++);
        update({
          saving: undefined,
          error: status === 429 ? "The rollout queue is full. Try again later."
            : status === 503 ? "Rollouts are unavailable on this server."
            : status === 404 ? "The server copy is unavailable. It expires after seven days."
            : status === 409 ? "This turn isn’t eligible for a rollout."
            : "Couldn’t reach the server. Check your connection.",
        });
      }
    }
    return {
      read: () => current,
      subscribe(callback: () => void) {
        listeners.add(callback);
        return () => { listeners.delete(callback); };
      },
      watch() { if (!active || current.error) void refresh(); },
      refresh,
      stop() {
        generation++;
        clearTimeout(timer);
        active = false;
        current = { ...current, saving: undefined };
      },
    };
  }
  return {
    archive,
    review(id: string, cached?: RolloutStatus) {
      let review = reviews.get(id);
      if (!review) {
        review = makeReview(id, cached);
        reviews.set(id, review);
      }
      return review;
    },
    forget(id: string) {
      reviews.get(id)?.stop();
      reviews.delete(id);
    },
    stop() { reviews.forEach(review => review.stop()); },
  };
}

export type Tracker = ReturnType<typeof createReviewTracker>;
export type Review = ReturnType<Tracker["review"]>;
