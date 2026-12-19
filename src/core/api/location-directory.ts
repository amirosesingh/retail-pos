import { canonicalBranchId, sameBranchId } from "@/lib/branch-id";
import type { localDb } from "@/core/local-db/local-db";
import type { Store } from "@/core/types/pos-types";

export type LocationDirectoryResult =
  { ok: true; stores: Store[]; source: "relay" | "direct" | "local" } | { ok: false; error: Error };

/** Keep typed refusals distinct from transient infrastructure failures. */
export function locationReadError(failure: { message: string; code?: unknown; status?: unknown }): Error {
  const error: Error & { code?: string; status?: number } = new Error(failure.message || "Could not load locations");
  if (typeof failure.code === "string") error.code = failure.code;
  if (typeof failure.status === "number") error.status = failure.status;
  return error;
}

type DirectoryBridge = Pick<NonNullable<ReturnType<typeof localDb>>, "database" | "query">;

/** Only query a usable SQL replica; a scoped read can still fail during pairing. */
export async function readLocalLocationDirectory(
  bridge: DirectoryBridge | null,
  localFirst: boolean,
  mapStore: (row: Record<string, unknown>) => Store,
): Promise<LocationDirectoryResult | null> {
  if (!bridge?.query || !localFirst) return null;
  if (bridge.database?.getState) {
    const state = await bridge.database.getState();
    if (!state.enabled || !state.connected || state.tradingReady === false) return null;
  }
  const result = await bridge.query("stores", { limit: 2000 });
  if (!result.ok)
    return { ok: false, error: new Error(result.error ?? "Could not read local locations.") };
  return { ok: true, stores: (result.rows ?? []).map(mapStore), source: "local" };
}

/** A local replica that is unavailable or not seeded must not block discovery. */
export async function resolveLocationDirectory(
  localRead: () => Promise<LocationDirectoryResult | null>,
  cloudRead: () => Promise<LocationDirectoryResult>,
  branchId?: string | null,
): Promise<LocationDirectoryResult> {
  let local: LocationDirectoryResult | null;
  try {
    local = await localRead();
  } catch (error) {
    local = { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
  if (local) local = verifyTerminalLocation(local, branchId);
  if (local?.ok && local.stores.length) return local;
  try {
    const cloud = verifyTerminalLocation(await cloudRead(), branchId);
    if (cloud.ok) return cloud;
    // A ready, branch-scoped local read is still authoritative while offline.
    if (local?.ok) return local;
    return cloud;
  } catch (error) {
    if (local?.ok) return local;
    return { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/** A registered device never substitutes the first unrelated directory entry. */
export function verifyTerminalLocation(
  result: LocationDirectoryResult,
  branchId?: string | null,
): LocationDirectoryResult {
  if (
    !result.ok ||
    !branchId ||
    result.stores.some(
      (store) => sameBranchId(store.id, branchId) && store.active !== false && !store.archivedAt,
    )
  )
    return result;
  return {
    ok: false,
    error: new Error(
      "This terminal's registered branch is not available. Check its activation and branch status in Database connection settings.",
    ),
  };
}

/** Authorized management views may switch; a registered operations till stays paired for everyone. */
export function canSelectLocation(
  id: string,
  boundId: string | null | undefined,
  maySwitchBranches: boolean,
  registeredBranchId?: string | null,
): boolean {
  if (registeredBranchId) return sameBranchId(id, registeredBranchId);
  return maySwitchBranches || !boundId || sameBranchId(id, boundId);
}

/** A web operator's assignment precedes directory order and any prior browser selection.
 * Native sessions continue to use their verified terminal and management rules. */
export function assignedWebLocation(
  platform: string, canSwitch: boolean, storeId: string | null | undefined,
): string | null {
  return platform === "web" && !canSwitch ? canonicalBranchId(storeId) || null : null;
}

export function stateForLocation<T extends { currentStoreId: string }>(state: T, assignment: string | null): T {
  return assignment && assignment !== state.currentStoreId ? { ...state, currentStoreId: assignment } : state;
}

export function hasAssignedLocation(stores: readonly Store[], assignment: string | null): boolean {
  return !assignment || stores.some(store =>
    sameBranchId(store.id, assignment) && store.active !== false && !store.archivedAt);
}

/** An explicit or registered branch never falls back to an unrelated first row. */
export function selectedLocation(stores: readonly Store[], selectedId: string, registeredBranchId?: string | null): Store | undefined {
  const branchId = registeredBranchId?.trim() || selectedId.trim();
  return branchId ? stores.find(store => sameBranchId(store.id, branchId)) : stores[0];
}
