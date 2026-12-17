import { describe, expect, it, vi } from "vitest";
import { reportCsv, reportSheet, type ReportView } from "../report-columns";
import { tableColumnKey } from "../table-column-policy";

const view: ReportView = { hidden: [], role: "cashier", userId: "staff-1", rules: {} };

describe("report exports match the displayed data columns", () => {
  it("keeps the saved positions with optional tax, hidden cashier and all matching pages", () => {
    const cashier = vi.fn(() => "hidden");
    const records = Array.from({ length: 61 }, (_, i) => i);
    for (const showTax of [false, true]) {
      const rows = reportSheet("routes/reports.sales#1", records, {
        Time: i => i, Receipt: i => String(i).padStart(6, "0"), Cashier: cashier,
        Method: () => "Card", Discount: () => 2.5, Tax: showTax && (() => 1.5), Total: i => i + 0.25,
      }, { ...view, hidden: [2, 5] });
      expect(rows[0]).toEqual(["Time", "Receipt", "Method", "Discount", "Total"]);
      expect(rows).toHaveLength(62);
      expect(rows[61]).toEqual([60, "000060", "Card", 2.5, 60.25]);
    }
    expect(cashier).not.toHaveBeenCalled();
  });
  it("excludes role, user and personal restrictions and does not evaluate hidden fields", () => {
    const id = "routes/reports.business#1";
    const forbidden = vi.fn(() => "hidden");
    const result = reportSheet(id, [1], {
      Product: () => "Shoes", "Latest receiving entry": forbidden, Units: () => 2,
      Revenue: forbidden, Profit: false, Margin: false, "Units/day": forbidden, "On hand": forbidden,
      "Days cover": () => 12,
    }, { ...view, hidden: [1], rules: {
      [tableColumnKey(id, 3)]: ["role:cashier"], [tableColumnKey(id, 6)]: ["user:staff-1"],
    }, permissions: { ["display:" + tableColumnKey(id, 7)]: false } });
    expect(result).toEqual([["Product", "Units", "Days cover"], ["Shoes", 2, 12]]);
    expect(forbidden).not.toHaveBeenCalled();
  });
  it("keeps CSV columns aligned for multiline descriptions and protects formula-like text", () => {
    expect(reportCsv([["Action", "Note", "Amount"], ["=1+2", 'a,"b"\nc', -12.25]]))
      .toBe('"Action","Note","Amount"\r\n"\'=1+2","a,""b""\nc","-12.25"');
  });
});
