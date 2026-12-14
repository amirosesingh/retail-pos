import { useEffect, useMemo, useRef, useState } from "react";
import type { ClearanceScope, ImportMatch } from "@/lib/clearance-campaign";
import { lookupClearanceBatch } from "@/lib/clearance-client";
import {
  CLEARANCE_FILE_LIMIT,
  readClearanceList,
  reviewClearanceList,
  type ClearanceList,
  type ImportedItem,
  clearanceProbes,
} from "@/lib/clearance-item-import";
import { isMobileShell } from "@/platform-config/features";
import templateUrl from "@/assets/clearance-items.xlsx?url&inline";
import { useImportWorksheet } from "@/platforms/web/components/pos/use-import-worksheet";
import { ClearanceItemTable } from "./ClearanceItemTable";
import { Button } from "./ui/button";

const filename = "clearance-items.xlsx";
const workbookType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function saveNativeTemplate() {
  const { Filesystem, Directory } = await import("@capacitor/filesystem");
  const path = "Retail POS/clearance-items-" + Date.now() + ".xlsx";
  const { uri } = await Filesystem.writeFile({
    directory: Directory.Documents,
    path,
    data: templateUrl.slice(templateUrl.indexOf(",") + 1),
    recursive: true,
  });
  try {
    const { FileOpener } = await import("@capacitor-community/file-opener");
    await FileOpener.open({ filePath: uri, contentType: workbookType, openWithDefault: false });
  } catch {
    // The workbook has already been saved even if there is no spreadsheet viewer.
  }
  return "Template saved in Documents/" + path;
}

type Props = {
  target: ClearanceScope;
  limits?: Record<string, number>;
  selected: string[];
  onAdd: (items: ImportedItem[]) => void;
  onPending: (pending: boolean) => void;
};

export function ClearanceItemImport({ target, selected, limits, onAdd, onPending }: Props) {
  const { chooseWorksheet, worksheetDialog } = useImportWorksheet(true);
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const [list, setList] = useState<{ sheet: ClearanceList; matches: ImportMatch[] } | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [limit, setLimit] = useState(20);
  const review = useMemo(
    () =>
      list &&
      (list.sheet.errors.length
        ? { errors: list.sheet.errors, additions: [], skipped: 0 }
        : reviewClearanceList(list.sheet, list.matches, selected, limits)),
    [list, selected, limits],
  );
  useEffect(
    () => () => {
      sequence.current++;
      onPending(false);
    },
    [onPending],
  );
  function clear() {
    sequence.current++;
    setList(null);
    setError("");
    setLoading(false);
    onPending(false);
  }
  async function read(file: File) {
    const request = ++sequence.current;
    setMessage("");
    setError("");
    setList(null);
    setLimit(20);
    setProgress("");
    setLoading(true);
    onPending(true);
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > CLEARANCE_FILE_LIMIT)
        throw new Error("Choose an Excel .xlsx workbook up to 5 MB.");
      const parsed = await readClearanceList(await file.arrayBuffer(), (names) =>
        sequence.current === request ? chooseWorksheet(names) : Promise.resolve(null),
      );
      if (sequence.current !== request) return;
      const matches: ImportMatch[] = [];
      const probes = clearanceProbes(parsed);
      if (!parsed.errors.length)
        for (let start = 0; start < probes.length; start += 128) {
          if (sequence.current !== request) return;
          const batch = probes.slice(start, start + 128);
          const results = await lookupClearanceBatch(target, batch);
          if (sequence.current !== request) return;
          if (results.length !== batch.length)
            throw new Error("The catalogue lookup was incomplete. Retry import.");
          matches.push(...results);
          setProgress(
            "Checked " +
              matches.length.toLocaleString("en-US") +
              " of " +
              probes.length.toLocaleString("en-US") +
              " rows…",
          );
        }
      if (sequence.current === request) setList({ sheet: parsed, matches });
    } catch (e) {
      if (sequence.current !== request) return;
      if (e instanceof Error && e.name === "AbortError") {
        clear();
        return;
      }
      setError(e instanceof Error ? e.message : "Unable to read this workbook.");
    } finally {
      if (sequence.current === request) setLoading(false);
    }
  }
  return (
    <div className="space-y-2">
      {worksheetDialog}
      <div className="campaign-actions">
        <h2>Campaign items</h2>
        <div className="flex flex-wrap gap-2">
          {isMobileShell() ? (
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                try {
                  setMessage(await saveNativeTemplate());
                } catch {
                  setMessage("Could not save the Excel template to Documents.");
                }
              }}
            >
              Download Excel template
            </Button>
          ) : (
            <Button asChild variant="outline">
              <a href={templateUrl} download={filename}>
                Download Excel template
              </a>
            </Button>
          )}
          <Button type="button" onClick={() => input.current?.click()}>
            Import Excel
          </Button>
          <input
            hidden
            ref={input}
            type="file"
            accept=".xlsx"
            aria-label="Clearance item workbook"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file);
            }}
          />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        Use Barcode, Product name and Discount. Each percentage sets the approval limit for that
        item in the selected catalogue.
      </p>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {(loading || error || review) && (
        <div className="space-y-2 rounded border p-2 text-sm" aria-label="Excel import review">
          {loading && (
            <p role="status">
              {progress || "Reading workbook and checking the selected catalogue…"}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          {list && (
            <p>
              Worksheet <strong>{list.sheet.sheetName}</strong> · {list.sheet.rows.length} item rows
            </p>
          )}
          {!!list?.sheet.extraColumns?.length && (
            <p>Additional columns excluded from import: {list.sheet.extraColumns.join(", ")}.</p>
          )}
          {review && (
            <>
              {review.errors.length ? (
                <>
                  <p role="alert">
                    Correct {review.errors.length} {review.errors.length === 1 ? "issue" : "issues"}{" "}
                    and import the file again.
                  </p>
                  <ul className="max-h-36 overflow-auto">
                    {review.errors.slice(0, limit).map((issue, i) => (
                      <li key={i}>{issue}</li>
                    ))}
                  </ul>
                  {review.errors.length > limit && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setLimit((n) => n + 50)}
                    >
                      Show more issues
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <p role="status">
                    {review.additions.length} to add or update · {review.skipped} already selected
                    or repeated
                  </p>
                  {review.additions.length > 0 && (
                    <>
                      <ClearanceItemTable
                        label="Matched items"
                        items={review.additions}
                        discount={
                          review.additions.some((p) => p.discount !== undefined)
                            ? (item) => (item.discount === undefined ? "—" : item.discount + "%")
                            : undefined
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          onAdd(review.additions);
                          clear();
                          setMessage(
                            "Added " + review.additions.length + " to the campaign selection.",
                          );
                        }}
                      >
                        Apply {review.additions.length}{" "}
                        {review.additions.length === 1 ? "item" : "items"}
                      </Button>
                    </>
                  )}
                </>
              )}
            </>
          )}
          <Button type="button" variant="outline" size="sm" onClick={clear}>
            {review && !review.errors.length && !review.additions.length ? "Done" : "Cancel import"}
          </Button>
        </div>
      )}
    </div>
  );
}
