import { useState } from "react";
import { ArrowDown, ArrowUp, Bookmark, Check, ChevronDown, Search, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemedSelect } from "./ThemedSelect";
import {
  defaultFilters,
  promoOptions,
  rangeLabels,
  rangeKeys,
  stockOptions,
  type InventoryFilters,
  type InventorySort,
} from "@/lib/inventory-filters";

type Named = { name: string; filters: InventoryFilters };
type Choice = { id: string; name: string };
const options = (map: Record<string, string>) =>
  Object.entries(map).map(([value, label]) => ({ value, label }));

export function InventoryColumnSearch({
  field,
  labels,
  terms,
  sort,
  apply,
  sortBy,
  close,
}: {
  field: string;
  labels: string[];
  terms: Record<string, string>;
  sort: InventorySort | null;
  apply: (terms: Record<string, string>) => void;
  sortBy: (sort: InventorySort | null) => void;
  close: () => void;
}) {
  const [name, setName] = useState(field);
  const [text, setText] = useState(terms[field] ?? "");
  const label = labels.includes(name) ? name : labels[0];
  if (!label) return null;
  function submit(value: string) {
    if (!labels.includes(name)) return;
    const next = { ...terms };
    if (value.trim()) next[name] = value.trim();
    else delete next[name];
    apply(next);
    close();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Search a column</DialogTitle>
          <DialogDescription>
            Search all matching pages. Other filters stay in place.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(text);
          }}
        >
          <ThemedSelect
            contentClassName="inventory-nested-select"
            ariaLabel="Column to search"
            value={label}
            options={labels.map((value) => ({ value, label: value }))}
            onChange={(next) => {
              setName(next);
              setText(terms[next] ?? "");
            }}
          />
          <Input
            autoFocus
            type="search"
            aria-label={`Search ${label} values`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              label.startsWith("Stock ·") ? "Exact quantity or status" : `Search ${label}`
            }
          />
          <div className="flex flex-wrap items-center gap-2">
            {(["asc", "desc"] as const).map((direction) => {
              const Icon = direction === "asc" ? ArrowUp : ArrowDown;
              const current = sort?.label === label && sort.direction === direction;
              return (
                <Button
                  key={direction}
                  type="button"
                  size="sm"
                  aria-pressed={current}
                  variant={current ? "secondary" : "outline"}
                  onClick={() => {
                    sortBy(current ? null : { label, direction });
                    close();
                  }}
                >
                  <Icon className="size-4" />
                  {direction === "asc" ? "Ascending" : "Descending"}
                </Button>
              );
            })}
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => submit("")}>
              Clear column
            </Button>
            <Button type="submit">
              <Search className="size-4" />
              Search
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function InventoryFilterPanel({
  value,
  apply,
  open,
  changeOpen,
  permitted,
  locations,
  choices,
}: {
  value: InventoryFilters;
  apply: (v: InventoryFilters) => void;
  open: boolean;
  changeOpen: (v: boolean) => void;
  permitted: readonly string[];
  locations: Choice[];
  choices: Record<"categories" | "groups" | "subs", string[]>;
}) {
  const [saved, setSaved] = useState<Named[]>([]);
  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetContent
        side="right"
        className="inventory-filter-panel flex w-full max-w-full flex-col overflow-hidden p-0 sm:max-w-md"
      >
        <SheetHeader className="border-b px-5 py-4 pr-12 text-left">
          <SheetTitle>Filters</SheetTitle>
          <SheetDescription>Match all selected conditions in this branch.</SheetDescription>
        </SheetHeader>
        {open && (
          <FilterForm
            {...{ value, choices, locations, permitted, saved, setSaved }}
            apply={(next) => {
              apply(next);
              changeOpen(false);
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function FilterForm({
  value,
  choices,
  locations,
  permitted,
  saved,
  setSaved,
  apply,
}: {
  value: InventoryFilters;
  choices: Record<"categories" | "groups" | "subs", string[]>;
  locations: Choice[];
  permitted: readonly string[];
  saved: Named[];
  setSaved: (entries: Named[]) => void;
  apply: (f: InventoryFilters) => void;
}) {
  const [f, set] = useState(value);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  function submit(save = false) {
    const invalid = rangeKeys.find((key) => {
      const [min, max] = f.bounds[key];
      return (
        (min && !Number.isFinite(Number(min))) ||
        (max && !Number.isFinite(Number(max))) ||
        (min && max && Number(min) > Number(max))
      );
    });
    if (invalid) return setError(`Check the minimum and maximum for ${rangeLabels[invalid]}.`);
    if (save) {
      if (!name.trim()) return setError("Enter a filter name to save it for this visit.");
      if (saved.some((entry) => entry.name === name.trim()))
        return setError("Choose a different filter name.");
      setSaved([...saved, { name: name.trim(), filters: f }]);
    }
    apply(f);
  }
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4">
        {!!saved.length && (
          <div className="flex flex-wrap gap-1">
            {saved.map((s) => (
              <div key={s.name} className="flex items-center rounded-lg bg-primary/10">
                <Button variant="ghost" size="sm" type="button" onClick={() => apply(s.filters)}>
                  <Bookmark className="size-4" />
                  {s.name}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  aria-label={`Remove ${s.name}`}
                  onClick={() => setSaved(saved.filter((x) => x !== s))}
                >
                  <X className="size-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="grid min-w-0 grid-cols-2 gap-3">
          <div className="min-w-0 space-y-1">
            <Label>Stock</Label>
            <ThemedSelect
              contentClassName="inventory-nested-select"
              ariaLabel="Stock status"
              value={f.stock}
              options={options(stockOptions)}
              onChange={(stock) => set({ ...f, stock: stock as InventoryFilters["stock"] })}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label>Promotion</Label>
            <ThemedSelect
              contentClassName="inventory-nested-select"
              ariaLabel="Promotion"
              value={f.promotion}
              options={options(promoOptions)}
              onChange={(promotion) =>
                set({ ...f, promotion: promotion as InventoryFilters["promotion"] })
              }
            />
          </div>
        </div>
        <Input
          aria-label="SKU or barcode"
          placeholder="SKU or barcode"
          value={f.sku}
          onChange={(e) => set({ ...f, sku: e.target.value })}
        />
        {(["categories", "groups", "subs"] as const).map((key, index) => (
          <details key={key} className="rounded-xl border bg-card">
            <summary className="flex cursor-pointer items-center justify-between p-3 text-sm font-medium">
              {["Category", "Group", "Sub-category"][index]} {f[key].length || ""}
              <ChevronDown className="size-4" />
            </summary>
            <div className="grid max-h-48 gap-1 overflow-auto px-3 pb-2 sm:grid-cols-2">
              {choices[key].map((item) => (
                <label className="flex min-h-10 items-center gap-2 break-words text-sm" key={item}>
                  <Checkbox
                    checked={f[key].includes(item)}
                    onCheckedChange={(on) =>
                      set({
                        ...f,
                        [key]: on ? [...f[key], item] : f[key].filter((x) => x !== item),
                      })
                    }
                  />
                  {item}
                </label>
              ))}
              {!choices[key].length && (
                <p className="text-sm text-muted-foreground">No entries at this branch.</p>
              )}
            </div>
          </details>
        ))}
        {permitted.includes("Other stores") && !!locations.length && (
          <ThemedSelect
            contentClassName="inventory-nested-select"
            ariaLabel="Other branches and warehouses"
            value={f.location || "all"}
            options={[
              { value: "all", label: "All locations" },
              { value: "any", label: "Available elsewhere" },
              ...locations.map((l) => ({ value: l.id, label: l.name })),
            ]}
            onChange={(location) => set({ ...f, location: location === "all" ? "" : location })}
          />
        )}
        <div className="grid grid-cols-[1.3fr_1fr_1fr] items-center gap-2 text-xs text-muted-foreground">
          <span>Range</span>
          <span>Minimum</span>
          <span>Maximum</span>
        </div>
        {rangeKeys
          .filter((k) =>
            k === "quantity"
              ? permitted.includes("Stock ·")
              : permitted.includes(
                  {
                    price: "Price",
                    cost: "Purchase Cost",
                    margin: "Margin",
                    profit: "Profit / unit",
                  }[k],
                ),
          )
          .map((key) => (
            <div key={key} className="grid grid-cols-[1.3fr_1fr_1fr] items-center gap-2 text-sm">
              {rangeLabels[key]}
              {([0, 1] as const).map((idx) => (
                <Input
                  key={idx}
                  type="number"
                  step="any"
                  placeholder="Any"
                  aria-label={`${rangeLabels[key]} ${idx ? "maximum" : "minimum"}`}
                  value={f.bounds[key][idx]}
                  onChange={(e) => {
                    const pair: [string, string] = [...f.bounds[key]];
                    pair[idx] = e.target.value;
                    set({ ...f, bounds: { ...f.bounds, [key]: pair } });
                  }}
                />
              ))}
            </div>
          ))}
        {permitted.includes("Purchase Cost") && (
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <Checkbox checked={f.review} onCheckedChange={(v) => set({ ...f, review: !!v })} />
            Missing or zero cost only
          </label>
        )}
        <Label htmlFor="filter-name">Save for this visit</Label>
        <Input
          id="filter-name"
          placeholder="Filter name"
          maxLength={32}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-1 border-t p-3">
        <Button type="button" size="sm" variant="ghost" onClick={() => apply(defaultFilters())}>
          Clear filters
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => submit(true)}>
          Save filter
        </Button>
        <Button type="submit" size="sm">
          <Check className="size-4" />
          Apply
        </Button>
      </div>
    </form>
  );
}
