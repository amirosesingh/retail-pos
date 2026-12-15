import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import {
  activeTerms,
  allFields,
  allowedSearch,
  emptySearch,
  filterList,
  searchError,
  type ListColumns,
  type SearchState,
} from "@/lib/list-search";
import { InventorySearchBar, InventorySearchChips } from "./InventorySearch";
import { Button } from "@/components/ui/button";

type Options = {
  scope: string;
  collapsible?: boolean;
  name: string;
  hint?: string;
  onChange?: () => void;
  onEnter?: () => void;
  exactFields?: string[];
  exactInGlobal?: string[];
};

export function useListSearch<T>(rows: T[], columns: ListColumns<T>, options: Options) {
  const labels = Object.keys(columns);
  const collapsible = options.collapsible === true;
  const scope = JSON.stringify([options.scope, labels, collapsible && rows.length === 0]);
  const controlsId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(() => ({
    scope,
    field: allFields,
    state: emptySearch(),
    expanded: false,
  }));
  const current =
    draft.scope === scope
      ? draft
      : { scope, field: allFields, state: emptySearch(), expanded: false };
  if (draft.scope !== scope) setDraft(current);
  const { field } = current;
  const state = allowedSearch(current.state, labels);
  const setField = (field: string) => setDraft((prev) => ({ ...prev, field }));
  const apply = (next: SearchState) => {
    options.onChange?.();
    setDraft((prev) => ({ ...prev, state: next }));
  };
  const reset = (text = "") => {
    options.onChange?.();
    const next = emptySearch();
    if (text) next.terms[allFields] = { op: "contains", value: text, end: "" };
    setDraft({ scope, field: allFields, state: next, expanded: current.expanded });
  };
  const active = activeTerms(state);
  const issue = active.find(([, q]) => searchError(q));
  const results = filterList(rows, columns, state, options.exactInGlobal);
  const shared = { state, apply, input, setField };
  const term = state.terms[field];
  const exact =
    term &&
    active.length === 1 &&
    (field === allFields || options.exactFields?.includes(field)) &&
    ["contains", "exact"].includes(term.op)
      ? term.value.trim()
      : "";
  const enter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (
      e.key === "Enter" &&
      e.target === input.current &&
      !e.nativeEvent.isComposing &&
      exact &&
      options.onEnter
    ) {
      e.preventDefault();
      e.stopPropagation();
      options.onEnter();
    }
  };
  const close = () => {
    reset();
    setDraft((prev) => ({ ...prev, expanded: false }));
    trigger.current?.focus();
  };
  const toggle =
    collapsible && rows.length > 0 ? (
      <Button
        type="button"
        ref={trigger}
        size="icon"
        variant="outline"
        className="size-10 shrink-0 rounded-xl"
        aria-expanded={current.expanded}
        aria-controls={current.expanded ? controlsId : undefined}
        aria-label={
          current.expanded
            ? "Close and clear " + options.name.toLowerCase() + " search"
            : "Search " + options.name.toLowerCase()
        }
        title={current.expanded ? "Close and clear search" : "Search " + options.name.toLowerCase()}
        onClick={() => {
          if (current.expanded) return close();
          setDraft((prev) => ({ ...prev, expanded: true }));
          requestAnimationFrame(() => input.current?.focus());
        }}
      >
        {current.expanded ? <X aria-hidden /> : <Search aria-hidden />}
      </Button>
    ) : null;
  const controls = (!collapsible || current.expanded) && (
    <div
      id={controlsId}
      className="list-search min-w-0 flex-1 space-y-2"
      onKeyDownCapture={enter}
      onKeyDown={(e) => {
        if (
          collapsible &&
          e.key === "Escape" &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          e.target === input.current
        ) {
          e.preventDefault();
          close();
        }
      }}
    >
      <InventorySearchBar
        {...shared}
        field={field}
        labels={labels}
        sort={null}
        sortable={[]}
        sortBy={() => {}}
        name={options.name}
      />
      {!!active.length && (
        <div className="flex flex-wrap items-center gap-1.5">
          <InventorySearchChips {...shared} />
          <Button size="sm" variant="ghost" type="button" onClick={() => reset()}>
            Clear all
          </Button>
          <span className="text-xs text-muted-foreground" role="status">
            {results.length.toLocaleString()} of {rows.length.toLocaleString()}{" "}
            {options.hint ?? "shown"}
          </span>
        </div>
      )}
      {issue && (
        <p role="alert" className="text-sm text-destructive">
          {issue[0]} · {searchError(issue[1])}
        </p>
      )}
    </div>
  );
  const lens = (label: string) =>
    labels.includes(label) ? (
      <button
        type="button"
        className="inv-column-lens"
        aria-label={`Search ${label} column`}
        title={`Search ${label} column`}
        aria-pressed={active.some(([id]) => id === label)}
        onClick={() => {
          setField(label);
          requestAnimationFrame(() => {
            input.current?.focus();
            input.current?.select();
          });
        }}
      >
        <Search aria-hidden />
      </button>
    ) : null;
  return {
    results,
    controls,
    toggle,
    lens,
    exact,
    reset,
    active: active.length > 0,
    key: JSON.stringify([scope, state]),
  };
}
