import { createContext, useContext } from "react";
import { allFields, changeCondition, emptySearch } from "./list-search";

// Only the pending text and caret travel from preview to editor. No products,
// grants or credentials. Changing route, operator, database or shop drops it.
export function createSearchHandoff(scope: string) {
  let value = "";
  let selection: [number, number] | null = null;
  return {
    scope,
    capture(input: HTMLInputElement, focused: boolean) {
      value = input.value;
      selection = focused ? [input.selectionStart ?? value.length, input.selectionEnd ?? value.length] : null;
    },
    read: () => value,
    finish(input: HTMLInputElement | null) {
      if (input && selection && document.activeElement === document.body) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(...selection);
      }
      value = "";
      selection = null;
    },
  };
}

export function productQuery(value: string) {
  return value ? changeCondition(emptySearch(), allFields, { op: "contains", value, end: "" }) : emptySearch();
}

export const Handoff = createContext<ReturnType<typeof createSearchHandoff> | null>(null);

export const useInventoryHandoff = () => useContext(Handoff);
