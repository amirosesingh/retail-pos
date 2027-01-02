import { IdentifiedInput } from "@/components/ui/identified-field";
import { useState } from "react";
import { Columns3, LockKeyhole, RotateCcw, Search } from "lucide-react";
import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./dialog";

type Layout = "auto" | "table" | "compact";
type Choice = { column: number; label: string; checked: boolean; fixed: boolean };

export function ColumnPicker({ name, columns, editable, layout, setLayout, onChange, showAll, reset }: {
  name?: string;
  columns: Choice[];
  editable: boolean;
  layout?: Layout;
  setLayout?: (layout: Layout) => void;
  onChange: (column: number, checked: boolean) => void;
  showAll: () => void;
  reset?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const visible = columns.filter(option => option.checked).length;
  const matches = columns.filter(option => option.label.toLowerCase().includes(query.trim().toLowerCase()));
  const title = layout ? "View" : "Columns";
  return <Dialog open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(""); }}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm" type="button" aria-label={title} data-view-trigger="" title={name ? title + " · " + name : undefined}>
        <Columns3 className="size-4" aria-hidden /> <span data-view-label="">{title}</span>
        <span data-view-count="" aria-hidden className="rounded-md bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{visible}/{columns.length}</span>
      </Button>
    </DialogTrigger>
    <DialogContent className="flex max-h-[min(85dvh,40rem)] flex-col gap-4 overflow-hidden rounded-2xl p-5 sm:max-w-lg">
      <DialogHeader className="pr-7 text-left">
        <DialogTitle>Visible columns</DialogTitle>
        <DialogDescription>{name ? name + " · " : ""}{visible} of {columns.length} shown{!editable && " · Read only"}</DialogDescription>
      </DialogHeader>
      {layout && <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Layout">
        {([["table", "Table"], ["compact", "Compact"], ["auto", "Cards on mobile"]] as const).map(([value, label]) =>
          <button key={value} type="button" aria-pressed={value === layout} onClick={() => setLayout?.(value)}
            className="min-h-10 rounded-lg px-1 text-xs font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-sm">{label}</button>)}
      </div>}
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border bg-background px-3 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <IdentifiedInput type="search" value={query} aria-label="Find a column" placeholder="Find a column" onChange={event => setQuery(event.target.value)}
            className="h-10 w-full min-w-0 bg-transparent text-sm outline-none" />
        </label>
        <Button variant="ghost" size="sm" type="button" className="text-primary" disabled={!editable || visible === columns.length} onClick={showAll}>Show all</Button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain rounded-xl border">
        {matches.map(({ column, label, fixed, checked }) => <label key={column}
          className="flex min-h-11 cursor-pointer items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-muted/50 has-disabled:cursor-default">
          <Checkbox aria-label={label} disabled={!editable || fixed} checked={checked}
            onCheckedChange={next => onChange(column, next === true)} />
          <span className="min-w-0 flex-1 break-words">{label}</span>
          {fixed && <LockKeyhole aria-label="Always shown" className="size-3.5 text-muted-foreground" />}
        </label>)}
        {!matches.length && <p className="p-5 text-center text-sm text-muted-foreground" role="status">No matching columns</p>}
      </div>
      <div className="flex items-center justify-between gap-2">
        {reset && <Button type="button" size="sm" variant="ghost" disabled={!editable && !layout} onClick={reset}>
          <RotateCcw className="size-4" />Reset view</Button>}
        <Button className="ml-auto" type="button" onClick={() => setOpen(false)}>Done</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
