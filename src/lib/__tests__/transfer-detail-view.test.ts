import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Transfer } from "@/core/types/pos-types";
import type { StatusHistoryRecord } from "../status-history.server";
import { transferHistoryView, transferReceiptReason } from "../transfer-history-view";
import { LineLedger } from "@/platforms/web/components/pos/TransferWorkspace";

it("describes the original count without claiming a current review outcome", () => {
  const reason = "Physical count differs. Pending quantity review";
  const note = " · Warehouse · Pending quantity review in a separate document";
  const recorded = "Physical count differed. Review opened at receipt.";
  expect(transferReceiptReason(reason)).toBe(recorded);
  expect(transferReceiptReason(reason + note)).toBe(recorded + note);
  for (const other of ["", "Manual note: " + reason, reason + " elsewhere", "Shortage confirmed"]) {
    expect(transferReceiptReason(other)).toBe(other);
  }
});

const view = vi.hoisted(() => ({ branch: "WH" }));
vi.mock("@/lib/pos-store", () => ({
  usePos: () => ({
    currentStore: { id: view.branch },
    state: { products: [{ id: "tea", name: "Tea", stockByStore: { WH: 17, Shop: 25, Other: -3, Empty: 0 } }] },
  }),
  stockAt: (p: {stockByStore: Record<string, number>}, branch: string) => p.stockByStore[branch],
  money: String,
}));
vi.mock("@/lib/use-stock-table-costs", () => ({ useStockTableCosts: () => false }));
vi.mock("@/lib/stock-transfers", () => ({ loadTransfer: vi.fn() }));
vi.mock("@/components/ui/table", () => ({
  Table: ({ children }: { children: ReactNode }) => createElement("table", null, children),
  TableRow: ({ children }: { children: ReactNode }) => createElement("tr", null, children),
  TableHeader: "thead", TableBody: "tbody",
  TableHead: "th", TableCell: "td", TableFooter: "tfoot",
}));

it("renders on-hand at the selected location, preserving zero, negative and unavailable values", () => {
  const line = (productId: string) => {
    const transfer = { kind: "transfer", fromStoreId: "WH", toStoreId: "Shop",
      items: [{ productId, qty: 1 }] } as Transfer;
    const html = renderToStaticMarkup(createElement(LineLedger, { transfer }));
    return html.split("</tbody>")[0].split("</td></tr>")[0].split(">").at(-1);
  };
  view.branch = "WH";
  expect(line("tea")).toBe("17");
  view.branch = "Shop";
  expect(line("tea")).toBe("25");
  view.branch = "Other";
  expect(line("tea")).toBe("-3");
  view.branch = "Empty";
  expect(line("tea")).toBe("0");
  expect(line("missing")).toBe("—");
});

const copy = (branch: string, revision = 1) => ({
  entity_type: "stock_transfer", entity_id: "id", status_kind: "transfer_status",
  previous_status: "approved", new_status: "dispatched", occurred_at: "2026-12-19T00:00:00Z",
  actor_name: "Operator", store_id: branch, branch_id: branch,
  actor_id: "operator", actor_role: "manager", reason: null, terminal_id: null,
  related_entity_type: "branch", related_entity_id: branch === "WH" ? "Shop" : "WH",
  metadata: { from_store_id: "WH", to_store_id: "Shop" },
  client_event_id: `stock_transfer:id:dispatched:${branch}:${revision}`,
} satisfies StatusHistoryRecord);

it("shows a single transition for the paired branch copies without changing either audit row", () => {
  const a = copy("WH"), b = copy("Shop");
  const rows = [a, b];
  expect(transferHistoryView(rows)).toEqual([a]);
  expect(rows).toEqual([a,b]);
  expect(transferHistoryView([b,a])).toEqual([b]);
  expect(transferHistoryView([b])).toEqual([b]);
});
it("preserves independent reports, other revisions, different actors and differing evidence", () => {
  const a = copy("WH"), b = copy("Shop");
  for (const other of [copy("Shop",2), copy("WH"), copy("Other"), { ...b, status_kind: "status" },
    { ...b, actor_name: "Other user" }, { ...b, reason: "Counted" }, { ...b, client_event_id: null }]) {
    expect(transferHistoryView([a,other])).toEqual([a,other]);
  }
});
