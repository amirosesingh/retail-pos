import type { Store } from "@/core/types/pos-types";
import { sameBranchId } from "./branch-id";
import { activeLocations } from "./locations";

export type CatalogueLocation = Pick<Store, "id" | "name"> & Partial<Pick<Store, "code">>;

export function catalogueCountLocations(stores: Store[], fixedLocation: string, canSwitch: boolean): CatalogueLocation[] {
  return activeLocations(stores)
    .filter(store => canSwitch || sameBranchId(store.id, fixedLocation))
    .sort((left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code));
}
