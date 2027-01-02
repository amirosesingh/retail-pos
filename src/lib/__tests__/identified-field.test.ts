// @vitest-environment happy-dom
import { act, createElement as h, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { IdentifiedInput, IdentifiedSelect } from "@/components/ui/identified-field";
import { PresetNumber } from "@/components/ui/preset-number";

it("supplies unique, stable native IDs without adding submitted names", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const ref = createRef<HTMLInputElement>();
  const onChange = vi.fn();
  const draw = (label: string) => h("form", null,
    h("label", { htmlFor: "named-qty" }, "Quantity"),
    h(IdentifiedInput, { ref, id: "named-qty", name: "quantity", defaultValue: "2" }),
    h(IdentifiedInput, { "aria-label": label, defaultValue: "search" }),
    h(IdentifiedInput, { "aria-label": label, defaultValue: "other" }),
    h(IdentifiedInput, { type: "file", "aria-label": "Upload" }),
    h(IdentifiedSelect, { "aria-label": "Method", defaultValue: "cash", onChange },
      h("option", { value: "cash" }, "Cash"), h("option", { value: "card" }, "Card")),
  );
  await act(async () => root.render(draw("Find product")));
  const form = host.querySelector("form")!;
  const fields = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")];
  const ids = fields.map(field => field.id);
  expect(ids.every(Boolean)).toBe(true);
  expect(new Set(ids).size).toBe(fields.length);
  expect(ref.current).toBe(fields[0]);
  expect(fields[0].id).toBe("named-qty");
  expect([...new FormData(form)]).toEqual([["quantity", "2"]]);
  expect(form.querySelector("label")?.htmlFor).toBe(ref.current?.id);
  await act(async () => root.render(draw("Search all items")));
  expect([...form.querySelectorAll("input,select")].map(field => field.id)).toEqual(ids);
  const select = form.querySelector("select")!;
  await act(async () => { select.value = "card"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(onChange).toHaveBeenCalledOnce();
  expect(select.value).toBe("card");
});


it("keeps shared preset-number controls identified while preserving choice and custom behavior", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const onChange = vi.fn();
  const draw = (value: number) => h(PresetNumber, { value, onChange, label: "Example preset",
    options: [{ value: 2, label: "Two" }, { value: 4, label: "Four" }], min: 1, max: 10 });
  await act(async () => root.render(draw(2)));
  const select = host.querySelector("select")!;
  const id = select.id;
  expect(id).toBeTruthy();
  expect(select.value).toBe("2");
  await act(async () => { select.value = "4"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(onChange).toHaveBeenCalledWith(4);
  await act(async () => root.render(draw(4)));
  expect(select.id).toBe(id);
  await act(async () => { select.value = "custom"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  const input = host.querySelector("input")!;
  expect(input.id).toBeTruthy();
  expect(input.id).not.toBe(id);
  expect(input.value).toBe("4");
});
