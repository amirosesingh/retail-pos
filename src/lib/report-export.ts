import { isTerminalApp } from "@/platform-config/platform";
import { sessionEpoch } from "./session-epoch";
import { reportBook } from "./report-workbook";
export { reportWorksheet } from "./report-workbook";

type Rows = (string | number)[][];
let pending = 0;
let tail = Promise.resolve();

function createWorkbook(rows: Rows, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./report-export.worker.ts", import.meta.url), {
      type: "module", name: "report-workbook",
    });
    const stop = () => {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timeout);
      worker.terminate();
    };
    const timeout = setTimeout(() => {
      stop();
      reject(new Error("Creating the Excel report timed out. Try a smaller date range."));
    }, 120_000);
    const failed = () => {
      stop();
      reject(new Error("Could not create the Excel report. Please try again."));
    };
    const cancel = () => {
      stop();
      resolve(null);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    worker.onerror = failed;
    worker.onmessageerror = failed;
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (!(data instanceof ArrayBuffer) || !data.byteLength) return failed();
      stop();
      resolve(data);
    };
    try { worker.postMessage(rows); } catch { failed(); }
  });
}

function download(filename: string, bytes: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); }
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export async function exportReportWorkbook(name: string, rows: Rows, current?: () => boolean, signal?: AbortSignal) {
  const epoch = sessionEpoch();
  const allowed = () => !signal?.aborted && epoch === sessionEpoch() && (!current || current());
  if (!allowed()) return;
  const filename = `${name}-${new Date().toLocaleDateString("en-CA")}.xlsx`;
  if (rows.length <= 2000 || typeof Worker === "undefined" || isTerminalApp()) {
    const XLSX = await import("xlsx");
    if (!allowed()) return;
    const book = await reportBook(rows);
    if (allowed()) XLSX.writeFile(book, filename, { compression: true });
    return;
  }

  // One browser worker plus at most two waiting exports. No durable report
  // copies and no remote processing. A failed job cannot stall its successors.
  if (pending >= 3) throw new Error("Excel export is busy. Wait for a report to finish and try again.");
  pending++;
  const task = tail.then(async () => {
    if (!allowed()) return;
    const bytes = await createWorkbook(rows, signal);
    if (bytes && allowed()) download(filename, bytes);
  }).finally(() => { pending--; });
  tail = task.catch(() => {});
  return task;
}
