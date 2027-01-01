// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

const key = (name: string) => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
    key: name, bubbles: true, cancelable: true,
  }));
};

async function openSelect(onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const changed = vi.fn();
  await act(async () => {
    root.render(h(Select, { defaultValue: "a", onValueChange: changed },
      h(SelectTrigger, null, h(SelectValue)),
      h(SelectContent, { onKeyDown },
        h(SelectItem, { value: "a" }, "Alpha"),
        h(SelectItem, { value: "b", disabled: true }, "Blocked"),
        h(SelectGroup, null,
          h(SelectItem, { value: "c" }, "Charlie"),
          h(SelectItem, { value: "d" }, "Delta")))));
  });
  const trigger = host.querySelector<HTMLElement>('[role="combobox"]')!;
  trigger.focus();
  await act(async () => key("Enter"));
  expect(document.activeElement?.textContent).toBe("Alpha");
  return changed;
}

it("commits the next enabled option when Enter immediately follows ArrowDown", async () => {
  const changed = await openSelect();
  // No timer tick between navigation and confirmation.
  await act(async () => { key("ArrowDown"); key("Enter"); });
  expect(changed.mock.calls).toEqual([["c"]]);
});

it.each([
  { keys: ["ArrowDown", "ArrowDown", "ArrowDown", "Enter"], value: "d" },
  { keys: ["End", "ArrowUp", " "], value: "c" },
  { keys: ["ArrowUp", "Enter"], value: null },
  { keys: ["End", "Home", "Enter"], value: null },
  { keys: ["ArrowDown", "Escape"], value: null },
])("respects boundaries and selection for $keys", async ({ keys, value }) => {
  const changed = await openSelect();
  await act(async () => { keys.forEach(key); });
  expect(changed.mock.calls).toEqual(value === null ? [] : [[value]]);
  expect(document.querySelector('[role="listbox"]')).toBeNull();
});

it("respects navigation cancelled by the caller", async () => {
  const changed = await openSelect(event => {
    if (event.key === "ArrowDown") event.preventDefault();
  });
  await act(async () => { key("ArrowDown"); key("Enter"); });
  expect(changed).not.toHaveBeenCalled();
});
