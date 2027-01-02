import { sessionEpoch } from "@/lib/session-epoch";
import { beginDataTask } from "@/lib/data-progress";
import { notifyError } from "@/lib/notify";
import { isoDay } from "@/lib/report-date-range";

/** Downloads a report as CSV so it can be opened in Excel. */
export function downloadCsv(name: string, rows: (string | number)[][]) {
  void exportCsv(name, rows).catch((cause) => notifyError(cause, "Exporting report"));
}
/** Native Excel export with typed amounts, readable columns and header filters. */
export function downloadReport(name: string, rows: (string | number)[][], current?: () => boolean, signal?: AbortSignal) {
  const epoch = sessionEpoch();
  const task = beginDataTask("Exporting Excel report");
  void import("@/lib/report-export")
    .then((module) => module.exportReportWorkbook(name, rows, () => epoch === sessionEpoch() && (!current || current()), signal))
    .catch((cause) => notifyError(cause, "Exporting report"))
    .finally(() => task.finish());
}
async function exportCsv(name: string, rows: (string | number)[][]) {
  const task = beginDataTask("Exporting report");
  try {
    const parts: string[] = [];
    for (let start = 0; start < rows.length; start += 1000) {
      const body = rows
        .slice(start, start + 1000)
        .map((r) =>
          r
            .map((c) => {
              const raw = String(c ?? "");
              const v = /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
              return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
            })
            .join(","),
        )
        .join("\n");
      if (start) parts.push("\n");
      parts.push(body);
      task.report(Math.min(start + 1000, rows.length), rows.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const url = URL.createObjectURL(new Blob(parts, { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}-${isoDay(new Date())}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } finally {
    task.finish();
  }
}
