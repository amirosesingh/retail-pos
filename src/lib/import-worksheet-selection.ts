export type ChooseWorksheet = (names: string[]) => Promise<string | null>;

export async function selectImportWorksheet(
  names: string[],
  choose?: ChooseWorksheet,
): Promise<string> {
  if (!names.length) throw new Error("This workbook has no worksheets.");
  if (names.length === 1) return names[0]!;
  if (!choose) throw new Error("Choose a worksheet before importing this workbook.");
  const selected = await choose(names);
  if (selected === null) throw new DOMException("Worksheet selection cancelled", "AbortError");
  if (!names.includes(selected)) throw new Error("Choose a worksheet from this workbook.");
  return selected;
}
