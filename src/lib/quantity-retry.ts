import { publicSupabaseConfig } from "./external-supabase-config";
import type { QuantityReview } from "./fixed-report-quantity";
import { sessionEpoch } from "./session-epoch";

// Keep the reviewed payload in this signed-in tab, outside the lifetime of
// Inventory, the rules reader and the editor. Never persist it on a shared till.
export type QuantityAttempt = { plan: QuantityReview[]; done: number };
const pending = new Map<string, QuantityAttempt>();
let generation = sessionEpoch();

export function quantityRetry(staff: string, branch: string) {
  const epoch = sessionEpoch();
  const project = publicSupabaseConfig()?.url;
  const key = JSON.stringify([project, staff, branch]);
  if (generation !== epoch) {
    pending.clear();
    generation = epoch;
  }
  const current = () =>
    !!project && epoch === sessionEpoch() && project === publicSupabaseConfig()?.url;
  return {
    current,
    read: () => (current() ? pending.get(key) : undefined),
    checkpoint(plan: QuantityReview[], done: number) {
      const prior = pending.get(key);
      if (
        !current() ||
        !plan[done] ||
        (prior ? prior.plan !== plan || done < prior.done || done > prior.done + 1 : done !== 0)
      )
        throw Error("Reopen Inventory to check the pending stock save.");
      const attempt = { plan, done };
      pending.set(key, attempt);
      return attempt;
    },
    finish(attempt: QuantityAttempt) {
      if (!current() || pending.get(key) !== attempt) return false;
      pending.delete(key);
      return true;
    },
  };
}
