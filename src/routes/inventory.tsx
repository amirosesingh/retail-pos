import { useCampaignTime } from "@/lib/use-campaign-time";
import { itemSaleOffers, itemSalePrice, upToOffer } from "@/lib/item-sales";
import { formatDateTime as posCampaignDate, posDayKey as offerDayKey } from "@/lib/time-zone";
import { canUseEcommerceDevice } from "@/lib/ecommerce-device";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDebounced } from "@/hooks/use-debounced";

import {
  Archive,
  MoreHorizontal, Download, FileDown, PanelTopClose, PanelTopOpen, SearchCheck, X, CheckCheck, Boxes, ListChecks, Calculator, Copy, FileUp,
  ArrowLeftRight,
  Combine,
  FileSpreadsheet,
  Inbox,
  History,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { money, stockAt, usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { hasFeature, isWebShell } from "@/platform-config/features";
import { useVisibility } from "@/lib/ui-visibility";

import { createCatalogueVisibility } from "@/lib/branch-policy";
import { clusterAvailableStockLocations } from "@/lib/all-shops-stock";
import { branchInventoryArchived, branchInventoryCounts } from "@/lib/inventory-branch-view";
import { currentBranchStockColumnQuantity, inventoryColumnsMatch } from "@/lib/inventory-column-filter";
import { negativeStockProducts } from "@/lib/inventory-negative-stock";
import { displayedStockQuantity } from "@/lib/stock-quantity-display";
import { companyStoreScope } from "@/lib/company-store-scope";
import { sameBranchId } from "@/lib/branch-id";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { Switch } from "@/components/ui/switch";
import { downloadInventoryTemplate } from "@/lib/inventory-import-template";
import { BulkImportDialog } from "@/platforms/web/components/pos/BulkImportDialog";
import { MergeProductsDialog } from "@/platforms/web/components/pos/MergeProductsDialog";
import { loadProductMergeClient } from "@/lib/stock-history-product-merge-browser";
import type { StockHistoryProductMergeRequest } from "@/lib/stock-history-product-merge";
import { commitLabel } from "@/core/api/pos-db";
import { notifyError } from "@/lib/notify";
import { ProductDeleteBlockedDialog } from "@/platforms/web/components/pos/ProductDeleteBlockedDialog";
import type { BlockedDelete } from "@/lib/product-delete";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import type { ProductExportScope } from "@/lib/product-export";
import { inventoryDefaultHidden, inventoryHeading, inventoryTableId, inventoryWorkbook, unitProfit, visibleInventoryColumns } from "@/lib/inventory-excel";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import {
  groupList,
  isActive,
  selectableUnits,
  subCategoryList,
  topCategories,
  useCategories,
  useUnits,
} from "@/lib/catalog-meta";
import {
  checkCodeAvailable,
  findDuplicateProductCodes,
  normaliseProductSearchText,
  productCodes,
  productCodeProblems,
  type DuplicateProductCode,
} from "@/lib/product-lookup";

import { ItemActivityDrawer } from "@/platforms/web/components/pos/ItemActivityDrawer";
import { OtherSourcesPopover } from "@/platforms/web/components/pos/OtherSourcesPopover";
import type { Product } from "@/core/types/pos-types";
import { nextSku, peekSku, readSkuSettings } from "@/lib/sku";
import { localTerminalId } from "@/lib/shift-hours";
import { cn } from "@/lib/utils";
import { inventoryMetrics, inventoryUnitMargin, isLowStock, needsCostReview } from "@/lib/inventory-metrics";
import { InventoryOverview } from "@/platforms/web/components/pos/InventoryOverview";
import { InventoryColumnSearch, InventoryFilterPanel } from "@/platforms/web/components/pos/InventoryFilterPanel";
import { defaultFilters, filterChips, inRange, matchesOffer, sortInventory, type InventoryFilters, type InventorySort } from "@/lib/inventory-filters";
import "@/platforms/web/components/pos/inventory-workspace.css";
import { InventoryCatalogueStatus } from "@/platforms/web/components/pos/InventoryCatalogueStatus";
import { CatalogueAssignmentDialog } from "@/platforms/web/components/pos/CatalogueAssignmentDialog";
import { InventoryDatabaseCatalogue } from "@/platforms/web/components/pos/InventoryDatabaseCatalogue";
import { catalogueCountLocations } from "@/lib/inventory-catalogue-locations";
import { totalUnitCost } from "@/lib/total-unit-cost";
import { TotalUnitCostDialog } from "@/platforms/web/components/pos/TotalUnitCostDialog";

export const Route = createFileRoute("/inventory")({
  head: () => ({
    meta: [
      { title: "Inventory — Retail" },
      {
        name: "description",
        content:
          "Track stock levels, costs, margins and reorder alerts for every product in the store.",
      },
      { property: "og:title", content: "Inventory — Retail" },
      { property: "og:description", content: "Stock levels, costs and reorder alerts." },
    ],
  }),
  component: Inventory,
});

const blank = (storeId: string, taxRate = 0): Product => ({
  id: crypto.randomUUID(),
  name: "",
  sku: "",
  barcode: "",
  category: "Default",
  price: 0,
  cost: 0,
  ecomPrice: 0,
  ecomVisible: false,
  stockByStore: { [storeId]: 0 },
  reorderLevel: 10,
  taxRate,
});

/** Sentinel for "no value picked" — Radix selects cannot hold an empty value. */
const NONE = "__none";

/** List options plus a blank choice, keeping any legacy value that is off-list. */
const pickerOptions = (names: string[], current?: string) => [
  { value: NONE, label: "— none —" },
  ...[...new Set([...names, ...(current ? [current] : [])])]
    .sort()
    .map((n) => ({ value: n, label: n })),
];

function Inventory() {
  const { currentStore, state } = usePos();
  const { user, terminalUser, isAdmin, terminalStoreId, canSwitchStores } = useAuth();
  // Remount protected dialogs and saved filters when the account, grants or shop change.
  const scope = JSON.stringify([user?.role, user?.metaRole, user?.storeId, currentStore.id, currentStore.groupId, terminalStoreId, user?.staffId,
    terminalUser?.userCode, isAdmin, canSwitchStores, user?.permissions, state.settings.visibility]);
  return <InventoryPage key={scope} />;
}

function InventoryPage() {
  const {
    state,
    ready: inventoryReady,
    loadPhase,
    stores,
    currentStore,
    upsertProduct,
    upsertProductPriceOverride,
    patchProducts,
    archiveProducts,
    restoreProducts,
    mergeProducts,
  } = usePos();
  const [branchPriceOnly, setBranchPriceOnly] = useState(false);
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [catalogueCountOpen, setCatalogueCountOpen] = useState(false);
  const { can, isAdmin, user, terminalUser, terminalStoreId, canSwitchStores } = useAuth();
  const canReviewAssignments = isWebShell() && isAdmin && !terminalStoreId && !!currentStore.id;
  const { visible } = useVisibility();
  // Money columns need the reporting permission *and* the administrator's
  // "show cost & margin" switch for this role.
  const showMoney = can("can_view_cost_margin") && visible("inventory.costColumns");
  const showStockValue = can("can_view_cost_margin") && visible("inventory.stockValue");
  const catalogueVisible = useMemo(() => createCatalogueVisibility(state.settings, state.stores, state.transfers), [state.settings, state.stores, state.transfers]);
  const stockStores = useMemo(() => clusterAvailableStockLocations(stores, {
    currentStoreId: currentStore.id, terminalStoreId, userStoreId: user?.storeId, canSwitchStores,
  }), [stores, currentStore.id, terminalStoreId, user?.storeId, canSwitchStores]);

  const canCreate = can("can_add_new_product");
  const canEditDetails = can("can_edit_product_details");
  const canArchive = can("can_archive_product");
  const canRestore = can("can_restore_product");
  const canPublish = can("can_publish_product");
  const canLinkBarcode = can("can_link_product_barcode");
  const canAdjustStock = can("can_adjust_stock");
  const canPrice = can("can_edit_product_price");

  const canBulk = can("can_bulk_edit_products");
  const canTransfer = can("can_create_transfer") && user?.permissions?.["page:transfers"] !== false;
  const canExport = can("can_view_inventory") && can("can_export_reports");
  const canMerge = can("can_merge_products");
  const canEcom = canUseEcommerceDevice() && state.settings.integrations.ecommerceEnabled !== false && canPublish && visible("inventory.ecommerce");
  const canOpenEditor = canCreate || canEditDetails || canPrice || canAdjustStock || canLinkBarcode;
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Product | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [variantLabel, setVariantLabel] = useState("");
  const [variantCost, setVariantCost] = useState("");
  const [variantPrice, setVariantPrice] = useState("");
  const [selectedIds, setSelected] = useState<string[]>([]);
  const catalogProducts = useMemo(
    () =>
      state.products.filter((product) =>
        catalogueVisible(product, state.currentStoreId),
      ),
    [state.products, catalogueVisible, state.currentStoreId],
  );
  const selected = useMemo(() => {
    if (!selectedIds.length) return [];
    const eligible = new Set(catalogProducts.map(p => p.id));
    return selectedIds.filter(id => eligible.has(id));
  }, [selectedIds, catalogProducts]);
  useEffect(() => { setSelected([]); }, [state.currentStoreId]);
  const [expandedProducts, setExpandedProducts] = useState<string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [savedMerge, setSavedMerge] = useState<{ actorId: string; request: StockHistoryProductMergeRequest } | null>(null);
  const [checkingSavedMerge, setCheckingSavedMerge] = useState(false);
  const mergeActor = user?.staffId ?? terminalUser?.userCode ?? null;
  useEffect(() => {
    const branchId = state.currentStoreId;
    if (!canMerge || !mergeActor) return;
    let live = true;
    void loadProductMergeClient()
      .then(({ readPendingProductMerge }) => live ? readPendingProductMerge(branchId, mergeActor) : null)
      .then(request => {
        if (live) setSavedMerge(request ? { actorId: mergeActor, request } : null);
      }).catch(error => {
        if (live) notifyError(error, "Reading saved product merge");
      });
    return () => { live = false; };
  }, [canMerge, mergeActor, mergeOpen, state.currentStoreId]);
  const [exportOpen, setExportOpen] = useState(false);
  const { profile, editable } = usePersonalAppearance();
  const initialHidden = editable ? inventoryDefaultHidden : [];
  const exportView = {
    showMoney, canEcom, personalHidden: profile.tableViews[inventoryTableId] ?? initialHidden,
    rules: (state.settings.visibility?.hidden ?? {}) as Record<string, string[]>,
    role: isAdmin ? "admin" : user?.metaRole ?? user?.role ?? null,
    staffId: user?.staffId ?? null, permissions: user?.permissions,
  };
  const exportColumns = visibleInventoryColumns(exportView);
  const permittedColumns = visibleInventoryColumns({ ...exportView, personalHidden: [] });
  const [unitCostEdit, setUnitCostEdit] = useState<{ ids: string[]; initialTarget: "default" | "selected"; productName?: string } | null>(null);
  const [blocked, setBlocked] = useState<BlockedDelete[]>([]);
  const [deleting, setDeleting] = useState<string[]>([]);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [negativeReviewOpen, setNegativeReviewOpen] = useState(false);
  useEffect(() => { setNegativeReviewOpen(false); }, [currentStore.id]);
  const [allProducts, setAllProducts] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(true);
  const [field, setField] = useState<string | null>(null);
  const [order, setOrder] = useState<InventorySort | null>(null);
  const [terms, setColumnFilters] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<InventoryFilters>(defaultFilters);
  const columnKey = JSON.stringify(exportColumns.map(column => inventoryHeading(column, currentStore.code)));
  const labels = useMemo<string[]>(() => JSON.parse(columnKey), [columnKey]);
  const columnFilters = useMemo(() => Object.fromEntries(Object.entries(terms).filter(
    ([label,term]) => labels.includes(label) && term.trim())), [terms, labels]);
  const sort = order && labels.includes(order.label) ? order : null;
  const tableFilterVersion = currentStore.id;
  const stockFilter = filters.stock;
  const costReviewOnly = showMoney && filters.review;
  const skuFilter = filters.sku;
  const otherLocations = useMemo(() => companyStoreScope(stockStores, currentStore.id).filter(store =>
    !sameBranchId(store.id, currentStore.id) && store.active !== false), [stockStores, currentStore.id]);
  const chips = filterChips(filters, otherLocations);
  const [bulkCategory, setBulkCategory] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [columnControlsTarget, setColumnControlsTarget] = useState<HTMLDivElement | null>(null);
  const campaignTime = useCampaignTime(state.promotions);
  const day = offerDayKey();
  const saleOffers = useMemo(() => itemSaleOffers(state.promotions, day, currentStore.groupId, currentStore.id, campaignTime), [state.promotions, day, currentStore.groupId, currentStore.id, campaignTime]);
  const [duplicateRows, setDuplicateRows] = useState<DuplicateProductCode[]>([]);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const duplicateAuditDone = useRef(false);
  const draftIsExisting = !!draft && state.products.some((product) => product.id === draft.id);
  const draftOffer = draft && saleOffers.get(draft.id);
  const draftPrice = draft && draftOffer && !upToOffer(draftOffer)
    ? itemSalePrice(draft.price, draftOffer.value!) : draft?.price;
  const costRules = state.settings.integrations.totalUnitCost;
  const draftMargin = draft && showMoney ? inventoryUnitMargin(draft, costRules, draftPrice) : null;
  const draftProfit = draft && showMoney && draftPrice !== undefined ? unitProfit(draft, draftPrice, costRules) : null;
  const canChangeDetails = draftIsExisting ? canEditDetails : canCreate;

  const [logTarget, setLogTarget] = useState<Product | null>(null);

  const [skuOverride, setSkuOverride] = useState(false);
  const autoSku = readSkuSettings().mode === "auto";
  const categories = useCategories();
  const units = useUnits();

  /**
   * Names on offer: everything set up in settings that is still active, plus
   * anything products already carry. A retired entry drops out of the list but
   * stays offered on the product that is still filed under it.
   */
  const retired = useMemo(
    () => new Set(categories.filter((c) => !isActive(c)).map((c) => c.name)),
    [categories],
  );
  const offer = (names: Set<string>, keep?: string | null) =>
    [...names].filter((n) => !retired.has(n) || n === keep).sort();

  const categoryNames = useMemo(() => {
    const names = new Set<string>(topCategories(categories).map((c) => c.name));
    catalogProducts.forEach((p) => p.category && names.add(p.category));
    return offer(names, draft?.category);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, catalogProducts, retired, draft?.category]);

  const groupNames = useMemo(() => {
    const names = new Set<string>(groupList(categories).map((c) => c.name));
    catalogProducts.forEach((p) => p.group && names.add(p.group));
    return offer(names, draft?.group);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, catalogProducts, retired, draft?.group]);

  const subNames = useMemo(() => {
    const names = new Set<string>(subCategoryList(categories).map((c) => c.name));
    catalogProducts.forEach((p) => p.subCategory && names.add(p.subCategory));
    return offer(names, draft?.subCategory);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, catalogProducts, retired, draft?.subCategory]);

  // A big catalogue must not be re-scanned on every keystroke or re-render:
  // the search text settles first, then one pass produces the visible rows.
  const settledQuery = useDebounced(query, 200);
  const currentStockColumnQuantity = currentBranchStockColumnQuantity(columnFilters, currentStore.code);
  const skuNeedle = skuFilter.trim().toLowerCase();
  const searchingProducts = Boolean(settledQuery.trim() || skuNeedle || columnFilters.Product?.trim() || columnFilters.SKU?.trim() || columnFilters.Barcode?.trim());
  const searchingBothViews = currentStockColumnQuantity !== null || searchingProducts;
  const rows = useMemo(() => {
    const needle = normaliseProductSearchText(settledQuery);
    const columns = new Set(Object.keys(columnFilters));
    const settings = state.settings.integrations.totalUnitCost;
    const { bounds, categories, groups, subs, location, promotion } = filters;
    const matchLocations = location === "any" ? otherLocations : otherLocations.filter(s => s.id === location);
    const needsSources = columns.has("Other stores");
    const needsCodes = needle || skuNeedle;
    const match = catalogProducts.filter((p) => {
      if (!allProducts && !searchingBothViews && branchInventoryArchived(p, state.currentStoreId) !== showArchived) return false;
      if (categories.length && !categories.includes(p.category)) return false;
      if (groups.length && !groups.includes(p.group ?? "")) return false;
      if (subs.length && !subs.includes(p.subCategory ?? "")) return false;
      const offer = saleOffers.get(p.id);
      if (!matchesOffer(promotion,offer)) return false;
      const sellingPrice = offer && !upToOffer(offer) ? itemSalePrice(p.price, offer.value!) : p.price;
      if (!inRange(bounds.price,sellingPrice)) return false;
      const codes = needsCodes ? productCodes(p) : [];
      if (skuNeedle && !codes.some(code => code.includes(skuNeedle))) return false;
      const branchStock = stockFilter !== "all" || bounds.quantity.some(Boolean) || columns.size ? stockAt(p, state.currentStoreId) : 0;
      if (!inRange(bounds.quantity,branchStock)) return false;
      if (stockFilter === "in" && branchStock <= 0) return false;
      if (stockFilter === "out" && branchStock !== 0) return false;
      if (stockFilter === "low" && !isLowStock(branchStock, p.reorderLevel)) return false;
      if (stockFilter === "negative" && branchStock >= 0) return false;
      if (location && !matchLocations.some(s=>catalogueVisible(p,s.id) && stockAt(p,s.id)>0)) return false;
      if (costReviewOnly && !needsCostReview(p.cost)) return false;
      const margin = showMoney && (columns.has("Margin") || bounds.margin.some(Boolean))
        ? inventoryUnitMargin(p,settings,sellingPrice) : null;
      const profit = showMoney && (columns.has("Profit / unit") || bounds.profit.some(Boolean))
        ? unitProfit(p,sellingPrice,settings) : null;
      if (showMoney && (!inRange(bounds.cost,p.cost) || !inRange(bounds.margin,margin) || !inRange(bounds.profit,profit))) return false;
      if (columns.size) {
        const sources = needsSources ? otherLocations.filter(s=>catalogueVisible(p,s.id) && stockAt(p,s.id)>0) : [];
        const available = displayedStockQuantity(sources.reduce((sum,s)=>sum+stockAt(p,s.id),0));
        const unit = columns.has("Total Unit Cost") ? totalUnitCost(p.cost,p.id,settings) : null;
        const columnValues: Record<string,string> = {
          Product: p.name, SKU: p.sku ?? "", Category:p.category ?? "", "Sub-category":p.subCategory || "—",
          Barcode: columns.has("Barcode") ? [p.barcode, ...(p.barcodes ?? []), ...(p.variants ?? []).map(v=>v.code)].join(" ") : "",
          "Purchase Cost": columns.has("Purchase Cost") ? `${p.cost} ${money(p.cost)} ${needsCostReview(p.cost)?"Review":""}` : "",
          "Total Unit Cost": unit===null ? "—" : `${unit} ${money(unit)} ${settings?.overrides?.[p.id]?"Custom":"Default"}`,
          Price: columns.has("Price") ? `${sellingPrice} ${money(sellingPrice)}` : "",
          Margin: margin===null ? "—" : `${Math.round(margin)}%`,
          "Profit / unit": profit===null ? "—" : `${profit} ${money(profit)}`,
          "On web": p.ecomVisible ? "Yes":"No",
          [`Stock · ${currentStore.code}`]: branchStock<0?"Negative stock":branchStock===0?"Out of stock":"In stock",
          "Other stores": sources.length ? `${available} ${p.unit ?? "pcs"} ${sources.map(s=>s.name+" "+s.code).join(" ")}`:"No available sources",
        };
        if (!inventoryColumnsMatch(columnValues, columnFilters, {
          [`Stock · ${currentStore.code}`]: branchStock, "Other stores": available,
        })) return false;
      }
      return !needle || normaliseProductSearchText(`${p.name} ${codes.join(" ")} ${(p.variants ?? [])
        .map(v=>v.label??"").join(" ")} ${p.category} ${p.group??""} ${p.subCategory??""}`).includes(needle);
    });
    return sortInventory(match,sort,{
      settings,offers:saleOffers,quantity:p=>stockAt(p,currentStore.id),
      other:p=>otherLocations.reduce((sum,s)=>sum+(catalogueVisible(p,s.id)?Math.max(0,stockAt(p,s.id)):0),0),
    });
  }, [catalogProducts, state.settings.integrations.totalUnitCost, catalogueVisible, state.currentStoreId,
    showArchived, allProducts, searchingBothViews, saleOffers, columnFilters, currentStore.code, currentStore.id,
    filters, otherLocations, settledQuery, skuNeedle, stockFilter, costReviewOnly, showMoney, sort]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedProducts = useMemo(
    () => selectedSet.size ? catalogProducts.filter((p) => selectedSet.has(p.id)) : [],
    [catalogProducts, selectedSet],
  );
  const pager = usePagination(rows, 25);
  const duplicatePager = usePagination(duplicateRows, 10);
  const pageRows = inventoryReady ? pager.pageItems : [];
  const selectPage = (checked: boolean | "indeterminate") => {
    const idsOnPage = new Set(pageRows.map(p => p.id));
    setSelected(ids => checked === true ? [...new Set([...ids, ...idsOnPage])] : ids.filter(id => !idsOnPage.has(id)));
  };
  const allShownSelected = pageRows.length > 0 && pageRows.every((p) => selectedSet.has(p.id));

  useEffect(() => {
    if (duplicateAuditDone.current || !inventoryReady || !catalogProducts.length) return;
    duplicateAuditDone.current = true;
    const duplicates = findDuplicateProductCodes(catalogProducts);
    setDuplicateRows(duplicates);
    if (duplicates.length) setDuplicateOpen(true);
  }, [catalogProducts, inventoryReady]);

  function toggle(id: string, on: boolean) {
    setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  function goToTransfers(kind: "transfer" | "request") {
    if (!canTransfer) return;
    if (!selected.length) {
      toast.error("Select at least one product first");
      return;
    }
    navigate({ to: "/transfers", search: { items: selected.join(","), kind } });
  }

  const costReviewCount = useMemo(() => showMoney ? catalogProducts.filter(product =>
    needsCostReview(product.cost)).length : 0, [showMoney, catalogProducts]);
  const branchCounts = useMemo(() => branchInventoryCounts(catalogProducts, currentStore.id), [catalogProducts, currentStore.id]);
  const lowStockCount = useMemo(() => catalogProducts.filter(product => isLowStock(stockAt(product, currentStore.id), product.reorderLevel)).length, [catalogProducts, currentStore.id]);
  const negativeProducts = useMemo(() => negativeStockProducts(catalogProducts, currentStore.id, catalogueVisible), [catalogProducts, currentStore.id, catalogueVisible]);
  const negativePager = usePagination(negativeProducts, 10);
  const negativeWarningCount = searchingBothViews || allProducts
    ? rows.filter(product => stockAt(product, currentStore.id) < 0).length
    : (showArchived ? branchCounts.negative : 0);
  const metrics = useMemo(
    () => inventoryMetrics(catalogProducts, currentStore.id),
    [catalogProducts, currentStore.id],
  );
  const archivedCount = useMemo(
    () => branchCounts.archived,
    [branchCounts.archived],
  );

  const totalUnitCostValue = useMemo(() => {
    if (!showStockValue) return null;
    let value = 0;
    for (const product of catalogProducts) {
      if (product.archived === true) continue;
      const quantity = stockAt(product, currentStore.id);
      if (quantity === 0) continue;
      const cost = totalUnitCost(product.cost, product.id, state.settings.integrations.totalUnitCost);
      if (cost === null) return null;
      value += cost * quantity;
    }
    return value;
  }, [catalogProducts, currentStore.id, state.settings.integrations.totalUnitCost, showStockValue]);

  function exportCatalogue(scope: ProductExportScope | "filtered" | "selected") {
    if (!canExport || !inventoryReady || query !== settledQuery) return;
    if (!exportColumns.length) { toast.info("Choose at least one data column in View."); return; }
    const products = scope === "selected" ? selectedProducts : scope === "filtered" ? rows : scope === "all" ? catalogProducts : catalogProducts.filter(product =>
      branchInventoryArchived(product, currentStore.id) === (scope === "archived"));
    if (!products.length) {
      toast.info("No products match this export choice");
      return;
    }
    setExportOpen(false);
    void inventoryWorkbook(products, {
      ...exportView, currentStore, stores: stockStores, visible: catalogueVisible,
      settings: state.settings.integrations.totalUnitCost, offers: saleOffers,
    }).then(({ XLSX, book }) => {
        XLSX.writeFile(book, `products-${currentStore.code}-${scope}-${new Date().toISOString().slice(0, 10)}.xlsx`);
        toast.success(`Exported ${products.length} products to Excel`);
      })
      .catch(error => notifyError(error, "Exporting products"));
  }

  const tabs = [
    ["Active",branchCounts.active],["Archived",archivedCount],["All",catalogProducts.length],
  ] as const;
  const activeTab = searchingBothViews || allProducts ? 2 : showArchived ? 1 : 0;
  function changeView(index:number, reset=false) {
    setAllProducts(index===2);
    setShowArchived(index===1);
    setSelected([]); pager.setPage(1);
    if (reset) {
      setQuery(""); setFilters(defaultFilters()); setColumnFilters({}); setOrder(null);
    } else if ((index===1 && ["in","low"].includes(stockFilter)) || (index===0 && ["out","negative"].includes(stockFilter))) {
      setFilters({...filters,stock:"all"});
    }
  }
  function applyFilters(next:InventoryFilters) {
    if (next.stock !== "all") {
      setAllProducts(false);
      setShowArchived(next.stock === "out" || next.stock === "negative");
    }
    setSelected([]);
    pager.setPage(1);
    setFilters(next);
  }
  function review(action:"low"|"negative"|"out"|"review"){
    changeView(action==="review"?2:action==="low"?0:1,true);
    setFilters(action==="review"?{...defaultFilters(),review:true}:{...defaultFilters(),stock:action});
  }
  function searchColumn(next:Record<string,string>) {
    setColumnFilters(next); pager.setPage(1); setSelected([]);
  }
  const [templateBusy,setTemplateBusy]=useState(false);
  const controls = {
    initialHidden, filters:columnFilters, search:setField,sort,
    sortBy:(label:string)=>{
      setOrder({label,direction:sort?.label===label&&sort.direction==="asc"?"desc":"asc"});
      pager.setPage(1);
    },
  };
  const canSelect = canTransfer || canBulk || canArchive || canMerge || canExport || (isAdmin && showMoney);
  const allowCostRules = isAdmin && showMoney;
  const canStartCount = canAdjustStock && user?.permissions?.["page:stock"] !== false;
  const canReport = can("can_view_inventory") && user?.permissions?.["page:reports"] !== false;
  const pendingSearch = query!==settledQuery;
  const activeCount = chips.length + Object.keys(columnFilters).length;
  return (
    <AppShell>
      <div className="pos-page-container inventory-workspace">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            <h1 className="text-2xl font-semibold tracking-tight">Inventory</h1>
            <span className="break-words text-sm text-muted-foreground">{currentStore.name}</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" aria-label={summaryOpen?"Hide summary":"Show summary"} aria-expanded={summaryOpen} onClick={()=>setSummaryOpen(!summaryOpen)}>
              {summaryOpen?<PanelTopClose/>:<PanelTopOpen/>}<span className="hidden lg:inline">{summaryOpen?"Hide":"Show"} summary</span>
            </Button>
            {canReport && <Button variant="outline" size="sm" className="hidden sm:inline-flex" asChild><Link to="/reports/inventory"><History/>Stock report</Link></Button>}
            {canMerge && savedMerge && savedMerge.actorId === mergeActor && savedMerge.request.branchId === state.currentStoreId && (
              <Button variant="outline" size="sm" disabled={checkingSavedMerge} onClick={async () => {
                const { masterId, operationId, roster } = savedMerge.request;
                setCheckingSavedMerge(true);
                try {
                  const held = await mergeProducts(masterId, roster.filter(row => row.id !== masterId).map(row => row.id), operationId);
                  setSavedMerge(current => current?.request.operationId === operationId ? null : current);
                  setSelected([]);
                  if (held.length) setBlocked(held);
                  toast.success("Saved merge confirmed");
                } catch (error) {
                  notifyError(error, "Checking saved product merge");
                } finally {
                  setCheckingSavedMerge(false);
                }
              }}>{checkingSavedMerge ? "Checking saved merge…" : "Check saved merge"}</Button>
            )}
            {allowCostRules && unitCostEdit && <TotalUnitCostDialog open onOpenChange={open => { if (!open) setUnitCostEdit(null); }} selected={unitCostEdit.ids} initialTarget={unitCostEdit.initialTarget} productName={unitCostEdit.productName} />}
            <Dialog open={canExport && exportOpen} onOpenChange={setExportOpen}>
              <DialogContent className="max-w-sm">
                <DialogHeader><DialogTitle>Export products to Excel</DialogTitle></DialogHeader>
                <p className="text-sm text-muted-foreground">
                  Excel includes all matching rows across pages. Choose columns in View.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {exportColumns.map(column => <Badge variant="secondary" key={column}>{inventoryHeading(column, currentStore.code)}</Badge>)}
                  {!exportColumns.length && <p role="alert">Choose at least one data column in View first.</p>}
                </div>
                <fieldset disabled={!exportColumns.length || !inventoryReady || pendingSearch} className="grid min-w-0 gap-2">
                  {!!selected.length&&<Button variant="outline" onClick={()=>exportCatalogue("selected")}>Selected products ({selected.length})</Button>}
                  <Button onClick={() => exportCatalogue("filtered")}>Current results ({rows.length})</Button>
                  <Button variant="outline" onClick={() => exportCatalogue("all")}>All active and archived</Button>
                  <Button variant="outline" onClick={() => exportCatalogue("active")}>Active products</Button>
                  <Button variant="outline" onClick={() => exportCatalogue("active-in-stock")}>Active with stock at this branch</Button>
                  <Button variant="outline" onClick={() => exportCatalogue("archived")}>Archived products only</Button>
                </fieldset>
              </DialogContent>
            </Dialog>

            {canOpenEditor && (
              <Dialog
                open={!!draft}
                onOpenChange={(o) => {
                  setDraft(
                    o
                      ? (draft ??
                          blank(
                            currentStore.id,
                            state.settings.tax.enabled ? state.settings.tax.rate / 100 : 0,
                          ))
                      : null,
                  );
                  if (!o) setBranchPriceOnly(false);
                }}
              >
                {canCreate && (
                  <DialogTrigger asChild>
                    <Button size="sm"
                      onClick={() => {
                        setBranchPriceOnly(false);
                        setDraft(
                          blank(
                            currentStore.id,
                            state.settings.tax.enabled ? state.settings.tax.rate / 100 : 0,
                          ),
                        );
                      }}
                    >
                      <Plus className="size-4" /> New product
                    </Button>
                  </DialogTrigger>
                )}
                <DialogContent className="inventory-editor max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
                  <DialogHeader>
                    <DialogTitle>{draftIsExisting ? "Edit product" : "New product"}</DialogTitle>
                    {!draftIsExisting && <p className="text-sm text-muted-foreground">New products start with 0 units. Receive stock or post an authorized adjustment to change the balance.</p>}
                  </DialogHeader>
                  {draft && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field label="Name" className="sm:col-span-2">
                        <Input
                          disabled={!canChangeDetails}
                          value={draft.name}
                          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        />
                      </Field>
                      <Field label="SKU">
                        <Input
                          disabled={!canChangeDetails}
                          value={draft.sku}
                          readOnly={autoSku && !skuOverride}
                          placeholder={autoSku ? peekSku(state.products.map((p) => p.sku)) : ""}
                          onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
                        />
                        {autoSku && (
                          <button
                            type="button"
                            className="mt-1 text-[11px] text-muted-foreground underline disabled:opacity-50"
                            disabled={!canChangeDetails}
                            onClick={() => setSkuOverride((v) => !v)}
                          >
                            {skuOverride ? "Use automatic number" : "Override this code"}
                          </button>
                        )}
                      </Field>
                      <Field label="Barcode">
                        <Input
                          disabled={!canChangeDetails}
                          value={draft.barcode}
                          onChange={(e) => setDraft({ ...draft, barcode: e.target.value })}
                        />
                      </Field>
                      <Field label="Category">
                        <ThemedSelect
                          disabled={!canChangeDetails}
                          value={draft.category || NONE}
                          ariaLabel="Category"
                          placeholder="Choose a category"
                          onChange={(v) => setDraft({ ...draft, category: v === NONE ? "" : v })}
                          options={pickerOptions(categoryNames, draft?.category)}
                        />
                      </Field>
                      <Field label="Group">
                        <ThemedSelect
                          disabled={!canChangeDetails}
                          value={draft.group || NONE}
                          ariaLabel="Group"
                          placeholder="Choose a group"
                          onChange={(v) => setDraft({ ...draft, group: v === NONE ? "" : v })}
                          options={pickerOptions(groupNames, draft?.group)}
                        />
                      </Field>
                      <Field label="Sub-category">
                        <ThemedSelect
                          disabled={!canChangeDetails}
                          value={draft.subCategory || NONE}
                          ariaLabel="Sub-category"
                          placeholder="Choose a sub-category"
                          onChange={(v) => setDraft({ ...draft, subCategory: v === NONE ? "" : v })}
                          options={pickerOptions(subNames, draft?.subCategory)}
                        />
                      </Field>
                      <Field label="Unit of measure">
                        <ThemedSelect
                          disabled={!canChangeDetails}
                          value={draft.unit ?? "pcs"}
                          onChange={(v) => setDraft({ ...draft, unit: v })}
                          ariaLabel="Unit of measure"
                          options={selectableUnits(units, draft.unit).map((u) => ({
                            value: u.code,
                            label: `${u.code} · ${u.name}${u.allowDecimal ? " (decimal)" : ""}`,
                          }))}
                        />
                      </Field>
                      <Field label="Barcode variants" className="sm:col-span-2">
                        {!!(draft.variants ?? []).length && (
                          <div className="mb-2 overflow-x-auto rounded-md border">
                            <div
                              className={cn(
                                "grid min-w-[680px] items-center gap-2 border-b bg-muted/40 px-2 py-1.5 text-xs font-medium text-muted-foreground",
                                showMoney
                                  ? "grid-cols-[minmax(10rem,1.4fr)_minmax(9rem,1fr)_7rem_7rem_2rem]"
                                  : "grid-cols-[minmax(10rem,1.4fr)_minmax(9rem,1fr)_7rem_2rem]",
                              )}
                            >
                              <span>Barcode</span>
                              <span>Label / variation</span>
                              {showMoney && <span>Purchase Cost</span>}
                              <span>Selling price</span>
                              <span className="sr-only">Remove</span>
                            </div>
                            {(draft.variants ?? []).map((variant) => (
                              <div
                                key={variant.code}
                                className={cn(
                                  "grid min-w-[680px] items-center gap-2 border-b px-2 py-2 last:border-b-0",
                                  showMoney
                                    ? "grid-cols-[minmax(10rem,1.4fr)_minmax(9rem,1fr)_7rem_7rem_2rem]"
                                    : "grid-cols-[minmax(10rem,1.4fr)_minmax(9rem,1fr)_7rem_2rem]",
                                )}
                              >
                                <span className="numeric truncate text-sm" title={variant.code}>
                                  {variant.code}
                                </span>
                                <Input
                                  disabled={!canLinkBarcode}
                                  value={variant.label ?? ""}
                                  aria-label={`Label for ${variant.code}`}
                                  onChange={(event) =>
                                    setDraft({
                                      ...draft,
                                      variants: (draft.variants ?? []).map((entry) =>
                                        entry.code === variant.code
                                          ? { ...entry, label: event.target.value || undefined }
                                          : entry,
                                      ),
                                    })
                                  }
                                />
                                {showMoney && (
                                  <Input
                                    disabled={!canPrice}
                                    className="numeric"
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={variant.cost ?? ""}
                                    placeholder={String(draft.cost)}
                                    aria-label={`Cost for ${variant.code}`}
                                    onChange={(event) =>
                                      setDraft({
                                        ...draft,
                                        variants: (draft.variants ?? []).map((entry) =>
                                          entry.code === variant.code
                                            ? {
                                                ...entry,
                                                cost:
                                                  event.target.value.trim() === ""
                                                    ? undefined
                                                    : Number(event.target.value),
                                              }
                                            : entry,
                                        ),
                                      })
                                    }
                                  />
                                )}
                                <Input
                                  disabled={!canPrice}
                                  className="numeric"
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={variant.price ?? ""}
                                  placeholder={String(draft.price)}
                                  aria-label={`Selling price for ${variant.code}`}
                                  onChange={(event) =>
                                    setDraft({
                                      ...draft,
                                      variants: (draft.variants ?? []).map((entry) =>
                                        entry.code === variant.code
                                          ? {
                                              ...entry,
                                              price:
                                                event.target.value.trim() === ""
                                                  ? undefined
                                                  : Number(event.target.value),
                                            }
                                          : entry,
                                      ),
                                    })
                                  }
                                />
                                <button
                                  type="button"
                                  className="text-lg text-destructive"
                                  aria-label={`Remove variant ${variant.code}`}
                                  disabled={!canLinkBarcode}
                                  onClick={() =>
                                    setDraft({
                                      ...draft,
                                      variants: (draft.variants ?? []).filter(
                                        (entry) => entry.code !== variant.code,
                                      ),
                                    })
                                  }
                                >
                                  ×
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {(draft.barcodes ?? []).map((code) => (
                            <Badge
                              key={code}
                              variant="outline"
                              className="numeric gap-1 text-[11px]"
                            >
                              {code}
                              <button
                                type="button"
                                className="text-destructive"
                                aria-label={`Remove barcode ${code}`}
                                disabled={!canLinkBarcode}
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    barcodes: (draft.barcodes ?? []).filter((b) => b !== code),
                                  })
                                }
                              >
                                ×
                              </button>
                            </Badge>
                          ))}
                        </div>
                        <div
                          className={cn(
                            "mt-1 grid grid-cols-1 gap-2",
                            showMoney
                              ? "sm:grid-cols-[minmax(12rem,1.5fr)_minmax(9rem,1fr)_7rem_7rem]"
                              : "sm:grid-cols-[minmax(12rem,1.5fr)_minmax(9rem,1fr)_7rem]",
                          )}
                        >
                          <Input
                            disabled={!canLinkBarcode}
                            value={aliasDraft}
                            placeholder="Scan or type another barcode for this item"
                            onChange={(e) => setAliasDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key !== "Enter") return;
                              e.preventDefault();
                              const code = aliasDraft.trim();
                              if (!code) return;
                              const problem = checkCodeAvailable(state.products, code, draft.id);
                              if (problem) {
                                toast.error(problem);
                                return;
                              }
                              setDraft({
                                ...draft,
                                variants: [
                                  ...(draft.variants ?? []).filter((v) => v.code !== code),
                                  {
                                    code,
                                    label: variantLabel.trim() || undefined,
                                    cost:
                                      showMoney && variantCost.trim() !== ""
                                        ? Number(variantCost)
                                        : undefined,
                                    price:
                                      variantPrice.trim() !== "" ? Number(variantPrice) : undefined,
                                  },
                                ],
                              });
                              setAliasDraft("");
                              setVariantLabel("");
                              setVariantCost("");
                              setVariantPrice("");
                            }}
                          />
                          <Input
                            disabled={!canLinkBarcode}
                            value={variantLabel}
                            placeholder="Label (colour, size, pack)"
                            onChange={(e) => setVariantLabel(e.target.value)}
                          />
                          {showMoney && (
                            <Input
                              disabled={!canPrice}
                              type="number"
                              min="0"
                              step="0.01"
                              value={variantCost}
                              placeholder={`Cost (${draft.cost})`}
                              aria-label="Variation cost"
                              className="numeric"
                              onChange={(event) => setVariantCost(event.target.value)}
                            />
                          )}
                          <Input
                            disabled={!canPrice}
                            type="number"
                            min="0"
                            step="0.01"
                            value={variantPrice}
                            placeholder={`Selling (${draft.price})`}
                            aria-label="Variation selling price"
                            className="numeric"
                            onChange={(event) => setVariantPrice(event.target.value)}
                          />
                        </div>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          Press Enter in the barcode box to add. Codes already used anywhere in the
                          catalogue are refused, and every variant scans to this product.
                        </p>
                      </Field>
                      <Field label="Price">
                        <Input
                          disabled={!canPrice}
                          className="numeric"
                          value={draft.price}
                          onChange={(e) =>
                            setDraft({ ...draft, price: Number(e.target.value) || 0 })
                          }
                        />
                      </Field>
                      <Field label="Tax rate (%)">
                        <Input
                          disabled={!canPrice || branchPriceOnly}
                          className="numeric"
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          value={Number((draft.taxRate * 100).toFixed(4))}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              taxRate:
                                Math.min(100, Math.max(0, Number(e.target.value) || 0)) / 100,
                            })
                          }
                        />
                      </Field>
                      {canEcom && (
                      <Field label="E-com price">
                        <Input
                          disabled={!canPrice}
                          className="numeric"
                          value={draft.ecomPrice ?? 0}
                          onChange={(e) =>
                            setDraft({ ...draft, ecomPrice: Number(e.target.value) || 0 })
                          }
                        />
                      </Field>
                      )}
                      {state.products.some((product) => product.id === draft.id) && (
                        <Field label="Price scope" className="sm:col-span-2">
                          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                            <div>
                              <p className="text-sm font-medium">
                                Use these prices only at {currentStore.name}
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                Keeps the global product price unchanged. Only permitted prices are saved in this mode.
                              </p>
                            </div>
                            <Switch
                              disabled={!canPrice}
                              checked={branchPriceOnly}
                              onCheckedChange={setBranchPriceOnly}
                            />
                          </div>
                        </Field>
                      )}
                      {showMoney && (
                        <Field label="Purchase Cost">
                          <Input
                            disabled={!canPrice || branchPriceOnly}
                            className="numeric"
                            value={draft.cost}
                            onChange={(e) =>
                              setDraft({ ...draft, cost: Number(e.target.value) || 0 })
                            }
                          />
                        </Field>
                      )}
                      <Field label={`Stock · ${currentStore.code}`}>
                        <output aria-label={`Stock at ${currentStore.code}`} className="numeric flex h-10 items-center rounded-lg border bg-muted/40 px-3">{stockAt(draft, currentStore.id)}</output>
                        <p className="text-xs text-muted-foreground">View only. Add stock through purchases; use transfers or authorized stock adjustments for corrections.</p>
                      </Field>
                      <Field label="Reorder level">
                        <Input
                          disabled={!canEditDetails}
                          className="numeric"
                          value={draft.reorderLevel}
                          onChange={(e) =>
                            setDraft({ ...draft, reorderLevel: Number(e.target.value) || 0 })
                          }
                        />
                      </Field>
                      {showMoney && (
                        <div className="col-span-full flex flex-wrap justify-between gap-3 rounded-xl bg-primary/5 p-3 text-sm" aria-live="polite">
                          <span>Effective price <b>{money(draftPrice ?? draft.price)}</b></span>
                          <span>Margin <b>{draftMargin == null ? "—" : `${draftMargin.toFixed(1)}%`}</b></span>
                          <span>Profit / unit <b>{draftProfit == null ? "—" : money(draftProfit)}</b></span>
                        </div>
                      )}
                    </div>
                  )}
                  <DialogFooter>
                    <Button
                      disabled={
                        draftIsExisting
                          ? branchPriceOnly
                            ? !canPrice
                            : !(canChangeDetails || canPrice || canAdjustStock || canLinkBarcode)
                          : !canCreate
                      }
                      onClick={async () => {
                        if (draftIsExisting && draft && !catalogueVisible(draft, state.currentStoreId)) {
                          toast.error("This product is not in the selected branch's catalogue", { description: "Switch back to its branch before saving these changes." });
                          return;
                        }
                        if (!draft?.name.trim()) {
                          toast.error("Product name is required");
                          return;
                        }
                        const codeProblems = branchPriceOnly
                          ? []
                          : productCodeProblems(state.products, draft);
                        if (codeProblems.length) {
                          toast.error("SKU or barcode is already in use", {
                            description: codeProblems.join(" "),
                          });
                          return;
                        }
                        try {
                          const sku =
                            draft.sku.trim() ||
                            (autoSku
                              ? await nextSku(state.products.map((p) => p.sku), {
                                  storeId: currentStore.id,
                                  terminalId: localTerminalId(),
                                })
                              : "");
                          // Saved only once the write is confirmed stored.
                          let target;
                          if (branchPriceOnly) {
                            // prettier-ignore -- security regression test asserts this scoped write signature.
                            target = await upsertProductPriceOverride(
                              draft.id,
                              draft.price,
                              canEcom ? draft.ecomPrice : undefined,
                            );
                          } else {
                            target = await upsertProduct({ ...draft, sku }, { catalogOnly: true, includeEcommerce: canEcom, includeCost: showMoney });
                          }
                          setDraft(null);
                          setBranchPriceOnly(false);
                          setSkuOverride(false);
                          toast.success(`Product saved — ${commitLabel(target).toLowerCase()}`);
                        } catch (e) {
                          notifyError(e, "Saving the product");
                        }
                      }}
                    >
                      Save product
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </header>
        {inventoryReady && summaryOpen && <InventoryOverview metrics={metrics} activeCount={branchCounts.active} archivedCount={archivedCount}
          negative={branchCounts.negative} low={lowStockCount} showValue={showStockValue}
          unitValue={totalUnitCostValue} review={costReviewCount}
          select={action=>{
            if(action==="categories")return setAdvanced(true);
            if(action==="active"||action==="archived"||action==="all")return changeView(action==="active"?0:action==="archived"?1:2,true);
            review(action);
          }}/>}
        <Dialog open={negativeReviewOpen} onOpenChange={setNegativeReviewOpen}>
          <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader><DialogTitle>Negative stock · {currentStore.name}</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">Review these {negativeProducts.length} products at this branch. Count the physical stock before posting a correction; no quantity changes here.</p>
            <Table clientDataControls={false}>
              <TableHeader><TableRow><TableHead>Product</TableHead><TableHead className="text-right">Current stock</TableHead></TableRow></TableHeader>
              <TableBody>{negativePager.pageItems.map(product => <TableRow key={product.id}><TableCell>{product.name}<span className="block text-xs text-muted-foreground">{product.sku}</span></TableCell><TableCell className="text-right text-destructive">{stockAt(product, currentStore.id)}</TableCell></TableRow>)}</TableBody>
            </Table>
            <TablePagination {...negativePager} onPage={negativePager.setPage} onPageSize={negativePager.setPageSize} label="negative-stock products" />
            {!canStartCount && <p className="text-sm text-muted-foreground">Stock corrections require Stock Operations access and the Adjust / recount stock permission. Ask an authorized user to review the physical count.</p>}
            <DialogFooter><Button variant="outline" onClick={() => setNegativeReviewOpen(false)}>Close</Button>{canStartCount && <Button disabled={!negativeProducts.length} onClick={() => { setNegativeReviewOpen(false); void navigate({ to: "/stock-operations", search: { review: "negative", branch: currentStore.id } }); }}>Start stock count</Button>}</DialogFooter>
          </DialogContent>
        </Dialog>

        <InventoryFilterPanel value={filters} open={advanced} changeOpen={setAdvanced} apply={applyFilters}
          locations={otherLocations} permitted={permittedColumns} choices={{categories:categoryNames,groups:groupNames,subs:subNames}}/>
        {field && labels.includes(field) && <InventoryColumnSearch field={field} labels={labels} terms={columnFilters}
          apply={searchColumn} close={()=>setField(null)} sort={sort} sortBy={next=>{setOrder(next);pager.setPage(1)}}/>}

        {canSelect && selected.length > 0 && (
          <div className="inventory-selection-bar flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-card p-3 shadow-sm">
            <p className="text-sm">
              <span className="numeric font-semibold">{selected.length}</span> product
              {selected.length > 1 ? "s" : ""} selected
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setSelected([])}>
                Clear
              </Button>
              {allowCostRules&&<Button variant="outline" size="sm" onClick={()=>setUnitCostEdit({ids:selected,initialTarget:"selected"})}><Calculator/>Unit cost</Button>}
              {canTransfer&&<><Button variant="outline" size="sm" onClick={() => goToTransfers("request")}>
                <Inbox className="size-4" /> Request selected
              </Button>
              <Button size="sm" onClick={() => goToTransfers("transfer")}>
                <ArrowLeftRight className="size-4" /> Transfer selected
              </Button></>}
              {canBulk && (
                <>
                  <Input
                    value={bulkCategory}
                    onChange={(e) => setBulkCategory(e.target.value)}
                    placeholder="Move to category…"
                    className="h-8 w-44"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={bulkSaving}
                    onClick={async () => {
                      const name = bulkCategory.trim();
                      if (!name) return toast.error("Type the category to move them to");
                      setBulkSaving(true);
                      try {
                        await patchProducts(selected, { category: name });
                        setBulkCategory("");
                        toast.success(`${selected.length} products moved to ${name}`);
                      } catch (error) {
                        notifyError(error, "Updating product categories");
                      } finally {
                        setBulkSaving(false);
                      }
                    }}
                  >
                    Apply category
                  </Button>
                </>
              )}
              {canMerge && selected.length > 1 && (
                <Button size="sm" variant="outline" onClick={() => setMergeOpen(true)}>
                  <Combine className="size-4" /> Merge duplicates
                </Button>
              )}
              {canArchive && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={deleting.length > 0}
                  onClick={async () => {
                    setDeleting(selected);
                    try {
                      await archiveProducts(selected);
                      toast.success(
                        `${selected.length} product${selected.length > 1 ? "s" : ""} archived`,
                      );
                      setSelected([]);
                    } catch (error) {
                      notifyError(error, "Archiving selected products");
                    } finally {
                      setDeleting([]);
                    }
                  }}
                >
                  <Archive className="size-4" />
                  {deleting.length > 1 ? "Archiving…" : "Archive selected globally"}
                </Button>
              )}
            </div>
          </div>
        )}

        {assignmentOpen && canReviewAssignments && <CatalogueAssignmentDialog key={currentStore.id}
          branchId={currentStore.id} branchName={currentStore.name} onClose={() => setAssignmentOpen(false)} />}
        <Dialog open={catalogueCountOpen} onOpenChange={setCatalogueCountOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogHeader><DialogTitle>Verify catalogue totals</DialogTitle></DialogHeader>
            <InventoryDatabaseCatalogue key={currentStore.id} currentStoreId={currentStore.id}
              locations={catalogueCountLocations(stores, terminalStoreId || user?.storeId || currentStore.id, canSwitchStores && !terminalStoreId)}
              scope={user?.staffId ?? ""} />
          </DialogContent>
        </Dialog>
        {!inventoryReady&&<InventoryCatalogueStatus ready={inventoryReady} loadPhase={loadPhase} activeCount={branchCounts.active} archivedCount={archivedCount} />}
        <div className="inventory-panel rounded-2xl border border-border bg-card shadow-sm">
          <div className="inv-tabs">
            {tabs.map(([label,count],index)=><button key={label} disabled={searchingBothViews}
              title={searchingBothViews?"Clear product or exact stock searches to switch views":index===1?"Show archived":index===0?"Show active":"Show all"}
              aria-pressed={activeTab===index} onClick={()=>changeView(index)}>
              {label} {inventoryReady&&<span>{count.toLocaleString()}</span>}
            </button>)}
            <small className="ml-auto hidden text-muted-foreground sm:block" role="status">{inventoryReady?`${rows.length.toLocaleString()} matching products`:"Loading products…"}</small>
          </div>
          <div className="inv-tools">
            <div className="inv-search">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
              <Input type="search" value={query} onChange={e=>{setQuery(e.target.value);setSelected([]);pager.setPage(1)}}
                aria-label="Search products" placeholder="Search products, SKU or barcode" className="h-10 pl-9 pr-12"/>
              {!!labels.length&&<Button size="icon" variant="ghost" className="absolute right-1 top-1/2 size-8 -translate-y-1/2"
                title="Search a column" aria-label="Search a column" onClick={()=>setField(labels.includes("Product")?"Product":labels[0])}><SearchCheck/></Button>}
            </div>
            <Button variant={activeCount?"secondary":"outline"} aria-label="Advanced product filters" onClick={()=>setAdvanced(true)}><SlidersHorizontal/> Filters{activeCount?` (${activeCount})`:""}</Button>
            <div ref={setColumnControlsTarget} className="inv-view"/>
            {canExport&&<Button variant="outline" aria-label="Export to Excel" disabled={!inventoryReady||pendingSearch} onClick={()=>setExportOpen(true)}><Download/><span className="hidden xl:inline">Export</span> Excel</Button>}
            {/* Actions can open a modal. Only the destination dialog should lock background clicks. */}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild><Button variant="outline" aria-label="Inventory actions"><MoreHorizontal/>Actions</Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="inventory-actions-menu max-h-[min(80dvh,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl p-2">
                {(canBulk||canExport)&&<DropdownMenuLabel>Excel</DropdownMenuLabel>}
                {canBulk&&<>
                  <DropdownMenuItem onSelect={()=>setImportOpen(true)}><FileUp/>Import from Excel</DropdownMenuItem>
                  <DropdownMenuItem disabled={templateBusy} onSelect={async()=>{
                    setTemplateBusy(true);
                    try { await downloadInventoryTemplate(); }
                    catch(error){notifyError(error,"Downloading the Excel template")}
                    finally{setTemplateBusy(false)}
                  }}><FileDown/>Download template</DropdownMenuItem>
                </>}
                {canExport&&<DropdownMenuItem disabled={!inventoryReady||pendingSearch} onSelect={()=>setExportOpen(true)}><FileSpreadsheet/>Export to Excel</DropdownMenuItem>}
                {(canBulk||canExport)&&<DropdownMenuSeparator/>}
                <DropdownMenuLabel>Catalogue management</DropdownMenuLabel>
                <DropdownMenuItem disabled={!inventoryReady} onSelect={()=>{
                  const duplicates=findDuplicateProductCodes(catalogProducts);
                  setDuplicateRows(duplicates);
                  if(!duplicates.length)toast.success("No duplicate SKU or barcode values found");
                  else setDuplicateOpen(true);
                }}><Copy/>Check duplicate codes</DropdownMenuItem>
                {(isWebShell()||hasFeature("localDb"))&&currentStore.id&&<DropdownMenuItem onSelect={()=>setCatalogueCountOpen(true)}><CheckCheck/>Verify catalogue totals</DropdownMenuItem>}
                {canReviewAssignments&&<DropdownMenuItem onSelect={()=>setAssignmentOpen(true)}><ListChecks/>Review catalogue assignments</DropdownMenuItem>}
                {showMoney && (costReviewCount > 0 || costReviewOnly || allowCostRules) && <><DropdownMenuSeparator/><DropdownMenuLabel>Cost management</DropdownMenuLabel></>}
                {showMoney && (costReviewCount > 0 || costReviewOnly) && <DropdownMenuItem onSelect={()=>costReviewOnly?applyFilters({...filters,review:false}):review("review")}>
                  <Calculator/>{costReviewOnly?"Clear cost review":`Review costs · ${costReviewCount}`}
                </DropdownMenuItem>}
                {allowCostRules&&<DropdownMenuItem onSelect={()=>setUnitCostEdit({ids:selected,initialTarget:selected.length?"selected":"default"})}><SlidersHorizontal/>Total Unit Cost rules</DropdownMenuItem>}
                {(canReport||canTransfer||negativeProducts.length>0)&&<><DropdownMenuSeparator/><DropdownMenuLabel>Inventory tools</DropdownMenuLabel></>}
                {canReport&&<DropdownMenuItem asChild><Link to="/reports/inventory"><History/>Stock report</Link></DropdownMenuItem>}
                {negativeProducts.length>0&&<DropdownMenuItem onSelect={()=>setNegativeReviewOpen(true)}><Boxes/>Review negative stock</DropdownMenuItem>}
                {canTransfer&&<DropdownMenuItem asChild><Link to="/transfers"><ArrowLeftRight/>Stock transfers</Link></DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {(activeCount>0||sort||query)&&<div className="flex min-w-0 flex-wrap items-center gap-2 px-3 pb-2">
            {chips.map(({label,clear},index)=><Button key={index} size="sm" variant="secondary" className="h-auto max-w-full whitespace-normal break-all" onClick={()=>applyFilters(clear)}>{label}<X/></Button>)}
            {Object.entries(columnFilters).map(([name,term])=><span className="flex max-w-full items-center rounded-lg bg-primary/10 text-xs text-primary" key={name}>
              <button className="break-all p-2" onClick={()=>setField(name)}>{name} · {term}</button>
              <button className="p-2" aria-label={`Clear ${name} column`} onClick={()=>{const next={...columnFilters};delete next[name];searchColumn(next)}}><X className="size-4"/></button>
            </span>)}
            {sort&&<Button size="sm" variant="ghost" onClick={()=>setOrder(null)}>{sort.label} {sort.direction==="asc"?"↑":"↓"}<X/></Button>}
            <Button size="sm" variant="ghost" className="text-primary" onClick={()=>changeView(0,true)}>Clear all</Button>
          </div>}
          {searchingBothViews&&<p role="status" className="px-4 pb-2 text-xs text-muted-foreground">Searching Active and Archive at {currentStore.name}. Other filters still apply.</p>}
          {costReviewOnly&&<p role="status" className="px-4 pb-2 text-xs text-muted-foreground">Review missing, zero or invalid costs. A free item may have zero cost.</p>}
          {negativeWarningCount>0&&<div role="status" className="flex flex-wrap items-center gap-2 px-4 pb-2 text-xs text-destructive">
            Warning: {negativeWarningCount} products have negative stock. <Button variant="outline" size="sm" onClick={()=>setNegativeReviewOpen(true)}>Review negative stock</Button>
          </div>}
          {canSelect && pageRows.length > 0 && (
            <label className="inv-select-page items-center gap-2 px-4 pb-2 text-sm">
              <Checkbox checked={allShownSelected} onCheckedChange={selectPage} aria-label="Select page" />
              Select page
            </label>
          )}
          <div className="inventory-results">
          <Table key={tableFilterVersion} tableId="routes/inventory#1" className="inventory-products" columnControls layoutControls controlsTarget={columnControlsTarget} catalogue={controls} onColumnFiltersChange={setColumnFilters}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  {canSelect && <Checkbox
                    checked={allShownSelected}
                    onCheckedChange={selectPage}
                    aria-label="Select all products"
                  />}
                </TableHead>
                <TableHead className="min-w-24">Product</TableHead>
                <TableHead className="min-w-24">SKU</TableHead>
                <TableHead className="min-w-28">Barcode</TableHead>
                <TableHead className="min-w-24">Category</TableHead>
                <TableHead className="min-w-24">Sub-category</TableHead>
                {showMoney && <TableHead className="min-w-24 text-right" title="Supplier purchase cost before freight or overhead">Purchase Cost</TableHead>}
                {showMoney && <TableHead className="min-w-28 text-right" title="Estimated purchase cost plus allocated charges and overhead">Total Unit Cost</TableHead>}
                <TableHead className="min-w-24 text-right">Price</TableHead>
                {showMoney && <TableHead className="min-w-24 text-right" title="Selling price less Total Unit Cost, divided by selling price">Margin</TableHead>}
                {showMoney && <TableHead className="min-w-28 text-right" title="Selling price minus total unit cost">Profit / unit</TableHead>}
                {canEcom && <TableHead className="min-w-24 text-center">On web</TableHead>}
                <TableHead className="min-w-24 text-center">Stock · {currentStore.code}</TableHead>
                <TableHead className="min-w-24 text-center">Other stores</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map((p) => {
                const offer = saleOffers.get(p.id);
                const sellingPrice = offer && !upToOffer(offer) ? itemSalePrice(p.price, offer.value!) : p.price;
                const margin = inventoryUnitMargin(p, state.settings.integrations.totalUnitCost, sellingPrice);
                const profit = showMoney ? unitProfit(p, sellingPrice, state.settings.integrations.totalUnitCost) : null;
                return <TableRow key={p.id} data-expanded={expandedProducts.includes(p.id)}>
                  <TableCell className="inventory-selection">
                    {canSelect&&<Checkbox
                      checked={selectedSet.has(p.id)}
                      onCheckedChange={(v) => toggle(p.id, !!v)}
                      aria-label={`Select ${p.name}`}
                    />}
                  </TableCell>
                  <TableCell className="inventory-name">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded-xl bg-primary/10 p-2 text-primary"><Boxes className="size-4"/></span>
                      <button
                        className="text-left font-medium hover:text-primary"
                        disabled={!canEditDetails && !canPrice && !canAdjustStock && !canLinkBarcode}
                        onClick={() => {
                          setBranchPriceOnly(false);
                          setDraft(p);
                        }}
                      >
                        {p.name}
                      </button>
                    </div>
                  </TableCell>
                  <TableCell className="numeric text-xs">{p.sku}</TableCell>
                  <TableCell className="numeric text-xs">{p.barcode}</TableCell>
                  <TableCell className="inventory-extra text-muted-foreground">{p.category}</TableCell>
                  <TableCell className="inventory-extra text-muted-foreground">{p.subCategory || "—"}</TableCell>
                  {showMoney && (
                    <TableCell className="inventory-extra numeric text-right">{Number.isFinite(p.cost) ? money(p.cost) : "—"}{needsCostReview(p.cost) && <span className="ml-1 text-xs text-warning" title="Cost is missing, zero or invalid. Zero may be intentional.">Review</span>}</TableCell>
                  )}
                  {showMoney && <TableCell className="numeric text-right">
                    {totalUnitCost(p.cost, p.id, state.settings.integrations.totalUnitCost) === null ? "—" : money(totalUnitCost(p.cost, p.id, state.settings.integrations.totalUnitCost)!)}
                    <span className="block text-[10px] text-muted-foreground">{state.settings.integrations.totalUnitCost?.overrides?.[p.id] ? "Custom" : "Default"}</span>
                  </TableCell>}
                  <TableCell className="numeric text-right">
                    {offer && upToOffer(offer) && <strong>{money(sellingPrice)}</strong>}
                    {offer ? <details>
                      <summary className="cursor-pointer text-primary">{upToOffer(offer) ? `Up to ${offer.value}% off` : `On sale · ${money(sellingPrice)}`}</summary>
                      <span>{offer.name} · {upToOffer(offer) ? "Up to " : ""}{offer.value}% off {money(p.price)}
                        {offer.saleCampaign?.endsAt && ` · ends ${posCampaignDate(offer.saleCampaign.endsAt)}`}
                        {offer.endDate && ` · through ${offer.endDate}`}</span>
                    </details> : money(p.price)}
                  </TableCell>
                  {showMoney && (
                    <TableCell className="numeric text-right text-accent">
                      {margin === null ? "—" : `${Math.round(margin)}%`}
                    </TableCell>
                  )}
                  {showMoney && <TableCell className="numeric text-right">
                    {profit === null ? "—" : money(profit)}
                  </TableCell>}
                  {canEcom && (
                    <TableCell className="inventory-extra text-center">
                      <Switch
                        checked={!!p.ecomVisible}
                        onCheckedChange={async (v) => {
                          try {
                            await upsertProduct({ ...p, ecomVisible: v });
                            toast.success(
                              `${p.name} ${v ? "published to" : "hidden from"} the web store`,
                            );
                          } catch (e) {
                            notifyError(e, "Updating the web store visibility");
                          }
                        }}
                        aria-label={`E-commerce visibility for ${p.name}`}
                      />
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="flex items-center justify-center gap-1">
                      <Badge
                        variant="outline"
                        className={`numeric justify-center ${
                          stockAt(p, currentStore.id) < 0 ? "border-destructive/50 text-destructive" : stockAt(p, currentStore.id) === 0 || isLowStock(stockAt(p, currentStore.id), p.reorderLevel)
                            ? "border-warning/50 text-warning"
                            : ""
                        }`}
                      >
                        {stockAt(p, currentStore.id)} in stock{stockAt(p, currentStore.id) < 0 && " · Negative stock"}
                      </Badge>
                    </div>
                  </TableCell>
                  <TableCell className="text-center">
                    <OtherSourcesPopover
                      product={p}
                      stores={stockStores.filter(store => catalogueVisible(p, store.id))}
                      currentStoreId={currentStore.id}
                    />
                  </TableCell>
                  <TableCell className="inventory-actions text-right">
                    {exportColumns.some(key => ["Category", "Sub-category", "Purchase Cost", "On web"].includes(key)) && <Button
                      className="inventory-details-toggle"
                      size="sm"
                      variant="ghost"
                      aria-label={`${expandedProducts.includes(p.id) ? "Less" : "More"} details for ${p.name}`}
                      aria-expanded={expandedProducts.includes(p.id)}
                      onClick={() => setExpandedProducts(ids => ids.includes(p.id) ? ids.filter(id => id !== p.id) : [...ids, p.id])}
                    >
                      {expandedProducts.includes(p.id) ? "Less details" : "More details"}
                    </Button>}
                    {isAdmin && showMoney && <Button
                      size="icon"
                      variant="ghost"
                      title={`Edit Total Unit Cost for ${p.name}`}
                      aria-label={`Edit Total Unit Cost for ${p.name}`}
                      onClick={() => setUnitCostEdit({ ids: [p.id], initialTarget: "selected", productName: p.name })}
                    ><Calculator className="size-4" /></Button>}
                    {(canEditDetails || canPrice || canLinkBarcode) && (
                      <Button size="icon" variant="ghost" title="Edit product" aria-label={`Edit product ${p.name}`}
                        onClick={() => { setBranchPriceOnly(false); setDraft(p); }}>
                        <Pencil className="size-4" />
                      </Button>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      title="View activity log"
                      aria-label={`View activity for ${p.name}`}
                      onClick={() => setLogTarget(p)}
                    >
                      <History className="size-4" />
                    </Button>
                    {canArchive && (
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={deleting.includes(p.id)}
                        title={deleting.includes(p.id) ? "Archiving…" : "Archive shared product globally"}
                        aria-label={`Archive shared product globally: ${p.name}`}
                        onClick={async () => {
                          setDeleting((d) => [...d, p.id]);
                          try {
                            await archiveProducts([p.id]);
                            toast.success("Product archived");
                          } catch (error) {
                            notifyError(error, `Archiving ${p.name}`);
                          } finally {
                            setDeleting((d) => d.filter((id) => id !== p.id));
                          }
                        }}
                      >
                        {deleting.includes(p.id) ? (
                          <Loader2 className="size-4 animate-spin text-muted-foreground" />
                        ) : (
                          <Archive className="size-4" />
                        )}
                      </Button>
                    )}
                    {canRestore && p.archived && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label="Restore shared product status"
                        title="Restore shared product status"
                        onClick={() =>
                          void restoreProducts([p.id]).catch((error) =>
                            notifyError(error, "Restoring product"),
                          )
                        }
                      >
                        Restore globally
                      </Button>
                    )}
                  </TableCell>
                </TableRow>;
              })}
            </TableBody>
          </Table>
          </div>
          {inventoryReady&&!rows.length&&<div role="status" className="p-6 text-center text-sm">No matching products. <Button variant="ghost" onClick={()=>changeView(0,true)}>Clear filters</Button></div>}
          <TablePagination
            page={pager.page}
            pageCount={pager.pageCount}
            pageSize={pager.pageSize}
            total={pager.total}
            from={pager.from}
            to={pager.to}
            label="items"
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </div>
      </div>
      {canBulk && <BulkImportDialog open={importOpen} onOpenChange={setImportOpen} />}
      {canMerge && (
        <MergeProductsDialog
          open={mergeOpen}
          products={selectedProducts}
          onOpenChange={setMergeOpen}
          onMerged={() => setSelected([])}
          onBlocked={setBlocked}
        />
      )}
      <ProductDeleteBlockedDialog
        blocked={blocked}
        onClose={() => setBlocked([])}
        onHide={async (ids) => {
          try {
            await archiveProducts(ids);
            setBlocked([]);
            toast.success(`${ids.length > 1 ? "Products" : "Product"} archived — history kept`);
          } catch (error) {
            notifyError(error, "Archiving products");
          }
        }}
      />
      <ItemActivityDrawer showMoney={showMoney} product={logTarget} onClose={() => setLogTarget(null)} />
      <Dialog open={duplicateOpen} onOpenChange={setDuplicateOpen}>
        <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Duplicate SKU and barcode values</DialogTitle>
            <p className="text-sm text-muted-foreground">
              Each code must belong to one product. Open a product to correct its SKU, primary
              barcode, alias, or variant code.
            </p>
          </DialogHeader>
          <Table tableId="routes/inventory#2">
            <TableHeader>
              <TableRow>
                <TableHead>Duplicate code</TableHead>
                <TableHead>Products using it</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {duplicatePager.pageItems.map((entry) => (
                <TableRow key={entry.code}>
                  <TableCell className="font-mono font-medium">{entry.code}</TableCell>
                  <TableCell>{entry.products.map((product) => product.name).join(", ")}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!canEditDetails}
                      title={
                        canEditDetails
                          ? "Edit the first product using this code"
                          : "Edit product details permission required"
                      }
                      onClick={() => {
                        const product = catalogProducts.find(
                          (candidate) => candidate.id === entry.products[0]?.id,
                        );
                        if (product) {
                          setDuplicateOpen(false);
                          setBranchPriceOnly(false);
                          setDraft(product);
                        }
                      }}
                    >
                      Open product
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePagination
            page={duplicatePager.page}
            pageCount={duplicatePager.pageCount}
            pageSize={duplicatePager.pageSize}
            total={duplicatePager.total}
            from={duplicatePager.from}
            to={duplicatePager.to}
            label="duplicate codes"
            onPage={duplicatePager.setPage}
            onPageSize={duplicatePager.setPageSize}
          />
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

function Field({
  label,
  children,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`space-y-1 ${className}`}>
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}
