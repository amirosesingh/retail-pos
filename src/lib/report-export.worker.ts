import { reportBook } from "./report-workbook";

const scope = self as unknown as {
  postMessage(data: ArrayBuffer | null, transfer: Transferable[]): void;
  onmessage: (event: MessageEvent<(string | number)[][]>) => void;
};
scope.onmessage = async ({ data }) => {
  try {
    const XLSX = await import("xlsx");
    const book = await reportBook(data);
    const bytes: ArrayBuffer = XLSX.write(book, { bookType: "xlsx", type: "array", compression: true });
    scope.postMessage(bytes, [bytes]);
  } catch {
    // Do not include a failed row, file contents or error details in the reply.
    scope.postMessage(null, []);
  }
};
