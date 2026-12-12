import { useState, type ReactNode } from "react";
import { Button } from "./ui/button";

export type ClearanceTableItem = {
  id: string;
  name: string;
  barcode?: string;
  sku?: string;
  archived?: boolean;
};
type Props<T extends ClearanceTableItem> = {
  label: string;
  items: T[];
  discount?: (item: T) => ReactNode;
  action?: (item: T) => ReactNode;
};

const pageSize = 5;

export function ClearanceItemTable<T extends ClearanceTableItem>({
  label,
  items,
  discount,
  action,
}: Props<T>) {
  const [page, setPage] = useState(0);
  const lastPage = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  const start = current * pageSize;
  const visible = items.slice(start, start + pageSize);
  return (
    <div className="min-w-0 space-y-1">
      <div className="overflow-x-auto rounded border">
        <table aria-label={label} className="w-full table-fixed text-left text-xs">
          <thead className="bg-muted">
            <tr>
              <th scope="col" className="p-1.5">
                Barcode
              </th>
              <th scope="col" className="w-[29%] p-1.5">
                Product name
              </th>
              <th scope="col" className="p-1.5">
                SKU
              </th>
              {discount && (
                <th scope="col" className="w-[4.25rem] p-1.5 text-right">
                  Max %
                </th>
              )}
              {action && (
                <th scope="col" className="w-9">
                  <span className="sr-only">Action</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {visible.map((item) => (
              <tr key={item.id}>
                <td className="break-all p-1.5 tabular-nums">{item.barcode || "—"}</td>
                <td className="break-words p-1.5">
                  {item.name}
                  {item.archived && <span className="block text-muted-foreground">Archived</span>}
                </td>
                <td className="break-all p-1.5">{item.sku || "—"}</td>
                {discount && <td className="p-1 text-right">{discount(item)}</td>}
                {action && <td className="p-0.5 text-center">{action(item)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visible.some((item) => item.archived) && (
        <p className="text-xs text-muted-foreground">
          Adding an archived item keeps it archived. Stock and selling rules stay unchanged.
        </p>
      )}
      {lastPage > 0 && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <span>
            {start + 1}–{Math.min(start + pageSize, items.length)} of {items.length}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            Previous
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={current === lastPage}
            onClick={() => setPage(current + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
