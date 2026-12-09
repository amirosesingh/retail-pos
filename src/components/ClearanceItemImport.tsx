import { useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@/core/types/pos-types";
import {
  CLEARANCE_FILE_LIMIT,
  readClearanceList,
  reviewClearanceList,
  type ClearanceList,
} from "@/lib/clearance-item-import";
import { isMobileShell } from "@/platform-config/features";
import templateUrl from "@/assets/clearance-items.xlsx?url&inline";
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
  eligible: Product[];
  selected: string[];
  onAdd: (ids: string[]) => void;
  onPending: (pending: boolean) => void;
};

export function ClearanceItemImport({ eligible, selected, onAdd, onPending }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const [list, setList] = useState<ClearanceList | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [limit, setLimit] = useState(20);
  const review = useMemo(
    () => list && reviewClearanceList(list, eligible, selected),
    [list, eligible, selected],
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
    setLoading(true);
    onPending(true);
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > CLEARANCE_FILE_LIMIT)
        throw new Error("Choose an Excel .xlsx workbook up to 5 MB.");
      const parsed = await readClearanceList(await file.arrayBuffer());
      if (sequence.current === request) setList(parsed);
    } catch (e) {
      if (sequence.current === request)
        setError(e instanceof Error ? e.message : "Unable to read this workbook.");
    } finally {
      if (sequence.current === request) setLoading(false);
    }
  }
  return (
    <div className="space-y-2">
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
        <Button type="button" variant="outline" onClick={() => input.current?.click()}>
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
      <p className="text-xs text-muted-foreground">
        Enter one SKU or barcode per row. Matches use the selected location.
      </p>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {(loading || error || review) && (
        <div className="space-y-2 rounded border p-2 text-sm" aria-label="Excel import review">
          {loading && <p role="status">Reading workbook…</p>}
          {error && <p role="alert">{error}</p>}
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
                    {review.additions.length} to add · {review.skipped} already selected or repeated
                  </p>
                  {review.additions.length > 0 && (
                    <>
                      <ul aria-label="Matched items" className="max-h-36 overflow-auto">
                        {review.additions.map((p) => (
                          <li key={p.id}>
                            {p.name} {p.sku && <small>{p.sku}</small>}
                          </li>
                        ))}
                      </ul>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          onAdd(review.additions.map((p) => p.id));
                          clear();
                          setMessage(
                            "Added " + review.additions.length + " to the campaign selection.",
                          );
                        }}
                      >
                        Add {review.additions.length}{" "}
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
