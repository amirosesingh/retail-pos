import { sessionEpoch } from "./session-epoch";

/** Pass a verified result to the very next startup stage in this provider.
 * Never retain a reusable cache of permissions, branch assignments or tokens. */
export function createStartupHandoff<T>() {
  let pending: { key: string; value: T } | undefined;
  const key = (scope: readonly unknown[]) => JSON.stringify([sessionEpoch(), ...scope]);
  return {
    offer(scope: readonly unknown[], value: T) {
      pending = { key: key(scope), value };
    },
    take(scope: readonly unknown[]) {
      const entry = pending;
      pending = undefined;
      return entry?.key === key(scope) ? entry.value : undefined;
    },
  };
}
