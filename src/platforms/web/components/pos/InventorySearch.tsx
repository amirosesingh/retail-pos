import { useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Plus, Search, X } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import type { InventorySort } from "@/lib/inventory-filters";
import {
  activeCondition,
  activeTerms,
  allFields,
  changeCondition,
  comparisons,
  describeCondition,
  initialCondition,
  numericField,
  operations,
  searchError,
  withoutValue,
  type Condition,
  type SearchState,
} from "@/lib/list-search";
import "./list-search.css";

type Editor = {
  name?:string;
  field: string;
  state: SearchState;
  apply: (next: SearchState) => void;
};
type SearchProps = Editor & {
  labels: string[];
  setField: (label: string) => void;
  sortable: string[];
  sort: InventorySort | null;
  sortBy: (value: InventorySort | null) => void;
  input: RefObject<HTMLInputElement | null>;
};
const choices = {
  auto: "Matches",
  contains: "Contains",
  eq: "=",
  exact: "Equals",
  lt: "<",
  gt: ">",
  between: "Between",
  starts: "Starts",
  ends: "Ends",
  excludes: "Excludes",
  empty: "Empty",
  zero: "Zero",
  negative: "Negative",
};
function Inputs({
  field,
  state,
  apply,
  input,
  name,
  done,
}: { input: RefObject<HTMLInputElement | null>; done?: () => void } & Editor) {
  const condition = state.terms[field] ?? initialCondition(field);
  const { op, value, end } = condition;
  const set = (q: Condition) => apply(changeCondition(state, field, q));
  const global = field === allFields;
  const invalid = searchError(condition);
  const placeholder = global
    ? name ? "Search "+name.toLowerCase()+"…" : "Search or scan…"
    : op === "between"
      ? "Min"
      : field === "Barcode"
        ? "Scan or type…"
        : numericField(field)
          ? "Value…"
          : field === "Product"
            ? "Product name…"
            : "Search…";
  return (
    <div className="inv-search-values">
      {!global && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inv-search-op"
              aria-label={`Comparison for ${field}`}
              title={comparisons[op]}
            >
              {choices[op]}
              <ChevronDown aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={(event) => event.preventDefault()}>
            {operations(field).map((next) => (
              <DropdownMenuItem
                key={next}
                onSelect={() => {
                  set({
                    op: next,
                    value: withoutValue(next) ? "" : value,
                    end: next === "between" ? end : "",
                  });
                  requestAnimationFrame(() => input.current?.focus());
                }}
              >
                {comparisons[next]}
                {next === op && <Check className="ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {withoutValue(op) ? (
        <span className="inv-no-value">{comparisons[op]}</span>
      ) : (
        <>
          <input
            ref={input}
            type="search"
            autoComplete="off"
            spellCheck={false}
            inputMode={numericField(field) && op !== "auto" ? "decimal" : "text"}
            aria-label={global ? name ? "Search "+name.toLowerCase() : "Search products" : `Search ${field} values`}
            aria-invalid={!!invalid}
            placeholder={placeholder}
            value={value}
            onChange={(e) => set({ ...condition, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (op === "between" && !end)
                  e.currentTarget.parentElement
                    ?.querySelector<HTMLInputElement>("[data-maximum]")
                    ?.focus();
                else if (!invalid) {
                  e.currentTarget.select();
                  done?.();
                }
              }
            }}
          />
          {op === "between" && (
            <>
              <span aria-hidden>–</span>
              <input
                data-maximum
                type="search"
                inputMode="decimal"
                aria-label={`Maximum ${field}`}
                placeholder="Max"
                aria-invalid={!!invalid}
                value={end}
                onChange={(e) => set({ ...condition, end: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !invalid) {
                    e.preventDefault();
                    done?.();
                  }
                }}
              />
            </>
          )}
        </>
      )}
      {activeCondition(condition) && (
        <button
          type="button"
          className="inv-remove"
          aria-label={`Reset ${field}`}
          onClick={() => {
            apply(changeCondition(state, field, null));
            input.current?.focus();
          }}
        >
          <X />
        </button>
      )}
    </div>
  );
}

export function InventorySearchBar({
  name,
  labels,
  field,
  setField,
  state,
  apply,
  sort,
  sortBy,
  sortable,
  input,
}: SearchProps) {
  const [picker, open] = useState(false);
  const refocus = useRef(false);
  const active = activeTerms(state);
  const choose = (name: string) => {
    refocus.current = true;
    setField(name);
    // Focus as soon as the picker closes. Waiting for its exit animation
    // steals focus from a comparison menu opened immediately afterwards.
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  };
  return (
    <div
      role="search"
      aria-label={(name??"Inventory")+" search"}
      className="inv-search"
      data-specific={field !== allFields}
    >
      <DropdownMenu open={picker} onOpenChange={open} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inv-search-field"
            aria-label={`Search in ${field}`}
            title="Choose a search column"
          >
            <Search />
            <span>{field}</span>
            <ChevronDown />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="inv-search-picker"
          align="start"
          onCloseAutoFocus={(e) => {
            if (refocus.current) {
              e.preventDefault();
              refocus.current = false;
            }
          }}
        >
          <DropdownMenuLabel>Search in</DropdownMenuLabel>
          {[allFields, ...labels].map((name) => (
            <DropdownMenuItem key={name} aria-label={name} onSelect={() => choose(name)}>
              {name}
              {active.some(([id]) => id === name) && (
                <span className="ml-auto size-1.5 rounded-full bg-primary" aria-label="Filtered" />
              )}
              {name === field && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          {sortable.includes(field) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Sort by {field}</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => sortBy({ label: field, direction: "asc" })}>
                <ArrowUp />
                Ascending
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => sortBy({ label: field, direction: "desc" })}>
                <ArrowDown />
                Descending
              </DropdownMenuItem>
              {sort?.label === field && (
                <DropdownMenuItem onSelect={() => sortBy(null)}>Clear sorting</DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Inputs {...{ input, field, state, apply, name }} />
      {active.length > 0 && (
        <button
          type="button"
          className="inv-add-condition"
          aria-label="Add condition"
          title="Add condition"
          onClick={() => open(true)}
        >
          <Plus />
          <span>Add condition</span>
        </button>
      )}
    </div>
  );
}

export function InventoryHeaderSearch({
  field,
  state,
  apply,
  sort,
  sortBy,
}: Editor & Pick<SearchProps, "sort" | "sortBy">) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const q = state.terms[field];
  const active = !!q && activeCondition(q);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inv-column-lens"
          aria-label={`Search ${field} column`}
          title={`Search ${field} column`}
          aria-pressed={active}
        >
          <Search aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="inv-column-popup"
        aria-label={`Filter ${field}`}
        align="end"
        collisionPadding={10}
        onOpenAutoFocus={(e) => {
          if (input.current) {
            e.preventDefault();
            input.current.focus();
            input.current.select();
          }
        }}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <b className="text-sm font-medium">{field}</b>
          <div className="flex">
            {(["asc", "desc"] as const).map((dir) => {
              const Icon = dir === "asc" ? ArrowUp : ArrowDown;
              const sorted = sort?.label === field && sort.direction === dir;
              return (
                <Button
                  key={dir}
                  size="icon"
                  className="size-8"
                  variant={sorted ? "secondary" : "ghost"}
                  aria-label={dir === "asc" ? "Ascending" : "Descending"}
                  aria-pressed={sorted}
                  onClick={() => sortBy(sorted ? null : { label: field, direction: dir })}
                >
                  <Icon />
                </Button>
              );
            })}
          </div>
        </div>
        <Inputs {...{ field, state, apply, input }} done={() => setOpen(false)} />
        {q && searchError(q) && <p className="mt-1 text-xs text-destructive">{searchError(q)}</p>}
        <div className="mt-2 flex justify-between">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              apply(changeCondition(state, field, null));
              setOpen(false);
            }}
          >
            Clear column
          </Button>
          <Button size="sm" disabled={!!q && !!searchError(q)} onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function InventorySearchChips({
  state,
  apply,
  setField,
  input,
}: Pick<SearchProps, "state" | "apply" | "setField" | "input">) {
  const active = activeTerms(state);
  return (
    <>
      {active.length > 1 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" aria-label="Match conditions">
              {state.mode === "all" ? "Match all" : "Match any"}
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => apply({ ...state, mode: "all" })}>
              Match all
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => apply({ ...state, mode: "any" })}>
              Match any
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {active.map(([label, q]) => (
        <span className="inv-condition" key={label} data-error={!!searchError(q)}>
          <button
            type="button"
            onClick={() => {
              setField(label);
              requestAnimationFrame(() => {
                input.current?.focus();
                input.current?.select();
              });
            }}
          >
            {label} · {describeCondition(q)}
          </button>
          <button
            type="button"
            aria-label={`Clear ${label} column`}
            onClick={() => apply(changeCondition(state, label, null))}
          >
            <X />
          </button>
        </span>
      ))}
    </>
  );
}
