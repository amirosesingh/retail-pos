import { createScopedReadFlight } from "./data-read-attempt";
import { isCurrentEpoch, sessionEpoch } from "./session-epoch";

/** Owned by one AuthProvider. Only simultaneous initial staff-profile reads
 * can join. Later revocation checks, credential validation and writes do not. */
export function createStaffStartupRead<T>(read: () => PromiseLike<T>) {
  const pending = createScopedReadFlight<T>();
  return (account: string, clientGeneration: number) => {
    const epoch = sessionEpoch();
    const check = () => {
      if (!account || !isCurrentEpoch(epoch)) throw new Error("Staff login changed.");
    };
    return pending.read(JSON.stringify([clientGeneration, epoch, account]), async () => {
      check();
      const profile = await read();
      check();
      return profile;
    });
  };
}
