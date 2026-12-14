/**
 * Small yes/no switches the public pages must be able to read without signing
 * in. They live in `public_flags` (anon readable, staff writable) so the member
 * signup and voucher redemption subdomains can be turned off from the
 * backoffice without a redeploy.
 */
import { useEffect, useState } from "react";
import { routedQuery } from "@/core/api/db-query";
import { commitOps } from "@/core/api/pos-db";
import { relayOp } from "@/core/api/sync-relay";
import { platformName } from "@/platform-config/platform";

export const MEMBER_FLAG = "member_domain_enabled";
export const REDEEM_FLAG = "redeem_domain_enabled";

export const LARGE_CLEARANCE_CLIENTS_READY = "clearance_5000_clients_ready";
export const ITEM_LIMITS_CLIENTS_READY = "clearance_item_limits_clients_ready";
export const CLEARANCE_CLIENTS_READY = "clearance_pricing_modes_clients_ready";
export const ITEM_SALE_CLIENTS_READY = "item_sale_clients_ready";
export async function requireItemSaleClientsReady() {
  const rows = await routedQuery("public_flags", { columns: "key,enabled", match: { key: ITEM_SALE_CLIENTS_READY }, limit: 1 });
  if (rows?.[0]?.enabled !== true) throw new Error("Confirm that all selling devices support selected-item sales in Marketing before saving a rule.");
}

export type PublicFlags = { member: boolean; redeem: boolean; itemSaleClientsReady: boolean; largeClearanceReady: boolean; itemLimitsReady: boolean; clearanceReady: boolean };

/** Optimistic default: everything open until the database says otherwise. */
let cache: PublicFlags = { member: true, redeem: true, itemSaleClientsReady: false, largeClearanceReady: false, itemLimitsReady: false, clearanceReady: false };
let loaded = false;
let inflight: Promise<PublicFlags> | null = null;
const listeners = new Set<(f: PublicFlags) => void>();

const emit = () => listeners.forEach((l) => l(cache));

export const publicFlags = () => cache;
export const memberDomainOn = () => cache.member;
export const redeemDomainOn = () => cache.redeem;

export async function loadPublicFlags(force = false): Promise<PublicFlags> {
  if (loaded && !force) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    const data = await routedQuery("public_flags", { columns: "key,enabled", orderBy: { column: "key" }, limit: 100 });
    if (data) {
      const rows = data as unknown as { key: string; enabled: boolean }[];
      const pick = (key: string, fallback: boolean) =>
        rows.find((r) => r.key === key)?.enabled ?? fallback;
      cache = { member: pick(MEMBER_FLAG, true), redeem: pick(REDEEM_FLAG, true), itemSaleClientsReady: pick(ITEM_SALE_CLIENTS_READY, false), largeClearanceReady: pick(LARGE_CLEARANCE_CLIENTS_READY, false), itemLimitsReady: pick(ITEM_LIMITS_CLIENTS_READY,false), clearanceReady: pick(CLEARANCE_CLIENTS_READY,false) };
      loaded = true;
      emit();
    }
    return cache;
  })().catch(() => {
    // Background flags must not fail startup or cache a rejected promise.
    // Retain the last known values and allow a later ready-state read to retry.
    return cache;
  }).finally(() => { inflight = null; });
  return inflight;
}

/** Staff-only write; the database rejects anyone else. */
export async function setPublicFlag(key: string, enabled: boolean) {
  if (platformName() === "electron") {
    // Public availability flags are central control-plane state. They must not
    // enter the local SQL business journal, whose pull-only guard correctly
    // rejects them. The authenticated relay applies the same POS-settings
    // permission check for password, PIN and terminal-backed sessions.
    const result = await relayOp({
      kind: "upsert",
      table: "public_flags",
      rows: [{ key, enabled }],
      onConflict: "key",
    });
    if (!result.ok) throw new Error(result.error ?? "The public page switch could not be saved.");
  } else {
    await commitOps("Saving public flag", [
      { kind: "upsert", table: "public_flags", rows: [{ key, enabled }], onConflict: "key" },
    ]);
  }
  cache = {
    member: key === MEMBER_FLAG ? enabled : cache.member,
    redeem: key === REDEEM_FLAG ? enabled : cache.redeem,
    largeClearanceReady: key === LARGE_CLEARANCE_CLIENTS_READY ? enabled : cache.largeClearanceReady,
    itemLimitsReady: key === ITEM_LIMITS_CLIENTS_READY ? enabled : cache.itemLimitsReady,
    clearanceReady: key === CLEARANCE_CLIENTS_READY ? enabled : cache.clearanceReady,
    itemSaleClientsReady: key === ITEM_SALE_CLIENTS_READY ? enabled : cache.itemSaleClientsReady,
  };
  emit();
}

/** Live view of the switches; loads them once on first mount. */
export function usePublicFlags(): { flags: PublicFlags; ready: boolean } {
  const [flags, setFlags] = useState<PublicFlags>(cache);
  const [ready, setReady] = useState(loaded);
  useEffect(() => {
    let active = true;
    const update = (f: PublicFlags) => { if (active) { setFlags(f); setReady(loaded); } };
    listeners.add(update);
    const reload = () => { void loadPublicFlags().then(update); };
    reload();
    const database = typeof window === "undefined" ? undefined : (window.pos as unknown as {
      database?: { subscribe?: (cb: (state: { connected?: boolean }) => void) => () => void };
    } | undefined)?.database;
    const unsubscribe = database?.subscribe?.(state => { if (state.connected && !loaded) reload(); });
    return () => {
      active = false;
      unsubscribe?.();
      listeners.delete(update);
    };
  }, []);
  return { flags, ready };
}
