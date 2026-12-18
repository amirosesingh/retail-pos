import { formatTime as systemTime } from "@/lib/time-zone";
/**
 * Physical count workspace, in a dialog.
 *
 * Scan (or type) a code, enter the physical count, press Enter: the row lands
 * in a PO-style review queue with the variance and its cost impact, and focus
 * snaps straight back to the punch bar for the next item.
 *
 * The queue is the draft. The first counted line mints the record — id and
 * reference together — and every later change re-saves that same row, whether
 * the change is auto-saved after a pause or saved by hand from the button.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DataProgress } from "@/components/shared/DataProgress";
import { yieldToUi } from "@/lib/commit-progress";
import { ScanBarcode, Trash2, UploadCloud } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { mergeStockCountRows, parseStockCountRow, stockCountTemplate } from "@/lib/stock-count-import";
import { TablePagination, usePagination } from "./TablePagination";
import { parseProductImportFile } from "./product-import-file";
import { importSourceLine } from "@/lib/import-row-source";
import { useImportWorksheet } from "./use-import-worksheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { useAuth } from "@/lib/pos-auth";
import { db } from "@/core/api/pos-db";
import { localTerminalId } from "@/lib/shift-hours";
import { money, stockAt, usePos } from "@/lib/pos-store";
import { normaliseCode, productCodes, resolveByBarcode } from "@/lib/product-lookup";
import { CameraScanner } from "@/platforms/web/components/pos/CameraScanner";
import { isNativeApp } from "@/platforms/mobile/camera";
import { nextStockRef, saveStockDraftReference } from "@/lib/stock-ref";
import { saveRecordEditHistory, type EditGrant } from "@/lib/record-edit-flow";
import { negativeStockCountAllowed, reviewedPhysicalCounts } from "@/lib/inventory-negative-stock";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { recordId } from "@/lib/sale-identity";
import {
  STOCK_ADJUSTMENT_REASONS,
  type StockAdjustmentReason,
  type Store,
} from "@/core/types/pos-types";

export type CountRow = {
  productId: string;
  name: string;
  sku: string;
  category: string;
  subCategory: string;
  system: number;
  counted: number;
  cost: number;
};

export type StockRecordRow = {
  id: string;
  reference: string | null;
  store_id: string | null;
  store_code: string | null;
  staff_name: string | null;
  status: string;
  reason: string | null;
  note: string | null;
  lines: string | null;
  line_count: number | null;
  total_impact: number | null;
  pending_edit_request_id: string | null;
  pending_edit_by: string | null;
  pending_edit_at: string | null;
  posted_at: string | null;
  posted_by: string | null;
  updated_at: string | null;
  created_at: string | null;
};

export const parseLines = (raw: unknown): CountRow[] => {
  if (Array.isArray(raw)) return raw as CountRow[];
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CountRow[]) : [];
  } catch {
    return [];
  }
};

export function ReviewTable({
  rows,
  onRemove,
}: {
  rows: CountRow[];
  onRemove?: (id: string) => void;
}) {
  const pager = usePagination(rows);
  if (!rows.length) {
    return (
      <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        Nothing queued yet.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table tableId="platforms/web/components/pos/StockCountDialog#1" managed mobileCards={false} className="min-w-[60rem]" summaryFormats={{ Amount: money, "Net impact": money, "Estimated cost": money }}>
        <TableHeader>
          <TableRow>
            <TableHead>SKU</TableHead>
            <TableHead>Name</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Sub-category</TableHead>
            <TableHead className="text-right">System</TableHead>
            <TableHead className="text-right">Counted</TableHead>
            <TableHead className="text-right">Delta</TableHead>
            <TableHead className="text-right">Unit cost</TableHead>
            <TableHead className="text-right">Impact</TableHead>
            {onRemove && <TableHead />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {pager.pageItems.map((r) => {
            const delta = r.counted - r.system;
            return (
              <TableRow key={r.productId} summaryValues={{ System: r.system, Counted: r.counted, Delta: delta, "Net impact": delta * r.cost }}>
                <TableCell className="numeric">{r.sku || "—"}</TableCell>
                <TableCell>{r.name}</TableCell>
                <TableCell className="text-muted-foreground">{r.category || "—"}</TableCell>
                <TableCell className="text-muted-foreground">{r.subCategory || "—"}</TableCell>
                <TableCell className="numeric text-right">{r.system}</TableCell>
                <TableCell className="numeric text-right">{r.counted}</TableCell>
                <TableCell className="text-right">
                  <Badge
                    variant="outline"
                    className={`numeric ${
                      delta > 0
                        ? "border-success/40 text-success"
                        : delta < 0
                          ? "border-destructive/40 text-destructive"
                          : "text-muted-foreground"
                    }`}
                  >
                    {delta > 0 ? `+${delta}` : delta}
                  </Badge>
                </TableCell>
                <TableCell className="numeric text-right">{money(r.cost)}</TableCell>
                <TableCell className="numeric text-right">{money(delta * r.cost)}</TableCell>
                {onRemove && (
                  <TableCell className="text-right">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove ${r.name}`}
                      onClick={() => onRemove(r.productId)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <TablePagination {...pager} onPage={pager.setPage} onPageSize={pager.setPageSize} label="counted products" />
    </div>
  );
}

export function StockCountDialog({
  open,
  draft,
  targetStore,
  onOpenChange,
  onChanged,
  onDiscard,
  editGrant,
  initialProductIds = [],
}: {
  open: boolean;
  /** A draft being resumed, or null for a fresh count. */
  draft?: StockRecordRow | null;
  /** Locked destination; later branch switches cannot redirect this count. */
  targetStore: Store;
  /** Set when a *posted* record was reopened under authorisation. */
  editGrant?: EditGrant | null;
  /** Review-only suggestions. Physical counts start blank and never auto-post. */
  initialProductIds?: readonly string[];
  onOpenChange: (open: boolean) => void;
  /** Fires whenever the record list should be refreshed. */
  onChanged: () => void;
  /** Ask the page to confirm discarding this draft. */
  onDiscard: (id: string) => void;
}) {
  const { state, currentStore, applyStockCount } = usePos();
  const { chooseWorksheet, worksheetDialog } = useImportWorksheet(open);
  const { user, can } = useAuth();
  const products = state.products;
  const numbering = useMemo(
    () => state.settings.integrations.stockNumbering ?? {},
    [state.settings.integrations.stockNumbering],
  );

  const [code, setCode] = useState("");
  const [lookupMode, setLookupMode] = useState<"code" | "name">("code");
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [counted, setCounted] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [scanFeedback, setScanFeedback] = useState("");
  const [rows, setRows] = useState<CountRow[]>([]);
  const [suggestedIds, setSuggestedIds] = useState<string[]>([]);
  const [physicalCounts, setPhysicalCounts] = useState<Record<string, string>>({});
  const suggestedProducts = useMemo(() => {
    const visible = createCatalogueVisibility(state.settings, state.stores, state.transfers);
    const ids = new Set(suggestedIds.map(recordId));
    return products.filter(product => ids.has(recordId(product.id)) && visible(product, targetStore.id));
  }, [suggestedIds, products, state.settings, state.stores, state.transfers, targetStore.id]);
  const suggestedPager = usePagination(suggestedProducts, 10);
  const [reason, setReason] = useState<StockAdjustmentReason | "">("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [tab, setTab] = useState("count");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [posting, setPosting] = useState(false);
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const postingRef = useRef(false);
  const postedRecordsRef = useRef(new Set<string>());
  const codeRef = useRef<HTMLInputElement>(null);
  const countRef = useRef<HTMLInputElement>(null);
  const draftCreatedAt = useRef<string | null>(null);
  const draftIdentityPromiseRef = useRef<Promise<{ id: string; ref: string | null }> | null>(null);
  const draftIdentityRef = useRef<{ id: string; ref: string | null } | null>(null);
  const saveTailRef = useRef<Promise<void>>(Promise.resolve());
  const saveSequenceRef = useRef(0);
  const sessionRef = useRef(0);
  const postingAttemptRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const match = useMemo(() => lookupMode === "code"
    ? resolveByBarcode(products, code)
    : products.find(product => product.id === selectedProductId), [products, code, lookupMode, selectedProductId]);
  const nameMatches = useMemo(() => {
    const query = code.trim().toLocaleLowerCase();
    return lookupMode === "name" && query
      ? products.filter(product => product.name.toLocaleLowerCase().includes(query)).slice(0, 30)
      : [];
  }, [products, code, lookupMode]);
  const totalImpact = rows.reduce((s, r) => s + (r.counted - r.system) * r.cost, 0);

  /** Load the dialog for a fresh count, or for the draft being resumed. */
  useEffect(() => {
    if (!open) return;
    sessionRef.current += 1;
    importingRef.current = false;
    setImporting(false);
    setCode("");
    setSelectedProductId(null);
    setCounted("");
    setErrors([]);
    setTab("count");
    setDirty(false);
    setSuggestedIds(draft ? [] : [...new Set(initialProductIds)]);
    setPhysicalCounts({});
    postingAttemptRef.current =
      draft?.status === "posted" ? (editGrant?.requestId ?? crypto.randomUUID()) : null;
    if (draft) {
      const saved = parseLines(draft.lines);
      let moved = 0;
      const productsById = new Map<string,(typeof products)[number]>();
      for (const product of products) if (!productsById.has(product.id)) productsById.set(product.id,product);
      const restored = saved.map((line) => {
        const product = productsById.get(line.productId);
        const system = product ? stockAt(product, targetStore.id) : line.system;
        if (system !== line.system) moved += 1;
        return { ...line, system, cost: product?.cost ?? line.cost };
      });
      draftCreatedAt.current = draft.created_at ?? new Date().toISOString();
      setDraftId(draft.id);
      setReference(draft.reference ?? null);
      draftIdentityRef.current = { id: draft.id, ref: draft.reference ?? null };
      setRows(restored);
      setReason((draft.reason as StockAdjustmentReason) ?? "");
      setNote(draft.note ?? "");
      setSavedAt(draft.updated_at ?? null);
      if (moved)
        toast.info(
          `${moved} item${moved === 1 ? "'s" : "s'"} system stock changed since this draft was saved.`,
        );
    } else {
      draftCreatedAt.current = null;
      setDraftId(null);
      setReference(null);
      draftIdentityRef.current = null;
      setRows([]);
      setReason("");
      setNote("");
      setSavedAt(null);
    }
    // Only re-initialise when the dialog opens on a different record.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.id]);

  /**
   * The single write path. Auto-save and the Save draft button both call this,
   * and the promise tail serializes overlapping snapshots. Every scan that
   * lands while SQL/cloud is busy gets a later save instead of being mistaken
   * for the older in-flight write.
   */
  const persistDraft = useCallback(async (): Promise<{ id: string; ref: string | null } | null> => {
    if (!rows.length && !draftId) return Promise.resolve(null);
    let identity = draftIdentityRef.current;
    if (!identity) {
      if (!draftIdentityPromiseRef.current) {
        const id = draftId ?? crypto.randomUUID();
        draftIdentityPromiseRef.current = (async () => {
          const ref = reference ?? await nextStockRef(numbering, targetStore.code || targetStore.id, "stock", new Date(), targetStore.id);
          const created = { id, ref };
          draftIdentityRef.current = created;
          draftCreatedAt.current ??= new Date().toISOString();
          setDraftId(id); setReference(ref);
          return created;
        })();
      }
      try { identity = await draftIdentityPromiseRef.current; }
      finally { draftIdentityPromiseRef.current = null; }
    }
    const { id } = identity;
    const snapshot = {
      reason: reason || null,
      note,
      lines: rows,
      totalImpact: rows.reduce((s, r) => s + (r.counted - r.system) * r.cost, 0),
      createdAt: draftCreatedAt.current ?? new Date().toISOString(),
    };
    const sequence = ++saveSequenceRef.current;
    const session = sessionRef.current;
    const run = saveTailRef.current
      .catch(() => undefined)
      .then(async () => {
        let ref = draftIdentityRef.current?.id === id ? draftIdentityRef.current.ref : identity!.ref;
        if (postedRecordsRef.current.has(id)) return { id, ref };
        ref = await saveStockDraftReference(ref, async reference => { await db.saveStockCountDraft({
          id,
          reference,
          storeId: targetStore.id,
          storeCode: targetStore.code ?? null,
          terminalId: localTerminalId(),
          staffId: user?.staffId ?? null,
          staffName: user?.name ?? null,
          status: "draft",
          ...snapshot,
        }); }, () => nextStockRef(numbering, targetStore.code || targetStore.id, "stock", new Date(), targetStore.id), !draft);
        if (draftIdentityRef.current?.id === id) draftIdentityRef.current = { id, ref };
        if (session === sessionRef.current) {
          setReference(ref);
          setSavedAt(new Date().toISOString());
          if (sequence === saveSequenceRef.current) setDirty(false);
          onChanged();
        }
        return { id, ref };
      });
    saveTailRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, [rows, reason, note, draftId, reference, numbering, targetStore, user, onChanged, draft]);

  /** Auto-save: the same write, after the counter pauses. */
  useEffect(() => {
    if (!open) return;
    if (draft?.status === "posted") return;
    if (postingRef.current || (draftId && postedRecordsRef.current.has(draftId))) return;
    if (!rows.length && !draftId) return;
    setDirty(true);
    timerRef.current = setTimeout(() => {
      if (postingRef.current || (draftId && postedRecordsRef.current.has(draftId))) return;
      void persistDraft().catch((error) => {
        setDirty(true);
        toast.error(
          error instanceof Error ? error.message : "Stock-count draft could not be saved.",
        );
      });
    }, 800);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [rows, reason, note, open, draftId, draft?.status, persistDraft]);

  const saveNow = async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    try {
      const saved = await persistDraft();
      if (saved) toast.success(saved.ref ? `Draft ${saved.ref} saved.` : "Draft saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Stock-count draft could not be saved.");
    }
  };

  /** A close waits for the newest draft snapshot instead of cancelling it. */
  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen && postingRef.current) return;
    if (nextOpen || postingRef.current || draft?.status === "posted" || !dirty) {
      onOpenChange(nextOpen);
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    void persistDraft()
      .then(() => onOpenChange(false))
      .catch((error) => {
        setDirty(true);
        toast.error(
          error instanceof Error
            ? error.message
            : "The latest stock-count changes could not be saved.",
        );
      });
  };

  const countedRow = (p: (typeof products)[number], qty: number): CountRow => ({
        productId: p.id,
        name: p.name,
        sku: p.sku ?? "",
        category: p.category ?? "",
        subCategory: p.subCategory ?? "",
        system: stockAt(p, targetStore.id),
        counted: Math.max(0, Math.round(qty)),
        cost: p.cost ?? 0,
      });
  const queue = (productId: string, qty: number) => {
    const p = products.find((x: (typeof products)[number]) => x.id === productId);
    if (!p) return;
    setRows(prev => mergeStockCountRows(prev, [countedRow(p, qty)]));
  };

  const commitPunch = () => {
    if (!match) {
      toast.warning(lookupMode === "code" ? "No product matches that code." : "Choose a product from the search results.");
      codeRef.current?.select();
      return;
    }
    const qty = Number(counted);
    if (!counted.trim() || Number.isNaN(qty) || qty < 0) {
      toast.warning("Enter the physical counted quantity.");
      countRef.current?.focus();
      return;
    }
    queue(match.id, qty);
    setCode("");
    setSelectedProductId(null);
    setCounted("");
    codeRef.current?.focus();
  };

  const acceptCameraScan = (rawCode: string) => {
    setCameraOpen(false);
    const scannedCode = rawCode.trim();
    setLookupMode("code");
    setCode(scannedCode);
    setSelectedProductId(null);
    const product = resolveByBarcode(products, scannedCode);
    if (!product) {
      setScanFeedback(`No catalogue item matches ${scannedCode}. Check the code or enter it manually.`);
      return;
    }
    const existing = rows.find((row) => row.productId === product.id);
    const nextCount = (existing?.counted ?? 0) + 1;
    queue(product.id, nextCount);
    setCode("");
    setCounted("");
    setScanFeedback(existing
      ? `${product.name} was already scanned. Count increased to ${nextCount}.`
      : `${product.name} added with a count of 1.`);
  };

  const post = async () => {
    if (postingRef.current) return;
    if (suggestedIds.length) {
      toast.warning("Review and enter the physical count for every suggested product first.");
      return;
    }
    if (!reason) {
      toast.warning("Choose a reason before posting this count.");
      return;
    }
    const entries = rows
      .filter((r) => r.counted !== r.system)
      .map((r) => ({ productId: r.productId, counted: r.counted }));
    if (!entries.length) {
      toast.warning("Nothing to post — every counted quantity matches the system.");
      return;
    }
    postingRef.current = true;
    setPosting(true);
    try {
      await yieldToUi();
      if (timerRef.current) clearTimeout(timerRef.current);
      // What the record looked like before this posting, kept for the audit
      // trail whenever an already-posted count is being corrected.
      const before =
        draft?.status === "posted"
          ? {
              reason: draft.reason ?? "",
              note: draft.note ?? "",
              lines: parseLines(draft.lines),
              lineCount: draft.line_count ?? 0,
              totalImpact: Number(draft.total_impact ?? 0),
              postedAt: draft.posted_at,
              postedBy: draft.posted_by,
            }
          : null;
      const saved = draft?.status === "posted" ? null : await persistDraft();
      const persistedDraftId = saved?.id ?? draftId;
      const adjustmentAttemptId =
        draft?.status === "posted"
          ? (postingAttemptRef.current ??= editGrant?.requestId ?? crypto.randomUUID())
          : persistedDraftId;
      await applyStockCount(
        entries,
        reason,
        note,
        targetStore.id,
        persistedDraftId,
        user?.name ?? null,
        { lines: rows, totalImpact },
        adjustmentAttemptId,
      );
      if (persistedDraftId) postedRecordsRef.current.add(persistedDraftId);
      if (before && draftId) {
        const deltas: Record<string, number> = {};
        for (const r of rows) {
          if (r.counted !== r.system) deltas[r.productId] = r.counted - r.system;
        }
        await saveRecordEditHistory({
          kind: "stock_count",
          recordId: draftId,
          ...(reference ? { reference } : {}),
          storeId: draft?.store_id ?? targetStore.id,
          actionKey: "edit_posted_stock",
          grant: editGrant ?? null,
          before,
          after: {
            reason,
            note,
            lines: rows,
            lineCount: rows.length,
            totalImpact: Number(
              rows.reduce((a, r) => a + (r.counted - r.system) * r.cost, 0).toFixed(2),
            ),
          },
          stockDeltas: deltas,
        });
      }
      toast.success(
        `${entries.length} item${entries.length === 1 ? "" : "s"} adjusted${reference ? ` · ${reference}` : ""}.`,
      );
      onChanged();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Stock count could not be posted.");
    } finally {
      postingRef.current = false;
      setPosting(false);
    }
  };

  const importFile = async (file: File) => {
    if (importingRef.current || postingRef.current) return;
    const session = sessionRef.current;
    importingRef.current = true;
    setImporting(true);
    try {
      await yieldToUi();
      const raw = await parseProductImportFile(file, undefined, chooseWorksheet);
      if (session !== sessionRef.current || !openRef.current) return;
      const problems: string[] = [];
      const imported: CountRow[] = [];
      const byCode = new Map<string, (typeof products)[number]>();
      for (const product of products)
        for (const value of productCodes(product)) if (!byCode.has(value)) byCode.set(value, product);
      raw.forEach((r, i) => {
        const sourceLine = importSourceLine(r, i);
        const parsed = parseStockCountRow(r);
        if (parsed.error !== undefined) return problems.push(`Row ${sourceLine}: ${parsed.error}`);
        const { key, quantity: qty } = parsed;
        const p = byCode.get(normaliseCode(key));
        if (!p) return problems.push(`Row ${sourceLine}: "${key}" is not in the catalogue`);
        imported.push(countedRow(p, qty));
      });
      setRows(previous => mergeStockCountRows(previous, imported));
      setErrors(problems);
      toast.success(`Imported ${raw.length - problems.length} row(s).`);
    } catch (error) {
      if (session === sessionRef.current && openRef.current && (error as Error)?.name !== "AbortError") toast.error(error instanceof Error ? error.message : "That file could not be read. Use .xlsx or .csv.");
    } finally {
      if (session === sessionRef.current) {
        importingRef.current = false;
        setImporting(false);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent showCloseButton={!posting} className="stock-dialog max-h-[92vh] w-[min(96vw,90rem)] max-w-none overflow-y-auto">
        {worksheetDialog}
        <DialogHeader>
          <DialogTitle>
            {draft?.status === "posted"
              ? "Edit posted stock count"
              : draft
                ? "Resume stock count"
                : "New stock count"}
            {reference ? <span className="ml-2 font-mono text-sm">{reference}</span> : null}
          </DialogTitle>
          <DialogDescription>
            Writing to {targetStore.code || targetStore.id} · {targetStore.name}. This branch is
            locked for the count; nothing changes stock until it is posted.
          </DialogDescription>
        </DialogHeader>

        {suggestedIds.length > 0 && <section className="space-y-3 rounded-lg border border-warning/40 p-3" aria-label="Review negative-stock physical counts">
          <p className="text-sm font-medium">Enter the actual physical count for each product</p>
          <p className="text-xs text-muted-foreground">These items came from {targetStore.name}'s negative-stock review. Leave no count blank. Enter 0 only if no units are physically present. Reviewing this list does not change stock.</p>
          {suggestedProducts.length !== suggestedIds.length && <p role="alert" className="text-sm text-destructive">Some products are no longer available in this branch's catalogue. Close and restart the review before posting.</p>}
          <Table clientDataControls={false}>
            <TableHeader><TableRow><TableHead>Product</TableHead><TableHead className="text-right">System stock</TableHead><TableHead>Physical count</TableHead></TableRow></TableHeader>
            <TableBody>{suggestedPager.pageItems.map(product => <TableRow key={product.id}>
              <TableCell>{product.name}<span className="block text-xs text-muted-foreground">{product.sku}</span></TableCell>
              <TableCell className="text-right">{stockAt(product, targetStore.id)}</TableCell>
              <TableCell><Input type="number" min="0" step="1" inputMode="numeric" className="w-28 max-w-full" aria-label={`Physical count for ${product.name}`} value={physicalCounts[product.id] ?? ""} onChange={event => setPhysicalCounts(previous => ({ ...previous, [product.id]: event.target.value }))} /></TableCell>
            </TableRow>)}</TableBody>
          </Table>
          <TablePagination {...suggestedPager} onPage={suggestedPager.setPage} onPageSize={suggestedPager.setPageSize} label="products to count" />
          <Button type="button" disabled={suggestedProducts.length !== suggestedIds.length || !negativeStockCountAllowed(targetStore.id, currentStore.id, can("can_adjust_stock"))} onClick={() => {
            try {
              const entries = reviewedPhysicalCounts(suggestedProducts.map(product => product.id), physicalCounts);
              const byId = new Map(suggestedProducts.map(product => [product.id, product]));
              setRows(previous => mergeStockCountRows(previous, entries.map(entry => countedRow(byId.get(entry.productId)!, entry.counted))));
              setSuggestedIds([]);
            } catch (error) { toast.warning((error as Error).message); }
          }}>Use reviewed counts</Button>
          {!negativeStockCountAllowed(targetStore.id, currentStore.id, can("can_adjust_stock")) && <p role="alert" className="text-sm text-destructive">Return to this count's branch with Adjust / recount stock permission to continue.</p>}
        </section>}

        {importing && <p role="status" className="rounded-lg border bg-muted/30 p-3 text-sm">Reading and validating the selected worksheet…</p>}
        {posting && <div className="space-y-2 rounded-lg border p-3"><p role="status">Posting {rows.length.toLocaleString()} counted lines. Waiting for the database to confirm the stock movements…</p><DataProgress variant="panel" labels={["Saving stock adjustment","Saving stock count draft"]} /></div>}
        <Tabs value={tab} onValueChange={value => {if (!posting) setTab(value);}} className={suggestedIds.length ? "hidden" : "space-y-4"}>
          <TabsList>
            <TabsTrigger value="count">
              <ScanBarcode className="mr-2 size-4" /> Physical count
            </TabsTrigger>
            <TabsTrigger value="import">
              <UploadCloud className="mr-2 size-4" /> Bulk import
            </TabsTrigger>
          </TabsList>

          <TabsContent value="count" className="space-y-4">
            <div className="rounded-xl border border-border bg-card p-4">
              <Tabs value={lookupMode} onValueChange={value => {
                setLookupMode(value as "code" | "name");
                setCode(""); setSelectedProductId(null); setCounted("");
                codeRef.current?.focus();
              }} className="mb-3">
                <TabsList className="grid w-full grid-cols-2 sm:w-fit">
                  <TabsTrigger value="code">Barcode / SKU</TabsTrigger>
                  <TabsTrigger value="name">Product name</TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr_auto]">
                <div>
                  <Label htmlFor="so-code">{lookupMode === "code" ? "Scan or type a barcode / SKU" : "Search by product name"}</Label>
                  {cameraOpen && isNativeApp() && (
                    <div className="mb-2 space-y-2">
                      <CameraScanner onScan={acceptCameraScan} onClose={() => setCameraOpen(false)} />
                      <Button type="button" variant="ghost" size="sm" onClick={() => setCameraOpen(false)}>Cancel scan</Button>
                    </div>
                  )}
                  {scanFeedback && <p role="status" className="mb-2 text-xs text-muted-foreground">{scanFeedback}</p>}
                  {scanFeedback && isNativeApp() && (
                    <Button type="button" variant="outline" size="sm" className="mb-2" onClick={() => { setScanFeedback(""); setCameraOpen(true); }}>Scan next item</Button>
                  )}
                  <div className="relative">
                  <Input
                    id="so-code"
                    ref={codeRef}
                    autoFocus
                    value={code}
                    onChange={(e) => { setCode(e.target.value); setSelectedProductId(null); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (match) countRef.current?.focus();
                        else toast.warning(lookupMode === "code" ? "No product matches that code." : "Choose a product from the search results.");
                      }
                    }}
                    placeholder={lookupMode === "code" ? "Scanner input lands here" : "Type a product name"}
                    className={isNativeApp() && lookupMode === "code" ? "pr-12" : undefined}
                  />
                  {isNativeApp() && lookupMode === "code" && (
                    <Button type="button" variant="ghost" size="icon" className="absolute inset-y-0 right-1 my-auto size-8" aria-label="Scan barcode with camera" title="Scan barcode with camera" onClick={() => { setScanFeedback(""); setCameraOpen(true); }}>
                      <ScanBarcode className="size-4" />
                    </Button>
                  )}
                  </div>
                  {lookupMode === "name" && code.trim() && !selectedProductId && (
                    <div aria-label="Matching products" className="mt-2 max-h-52 overflow-y-auto rounded-md border border-border">
                      {nameMatches.map(product => <button key={product.id} type="button"
                        className="block w-full border-b border-border p-2 text-left text-sm last:border-0 hover:bg-muted focus-visible:bg-muted"
                        onClick={() => { setSelectedProductId(product.id); countRef.current?.focus(); }}>
                        <span className="block font-medium">{product.name}</span>
                        <span className="block text-xs text-muted-foreground">{product.sku || "No SKU"} · system stock {stockAt(product, targetStore.id)}</span>
                      </button>)}
                      {!nameMatches.length && <p className="p-2 text-xs text-muted-foreground">No products match this name.</p>}
                      {nameMatches.length === 30 && <p className="p-2 text-xs text-muted-foreground">First 30 matches. Type more to narrow the search.</p>}
                    </div>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {match
                      ? `${match.name} · system stock ${stockAt(match, targetStore.id)}`
                      : lookupMode === "code" ? "Waiting for a scan…" : "Search and choose a product."}
                  </p>
                </div>
                <div>
                  <Label htmlFor="so-count">Physical counted qty</Label>
                  <Input
                    id="so-count"
                    ref={countRef}
                    inputMode="numeric"
                    value={counted}
                    onChange={(e) => setCounted(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitPunch();
                      }
                    }}
                    placeholder="0"
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {match && counted.trim() && !Number.isNaN(Number(counted))
                      ? `Delta ${Number(counted) - stockAt(match, targetStore.id) >= 0 ? "+" : ""}${
                          Number(counted) - stockAt(match, targetStore.id)
                        }`
                      : "Press Enter to queue"}
                  </p>
                </div>
                <div className="flex items-end">
                  <Button onClick={commitPunch}>Add to queue</Button>
                </div>
              </div>
            </div>

            {draftId && draft?.status !== "posted" && (
              <p className="text-xs text-muted-foreground">
                Draft saved automatically
                {savedAt ? ` · last saved ${systemTime(savedAt)}` : ""}
              </p>
            )}

            <ReviewTable
              rows={rows}
              onRemove={(id) => setRows((p) => p.filter((r) => r.productId !== id))}
            />
          </TabsContent>

          <TabsContent value="import" className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => XLSX.writeFile(stockCountTemplate(), "stock-count-template.xlsx")}>Download Excel template</Button>
              <Button variant="outline" onClick={() => XLSX.writeFile(stockCountTemplate(false), "stock-count-template.csv", { bookType: "csv", sheet: "Stock count" })}>Download CSV template</Button>
            </div>
            <p className="text-sm text-muted-foreground">Enter either barcode or SKU and a whole counted quantity. Zero is valid; blank counts are rejected. Keep codes formatted as text to preserve leading zeros. Review the imported rows before posting.</p>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files[0];
                if (file) void importFile(file);
              }}
              className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-10 text-center ${
                dragging ? "border-primary bg-primary/5" : "border-border"
              }`}
            >
              <UploadCloud className="size-8 text-muted-foreground" />
              <p className="text-sm">Drop an .xlsx or .csv with columns barcode/sku and counted.</p>
              <label className="cursor-pointer text-sm text-primary underline">
                or choose a file
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importFile(file);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            {errors.length > 0 && (
              <ul className="space-y-1 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
            <ReviewTable
              rows={rows}
              onRemove={(id) => setRows((p) => p.filter((r) => r.productId !== id))}
            />
          </TabsContent>
        </Tabs>

        <div className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[220px_1fr_auto]">
          <div>
            <Label>Reason</Label>
            <ThemedSelect
              value={reason}
              onChange={(v) => setReason(v as StockAdjustmentReason)}
              options={STOCK_ADJUSTMENT_REASONS.map((r) => ({ value: r.value, label: r.label }))}
              ariaLabel="Adjustment reason"
            />
          </div>
          <div>
            <Label htmlFor="so-note">Description or branch reference (optional)</Label>
            <Textarea
              id="so-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Branch 03 · Aisle 2 recount"
            />
          </div>
          <div className="flex flex-wrap items-end justify-end gap-3">
            <span className="numeric text-sm text-muted-foreground">
              Impact {money(totalImpact)}
            </span>
            {draft?.status !== "posted" && (
              <Button variant="outline" onClick={saveNow} disabled={!rows.length || !dirty}>
                Save draft
              </Button>
            )}
            {draftId && draft?.status !== "posted" && (
              <Button variant="outline" onClick={() => onDiscard(draftId)}>
                Discard draft
              </Button>
            )}
            <Button onClick={post} disabled={!rows.length || posting || importing}>
              Post adjustments
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
