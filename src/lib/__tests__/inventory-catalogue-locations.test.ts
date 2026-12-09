import type { Store } from "@/core/types/pos-types";
import { expect, it } from "vitest";
import { catalogueCountLocations } from "../inventory-catalogue-locations";

const location = (id: string, name: string, active = true): Store => ({
  id, name, active, code: id, address: "", phone: "",
});

it("lists each active branch and warehouse from the location directory as it grows", () => {
  const stores = [location("A", "Shop A"), location("wh", "Main warehouse"), location("X", "Retired", false)];
  expect(catalogueCountLocations(stores, "A", true).map(row => row.id)).toEqual(["wh", "A"]);
  const added = [...stores, location("B", "Shop B")];
  expect(catalogueCountLocations(added, "A", true).map(row => row.id)).toEqual(["wh", "A", "B"]);
  expect(catalogueCountLocations(added, "A", false).map(row => row.id)).toEqual(["A"]);
  expect(catalogueCountLocations(added, "X", false)).toEqual([]);
});
