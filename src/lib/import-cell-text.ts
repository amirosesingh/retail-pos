const lineBreak = /[\r\n\u0085\u2028\u2029]/u;

/** Excel stores Alt+Enter inside the cell. Keep the cell and its source row intact. */
export function importCellText(value: string, kind: "label" | "code" | "number", address: string) {
  const trimmed = value.trim();
  if (!lineBreak.test(trimmed)) return trimmed;
  if (kind === "code") throw new Error(address + ": the identifier spans lines. Enter the exact barcode or SKU on one line.");
  const lines = trimmed.split(lineBreak).map(line => line.trim()).filter(Boolean);
  if (kind === "number" && lines.some((line, i) => i > 0 && /\d$/.test(lines[i - 1]!) && /^\d/.test(line))) {
    throw new Error(address + ": digits are split across lines. Enter the number in one piece.");
  }
  return lines.join(" ");
}
