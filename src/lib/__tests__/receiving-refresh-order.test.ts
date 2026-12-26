import { it, expect } from "vitest";
import { createReceivingRefresh } from "../receiving-refresh";

type Row = { id: string; stock: number; price: number };
const shoe = { id: "shoe", stock: 2, price: 95 };
const bag = { id: "bag", stock: 0, price: 100 };

it.each([true, false])("the latest delivery wins in either response order, older first %s", olderFirst => {
  let current = [shoe, bag];
  const begin = createReceivingRefresh<Row>();
  const first = begin(current, ["shoe", "bag"]);
  const next = begin(current, ["shoe"]);
  const applyFirst = () => { current = first(current, [{ ...shoe, stock: 5 }, { ...bag, stock: 7 }]); };
  const applyNext = () => { current = next(current, [{ ...shoe, stock: 12 }]); };
  if (olderFirst) { applyFirst(); applyNext(); }
  else { applyNext(); applyFirst(); }
  expect(current).toEqual([{ ...shoe, stock: 12 }, { ...bag, stock: 7 }]);
});

it("never replaces a newer edit, resurrects a deleted row or installs unrelated data", () => {
  const begin = createReceivingRefresh<Row>();
  const apply = begin([shoe, bag], ["shoe"]);
  const edited = { ...shoe, price: 88 };
  const newBag = { ...bag, stock: 5 };
  expect(apply([edited,bag], [shoe, newBag])).toEqual([edited,bag]);
  expect(apply([bag], [shoe])).toEqual([bag]);
  expect(apply([shoe,bag], [newBag])).toEqual([shoe,bag]);
});

it("rejects outdated work when a later read failed and keeps the last confirmed product", () => {
  const begin = createReceivingRefresh<Row>();
  const first = begin([shoe], ["shoe"]);
  begin([shoe], ["shoe"]);
  expect(first([shoe], [{ ...shoe, stock: 5 }])).toEqual([shoe]);
});
