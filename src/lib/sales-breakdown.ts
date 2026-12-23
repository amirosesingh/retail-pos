import { profitLineRevenues, profitRevenue, saleLineRevenues, saleNetRevenue } from "@/core/pricing/profit";
import { methodLabel, r2, type Product, type Sale } from "@/core/types/pos-types";
import { canonicalBranchId } from "./branch-id";
import { receivedAmount, recordedTenders, retainedTenders } from "./daily-payment-summary";
import { completedReportBills } from "./report-display";
import { posDayKey } from "./time-zone";

const periodColumns = ["Bills", "Units", "Sales", "Average bill", "Discounts", "Tax"];
export const breakdowns = {
  hour: { title: "Sales by hour", columns: ["Hour", ...periodColumns], money: [3, 4, 5, 6],
    note: "Groups completed bills by local hour across the selected dates." },
  weekday: { title: "Sales by weekday", columns: ["Weekday", ...periodColumns], money: [3, 4, 5, 6],
    note: "Combines the same weekday across the selected dates." },
  category: { title: "Sales by category", columns: ["Category", "Bills", "Units", "Revenue ex tax"], money: [3],
    note: "Uses current categories and final revenue after discounts and receipt rounding, excluding tax. A bill can appear in several categories." },
  method: { title: "Payments by machine", columns: ["Method", "Bank / machine", "Bills", "Amount received"], money: [3],
    note: "Splits each bill by recorded method and machine. Cash excludes change. A split bill can appear in several groups." },
  discounts: { title: "Discounts by cashier", columns: ["Cashier", "Bills", "Discounted bills", "Discounts", "Sales"], money: [3, 4],
    note: "Uses the recorded bill discount once, including any coupon already applied." },
};
export type Breakdown = keyof typeof breakdowns;
export const breakdownId = (key: Breakdown) => "routes/reports.sales." + key + "#1";

const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
type Bucket = { label: string; bank: string; rank: number; bills: number; units: number; amount: number; discounts: number; discounted: number; tax: number };
type Scope = { branches: string[]; from: string; to: string; zone: string };

/** Derive report rows only from the authorized sales already read for this view. */
export function salesBreakdown(kind: Breakdown, sales: Sale[], products: Product[], scope: Scope) {
  const allowed = new Set(scope.branches.map(canonicalBranchId).filter(Boolean));
  const included = completedReportBills(sales.filter(sale => {
    if (!allowed.has(canonicalBranchId(sale.storeId))) return false;
    const day = posDayKey(sale.createdAt, scope.zone);
    return day && scope.from <= day && day <= scope.to;
  }));
  const categories = new Map(kind === "category" ? products.map(p => [p.id, p.category] as const) : []);
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: scope.zone, hour: "2-digit", hourCycle: "h23" });
  const groups = new Map<string, Bucket>();
  let incomplete = 0;
  for (const sale of included) {
    const used = new Set<string>();
    const bucket = (label: string, bank = "", rank = 0) => {
      const key = JSON.stringify([label, bank]);
      let b = groups.get(key);
      if (!b) {
        b = { label, bank, rank, bills: 0, units: 0, amount: 0, discounts: 0, discounted: 0, tax: 0 };
        groups.set(key, b);
      }
      if (!used.has(key)) { b.bills++; used.add(key); }
      return b;
    };
    if (kind === "method") {
      const payments = retainedTenders(sale, recordedTenders(sale));
      if (receivedAmount(payments) !== r2(sale.total)) incomplete++;
      for (const p of payments) {
        const bank = p.bankName?.trim() || (p.method === "card" ? "Not recorded" : "—");
        bucket(methodLabel(p.method), bank).amount += p.amount;
      }
    } else if (kind === "category") {
      const amounts = profitLineRevenues(sale);
      if (!sale.lines.length || r2(amounts.reduce((a, b) => a + b, 0)) !== profitRevenue(sale) ||
          r2(saleLineRevenues(sale).reduce((a,b) => a+b,0)) !== saleNetRevenue(sale)) incomplete++;
      sale.lines.forEach((line, index) => {
        const b = bucket(categories.get(line.productId)?.trim() || "Uncategorised");
        b.units += line.qty;
        b.amount += amounts[index] ?? 0;
      });
    } else {
      let b: Bucket;
      if (kind === "hour") {
        const local = hour.format(new Date(sale.createdAt));
        b = bucket(local + ":00 – " + local + ":59", "", Number(local));
      } else if (kind === "weekday") {
        const index = (new Date(posDayKey(sale.createdAt, scope.zone) + "T12:00:00Z").getUTCDay() + 6) % 7;
        b = bucket(weekdays[index]!, "", index);
      } else b = bucket(sale.cashier || "Unassigned");
      b.amount += sale.total;
      b.units += sale.lines.reduce((sum, line) => sum + line.qty, 0);
      b.discounts += sale.discount;
      b.tax += sale.tax;
      if (sale.discount > 0) b.discounted++;
    }
  }
  const rows = [...groups.values()].sort((a, b) => a.rank - b.rank || b.amount - a.amount || a.label.localeCompare(b.label))
    .map(b => {
      if (kind === "method") return [b.label, b.bank, b.bills, r2(b.amount)];
      if (kind === "category") return [b.label, b.bills, b.units, r2(b.amount)];
      if (kind === "discounts") return [b.label, b.bills, b.discounted, r2(b.discounts), r2(b.amount)];
      return [b.label, b.bills, b.units, r2(b.amount), r2(b.amount / b.bills), r2(b.discounts), r2(b.tax)];
    });
  return { rows, incomplete, bills: included.length, total: r2(included.reduce((n, s) => n + s.total, 0)) };
}
