import { measureFirstScan, useScreenStart, useScreenReady } from "@/lib/screen-timing";
import { useCampaignTime } from "@/lib/use-campaign-time";
import { clearanceApprovalPercent, clearanceBreaches } from "../../electron/shared/clearance-approval.mjs";
import { recordId } from "@/lib/sale-identity";
import { clearanceTerms, priceItemSales, itemSaleOffers, itemSalePrice, upToOffer } from "@/lib/item-sales";
import { posDayKey as offerDayKey } from "@/lib/time-zone";
import { posDateTimeInput, posDateTimeToIso } from "@/lib/time-zone";
import { projectReusableCoupon } from "@/lib/reusable-coupon-code";
import { formatDateTime as posDisplayDateTime, formatDate as posDisplayDate } from "@/lib/time-zone";
import { canOpenDrawer } from "@/lib/receipt-printer";
import { draftTicketId } from "@/lib/session-draft";
import { LegacyExchangeForm } from "@/platforms/web/components/pos/LegacyExchangeForm";
import { isNativeApp, scanOnceNative } from "@/platforms/mobile/camera";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from "@/components/ui/alert-dialog";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { terminalId as posTerminalId } from "@/lib/activity-journal";
import {
  maskSnapshotEmail,
  maskSnapshotPhone,
  snapshotFingerprint,
  type TicketSnapshot,
} from "@/lib/ticket-snapshot";
import { useCart } from "@/lib/register/use-cart";
import { exceedsAvailableStock } from "@/lib/register/stock-guard";
import { useTender } from "@/lib/register/use-tender";
import { isoDaysFromNow, useBookingIntake } from "@/lib/register/use-booking-intake";
import { useCheckout } from "@/lib/register/use-checkout";
import { applyRounding, roundingOf, roundingPaymentMethod, showsRoundingLine } from "@/core/pricing/rounding";
import { usePromotions } from "@/lib/register/use-promotions";
import { exchangePreviewLines, useExchange } from "@/lib/register/use-exchange";
import { removeApprovedDiscount, useRegisterHeldOrders } from "@/lib/register/use-held-orders";
import { shiftIsClosing } from "@/lib/branch-shift-state";
import { TICKET_ACTIONS, logTicketEvent } from "@/lib/ticket-audit";
import {
  BadgeCheck,
  Banknote,
  Minus,
  Plus,
  Printer,
  PrinterX,
  ReceiptText,
  Search,
  ScanBarcode,
  Trash2,
  Gift,
  Vault,
  UserPlus,
  X,
  Repeat,
  Sparkles,
  History,
  CalendarClock,
  Clock3,
  Ellipsis,
  ChevronRight,
  MessageCircle,
  Percent,
  LockKeyhole,
  DollarSign,
  TicketPercent,
  Split,
  Wrench,
  ChefHat,
  PackageSearch,
  ArrowLeft,
  Pencil,
} from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import { commitLabel } from "@/core/api/pos-db";
import { searchMembershipForPos } from "@/lib/membership-service.functions";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { ActionButton } from "@/platforms/web/components/pos/ActionButton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CatalogPanel } from "@/platforms/web/components/pos/CatalogPanel";
import { ColumnResizer, usePanelWidth } from "@/platforms/web/components/pos/ColumnResizer";
import { observeLayout } from "@/lib/observe-layout";
import { ProductSearchDialog } from "@/platforms/web/components/pos/ProductSearchDialog";
import { HeldBillsButton } from "@/platforms/web/components/pos/HeldBillsButton";
import { ScanBar } from "@/platforms/web/components/pos/ScanBar";
import { BookingCartPanel } from "@/platforms/web/components/pos/booking/BookingCartPanel";
import { QuickMemberDialog } from "@/platforms/web/components/pos/QuickMemberDialog";

import { RegisterActionsProvider, type ActionHandlers } from "@/lib/register-actions";
import { readTerminalConfig } from "@/core/activation/terminal-tokens";
import { ZoomCanvas } from "@/platforms/web/components/pos/ZoomCanvas";
import { setTicketDirty } from "@/platforms/windows/desktop-window";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { availableAt, cartTotals, money, stockAt, usePos } from "@/lib/pos-store";
import { variantForBarcode } from "@/lib/product-lookup";
import { reserveBillNumber } from "@/lib/bill-number";
import { useAuth } from "@/lib/pos-auth";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import {
  BOOKING_TIMING_LABELS,
  bookingRulesOf,
  type BookingPaymentTiming,
} from "@/core/types/pos-types";
import { useUserPermissions } from "@/lib/pos-permissions";
import { useVisibility } from "@/lib/ui-visibility";
import { useUiScale } from "@/lib/use-ui-scale";
import { discountLabel, loadMemberVouchers, scopeLabel } from "@/lib/coupons";
import type { IntakeCharge, Member, Sale } from "@/core/types/pos-types";
import { applyCombo, intakeTotals, newJobTag } from "@/lib/booking-charges";
import { TenderSplit } from "@/platforms/web/components/pos/TenderSplit";
import { r2, validateTenders } from "@/core/types/pos-types";
import { registerLineAmounts } from "@/lib/register/line-amounts";
import { tenderIcon } from "@/core/types/payment-types";
import { NO_SALE_REASON_MAX, NO_SALE_REASON_MIN, recordNoSale } from "@/lib/drawer-events";

import { logger } from "@/lib/audit-log";
import { ClearanceCartOffer } from "@/platforms/web/components/pos/ClearanceCartOffer";
import { DiscountPad } from "@/platforms/web/components/pos/DiscountPad";
import { useManagerGate, type GateRequest } from "@/lib/manager-gate";
import { authorizationBinding, approvalForAction, ticketDiscountApprovalPercent, markTicketDiscountApprovals, ticketDiscounts, type TicketDiscount, type AuthPayload } from "@/lib/authorization";
import { lineDiscountTotal } from "@/core/types/pos-types";
import { usePosRules } from "@/lib/pos-rules.tsx";
import { parsePositiveAmount } from "@/core/pricing/amount";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import {
  cancelAuthorizationRequest,
  verifyBusinessAuthorization,
} from "@/lib/authorization-client";
import { giftMatches, reconcileGift } from "@/lib/promotion-gifts";
import { evaluatePromotions, focLine } from "@/lib/pos-promotions";

import { openCashDrawer, printSaleReceipt, saleReceiptPreview } from "@/lib/pos-print";
import { ShiftCloseDialog } from "@/platforms/web/components/pos/ShiftCloseDialog";
import {
  publishDisplay,
  displayRounding,
  toDisplayLine,
  type DisplaySnapshot,
} from "@/lib/customer-display";
import { MemberHistoryDialog } from "@/platforms/web/components/pos/MemberHistoryDialog";
import { TerminalWorkspaceHome } from "@/platforms/web/components/pos/TerminalWorkspaceHome";
import { SellingShortcuts } from "@/platforms/web/components/pos/SellingShortcuts";
import { CardMachineSelect } from "@/platforms/web/components/pos/CardMachineSelect";
import { shouldOpenRegister } from "@/lib/terminal-workspace";
import { createSellingLookup, sellingCodeMatches } from "@/lib/register/product-search";
import { frequentRecentProducts } from "@/lib/standard-pos";

export const Route = createFileRoute("/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { resume?: string; booking?: "general" | "racket"; sell?: boolean } => ({
    ...(typeof search["resume"] === "string" ? { resume: search["resume"] as string } : {}),
    ...(search["booking"] === "general" || search["booking"] === "racket"
      ? { booking: search["booking"] as "general" | "racket" }
      : {}),
    ...(search["sell"] === true || search["sell"] === "1" ? { sell: true } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Register — Retail" },
      {
        name: "description",
        content:
          "Ring up sales, attach members, take cash or card payments, open the drawer and print thermal receipts.",
      },
      { property: "og:title", content: "Register — Retail" },
      { property: "og:description", content: "Fast touch checkout with receipts and members." },
    ],
  }),
  component: RegisterEntry,
});

function RegisterEntry() {
  const { isAdmin, isSupervisor, isCashier, can } = useAuth();
  const search = Route.useSearch();
  return shouldOpenRegister({
    isAdmin,
    isSupervisor,
    isCashier,
    forcedSelling: search.sell && can("can_process_sale"),
    resumeSale: !!search.resume,
    bookingFlow: !!search.booking,
  }) ? (
    <Register />
  ) : (
    <TerminalWorkspaceHome />
  );
}

type AppliedApproval = {
  requestId: string | null;
  actionKey: string;
  approvedPayload: AuthPayload;
  grantToken: string;
  approvedAmount: number | null;
  requestedAmount: number | null;
  requesterDirectLimit: number | null;
  valueUnit: "percent" | "currency" | "quantity" | "number";
  approvedBy: string | null;
  approvedByName: string | null;
  /** Fingerprint after the approved change was applied to the ticket. */
  appliedSnapshotHash: string | null;
};

function Register() {
  const {
    ready: registerReady,
    state,
    activeShift,
    updateBookingSpecs,
    openShift,
    currentStore,
    upsertProduct,
    upsertMember,
  } = usePos();
  const shiftClosing = shiftIsClosing(activeShift);
  const barcodeTimer = useScreenStart("Register lookup ready", !!activeShift && !shiftClosing);
  const productsById = useMemo(() => new Map(state.products.map(product => [product.id, product])), [state.products]);
  useUiScale();
  const { user, can, isAdmin } = useAuth();
  const { requirePermission } = useUserPermissions();
  const { visible, visibleRoute } = useVisibility();
  /** Server-loaded operational rules. Never read from browser storage. */
  const { rules } = usePosRules();
  /**
   * Shared authorisation path: the branch rules decide whether a manager PIN
   * is needed at all, admins are approved without a prompt, and everyone else
   * gets the dialog. Resolves with the signed grant token, or null when the
   * action was refused.
   */
  const { authorize, rules: authorizationRules } = useManagerGate();
  /**
   * The open ticket, filled in below once the totals exist. Sending it with a
   * request lets a remote approver decide on what the cashier can see.
   */
  const currentDraftId = useRef<() => string | null>(() => null);
  const ticketSnapshot = useRef<() => TicketSnapshot | null>(() => null);
  /** Parks the open ticket; filled in once the held-orders hook exists. */
  const parkTicket = useRef<
    ((
      id: string | undefined,
      pending: { requestId: string; snapshotHash?: string },
    ) => Promise<{ id: string } | null>) | null
  >(null);
  const appliedApprovalRef = useRef<AppliedApproval | null>(null);
  const clearancePermit = useRef<{ payload: AuthPayload; snapshotHash: string; actor: string; branch: string;
    amount: number; token: string | null; expires: number; auditId?:string } | null>(null);
  const revokeApprovalDiscountRef = useRef<(approval: AppliedApproval) => void>(() => undefined);
  const [appliedApproval, setAppliedApproval] = useState<AppliedApproval | null>(null);
  const clearAppliedApproval = useCallback(() => {
    appliedApprovalRef.current = null;
    clearancePermit.current = null;
    setAppliedApproval(null);
  }, []);
  const invalidateAppliedApproval = useCallback(
    async (reason: string, revokeDiscount = true) => {
      const approval = appliedApprovalRef.current;
      if (!approval) return true;
      if (revokeDiscount) revokeApprovalDiscountRef.current(approval);
      clearAppliedApproval();
      // A direct/self-PIN approval has no queue request to cancel. Its
      // immutable approval log remains as the truthful historical record.
      if (!approval.requestId) return true;
      const cancelled = await cancelAuthorizationRequest({
        data: {
          ...(await getPosCallerAuth()),
          id: approval.requestId,
          reason,
        },
      }).catch(() => null);
      if (!cancelled?.ok) {
        toast.error(
          (cancelled && "error" in cancelled ? cancelled.error : "") ||
            "The approval was removed from this till but could not be voided in the database",
        );
        return false;
      }
      return true;
    },
    [clearAppliedApproval],
  );
  const askManager = async (request: GateRequest) => {
    let baseSnapshot = ticketSnapshot.current();
    if (baseSnapshot && !baseSnapshot.billNo) {
      try {
        const reserved = await reserveBillNumber(
          currentStore.receiptPrefix?.trim() || currentStore.code || "R",
          state.sales.map((sale) => sale.receiptNo),
          {
            ...(state.settings.integrations.billNumbering ?? {}),
            timeZone: state.settings.integrations.timeZone || undefined,
          },
        );
        setBillNo(reserved);
        baseSnapshot = { ...baseSnapshot, ticketId: reserved, billNo: reserved };
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not reserve a bill number.");
        return null;
      }
    }
    const snapshot = baseSnapshot
      ? {
          ...baseSnapshot,
          ...(request.requestedAmount === undefined || request.requestedAmount === null
            ? {}
            : { requestedValue: request.requestedAmount }),
          requestedLabel: request.title,
        }
      : null;
    const requestedTargetIndex = Number(request.payload?.["target_index"]);
    const requestedTargetLine =
      snapshot && Number.isInteger(requestedTargetIndex)
        ? snapshot.lines[requestedTargetIndex]
        : undefined;
    const payload: AuthPayload = {
      ...(request.payload ?? {}),
      approval_location: "pos_register",
      ...(snapshot?.billNo
        ? {
            bill_no: snapshot.billNo,
            transaction: snapshot.billNo,
          }
        : {}),
      ...(snapshot?.billNo && requestedTargetLine
        ? {
            target_line_key: [
              snapshot.billNo,
              requestedTargetIndex,
              requestedTargetLine.sku,
              requestedTargetLine.qty,
              requestedTargetLine.unitPrice,
            ].join("|"),
          }
        : {}),
    };
    const clearance = request.action === "discount_over_limit" && payload.discount_scope === "clearance";
    const bindClearance = (token: string | null, expires: number, auditId?: string) => {
      if (clearance && snapshot && request.requestedAmount != null) clearancePermit.current = {
        payload, snapshotHash: snapshotFingerprint(snapshot), actor: user?.staffId ?? activeCashier,
        branch: currentStore.id, amount: request.requestedAmount, token, expires, auditId,
      };
    };
    const verifyGrant = async (grantToken: string | null) => {
      const resumedGrant = approvalForAction(request.action, appliedApprovalRef.current);
      const requestedAmount =
        request.requestedAmount ??
        snapshot?.requestedValue ??
        resumedGrant?.requestedAmount ??
        resumedGrant?.approvedAmount ??
        null;
      const result = await verifyBusinessAuthorization({
        data: {
          ...(await getPosCallerAuth()),
          actionKey: request.action,
          storeId: request.storeId ?? currentStore.id,
          payload,
          snapshotHash: snapshot ? snapshotFingerprint(snapshot) : "",
          requestedAmount,
          grantToken,
        },
      });
      if (!result.ok) {
        toast.error(result.error);
        return null;
      }
      if (clearance) {
        if (!result.required || !grantToken) { toast.error("Manager approval is required for this clearance bill."); return null; }
        bindClearance(grantToken, result.grant.exp);
      }
      if (result.required && (!result.grant.requestId || clearance) && request.action === "discount_over_limit") {
        const applied: AppliedApproval = {
          requestId: result.grant.requestId ?? null,
          actionKey: request.action,
          approvedPayload: {
            ...payload,
            approved_amount: result.grant.approvedAmount ?? requestedAmount,
          },
          grantToken: grantToken ?? "",
          approvedAmount: result.grant.approvedAmount ?? requestedAmount,
          requestedAmount,
          requesterDirectLimit: request.requesterDirectLimit ?? null,
          valueUnit: request.valueUnit ?? "number",
          approvedBy: result.grant.approvedBy ?? null,
          approvedByName: result.grant.approvedByName ?? null,
          appliedSnapshotHash: null,
        };
        appliedApprovalRef.current = applied;
        setAppliedApproval(applied);
      }
      return grantToken ?? "";
    };
    const resumedGrant = appliedApprovalRef.current;
    if (resumedGrant?.grantToken && resumedGrant.actionKey === request.action) {
      const approvedPayloadForMatch = Object.fromEntries(
        Object.entries(resumedGrant.approvedPayload).filter(([key]) => key !== "approved_amount"),
      ) as AuthPayload;
      const requestedAmount =
        request.requestedAmount ?? snapshot?.requestedValue ?? resumedGrant.requestedAmount ?? null;
      const payloadMatches =
        authorizationBinding(payload) === authorizationBinding(approvedPayloadForMatch);
      const amountMatches =
        resumedGrant.approvedAmount === null ||
        (requestedAmount !== null && requestedAmount <= resumedGrant.approvedAmount);
      if (payloadMatches && amountMatches) {
        const verified = await verifyGrant(resumedGrant.grantToken);
        if (verified === null) revokeApprovalDiscountRef.current(resumedGrant);
        if (!clearance || verified === null) clearAppliedApproval();
        return verified;
      }
      revokeApprovalDiscountRef.current(resumedGrant);
      clearAppliedApproval();
    }
    const heldOrderId = snapshot
      ? currentDraftId.current() ?? draftTicketId(currentStore.id, snapshot.billNo || snapshot.ticketId)
      : undefined;
    const res = await authorize({
      ...request,
      payload,
      ...(snapshot ? { snapshot } : {}),
      ...(heldOrderId ? { heldOrderId } : {}),
      ...(request.requestedAmount === undefined && snapshot?.requestedValue !== undefined
        ? { requestedAmount: snapshot.requestedValue }
        : {}),
    });
    // A queued action must not hold the till hostage: the ticket is parked
    // exactly as the approver sees it and the next customer can be served.
    if (res.pendingRequestId) {
      const parked = await parkTicket.current?.(heldOrderId, {
        requestId: res.pendingRequestId,
        ...(snapshot ? { snapshotHash: snapshotFingerprint(snapshot) } : {}),
      });
      if (parked) {
        toast.info("Ticket parked while it waits for approval", {
          description: "Pick it up from Hold tickets once the decision arrives.",
        });
      }
    }
    if (res.ok && res.offlineApproval) {
      if (request.action === "discount_over_limit") {
        const requestedAmount = request.requestedAmount ?? snapshot?.requestedValue ?? null;
        const applied: AppliedApproval = {
          requestId: null,
          actionKey: request.action,
          approvedPayload: { ...payload, approved_amount: requestedAmount },
          grantToken: "",
          approvedAmount: requestedAmount,
          requestedAmount,
          requesterDirectLimit: request.requesterDirectLimit ?? null,
          valueUnit: request.valueUnit ?? "number",
          approvedBy: res.offlineApproval.id,
          approvedByName: res.offlineApproval.name,
          appliedSnapshotHash: null,
        };
        appliedApprovalRef.current = applied;
        setAppliedApproval(applied);
      }
      bindClearance(null, Date.now() + 5 * 60_000, res.offlineApproval.auditId);
      return `offline-pin:${res.offlineApproval.id}`;
    }
    // A gate that is switched off returns ok with no token — still a "go".
    return res.ok ? verifyGrant(res.grantToken) : null;
  };
  const requireCartPermission = async (flag: string) => {
    const governed = {
      can_void_cart: [
        "void_cart",
        "Authorise bill void",
        "Voiding this bill requires authorisation.",
      ],
      can_delete_line: [
        "void_line",
        "Authorise line void",
        "Removing this line requires authorisation.",
      ],
      can_reduce_qty: [
        "reduce_qty",
        "Authorise quantity reduction",
        "Reducing this quantity requires authorisation.",
      ],
    } as const;
    const match = governed[flag as keyof typeof governed];
    if (!match) return requirePermission(flag);
    const [action, title, reason] = match;
    if ((authorizationRules[action]?.mode ?? "none") === "none") {
      return requirePermission(flag);
    }
    return (
      (await askManager({
        action,
        title,
        reason,
        storeId: currentStore.id,
        requestedBy: user?.staffId ?? user?.name ?? null,
      })) !== null
    );
  };
  const [closeShiftDialogId, setCloseShiftDialogId] = useState<string | null>(null);
  const checkingCloseRef = useRef(false);
  const [checkingClose, setCheckingClose] = useState(false);
  const canDiscount = can("can_give_discount");
  const [discountOverride, setDiscountOverride] = useState(false);
  const discountAllowed = canDiscount || discountOverride;
  async function unlockDiscounts() {
    if (discountAllowed) return true;
    const ok = await requirePermission("can_give_discount");
    if (ok) setDiscountOverride(true);
    return ok;
  }
  const canRefund = can("can_process_refund");
  const [query, setQuery] = useState("");
  const [productSearchOpen, setProductSearchOpen] = useState(false);
  /** Narrow-window product browser. */
  const [catalogOpen, setCatalogOpen] = useState(false);
  /** Code that failed to resolve, shown in the search dialog. */
  const [unknownCode, setUnknownCode] = useState<string | null>(null);
  const [printThisBill, setPrintThisBill] = useState(true);
  /** The open ticket: lines, discount, member, coupon and bill number. */
  const {
    lines: rawCartLines,
    setLines,
    cartDiscount,
    setCartDiscount,
    cartDiscountType,
    setCartDiscountType,
    exchangeRef,
    setExchangeRef,
    memberId,
    setMemberId,
    billNo,
    setBillNo,
    coupon: rawCartCoupon,
    setCoupon,
    addLine,
    setQty,
    patchLine,
    resetCart,
    clearCart,
  } = useCart({
    hasShift: !!activeShift,
    onNeedShift: () => setOpenShiftOpen(true),
    products: state.products,
    bookings: state.bookings,
    currentStore,
    requirePermission: requireCartPermission,
    getTotal: () => totals.total,
    getMemberName: () => member?.name ?? null,
    // A discount unlock lasts for this ticket only.
    onReset: (reason) => {
      setPrintThisBill(true);
      setDiscountOverride(false);
      if (reason === "voided" || reason === "cleared") {
        void invalidateAppliedApproval(
          reason === "voided" ? "Bill voided before completion" : "Bill cleared before completion",
          false,
        );
      } else {
        clearAppliedApproval();
      }
    },
    // Tax is configured once for the business scope; product records are not a
    // second source of truth for the rate applied at the till.
    taxRate: state.settings.tax.enabled ? state.settings.tax.rate / 100 : 0,
    // The register settings decide whether an out-of-stock item can be sold.
    preventNegativeStock: rules.prevent_negative_stock_sale,
  });
  const campaignTime = useCampaignTime(state.promotions);
  const tradingDay = offerDayKey();
  const currentSaleContext = useRef({ rules: state.promotions, branch: currentStore.id, cluster: currentStore.groupId });
  currentSaleContext.current = { rules: state.promotions, branch: currentStore.id, cluster: currentStore.groupId };
  const itemOffers = useMemo(() => itemSaleOffers(state.promotions, tradingDay, currentStore.groupId, currentStore.id, campaignTime),
    [state.promotions, tradingDay, currentStore.groupId, currentStore.id, campaignTime]);
  const pricedLines = useMemo(() => priceItemSales(rawCartLines, itemOffers), [rawCartLines, itemOffers]);
  const { lines, coupon } = useMemo(
    () => projectReusableCoupon(pricedLines, rawCartCoupon, state.promotions, new Date(), currentStore.groupId),
    [pricedLines, rawCartCoupon, state.promotions, currentStore.groupId],
  );
  const lineAmounts = useMemo(() => lines.map(registerLineAmounts), [lines]);
  const offerSaving = r2(lineAmounts.reduce((sum, line) => sum + line.offerSaving, 0));
  revokeApprovalDiscountRef.current = (approval) => {
    // Functional updates cannot overwrite a cart mutation that landed after
    // the invalidation callback was created.
    setLines(
      (current) =>
        removeApprovedDiscount(
          { lines: current, cartDiscount: 0, cartDiscountType: "amount" },
          approval,
        ).lines,
    );
    if (approval.actionKey === "discount_over_limit") {
      setCartDiscount((current) =>
        approval.approvedPayload["discount_scope"] === "bill" || ticketDiscounts(approval.approvedPayload).some(entry => entry.index === -1) ? 0 : current,
      );
    }
  };
  /** Cashier-adjustable column widths, remembered on this device. */

  const [lookupWidth, setLookupWidth] = usePanelWidth("pos.register.lookupWidth", 360);

  /** Calculator-style discount pad: index of the cart line, or "bill". */
  const [padTarget, setPadTarget] = useState<number | "bill" | null>(null);
  const [priceTarget, setPriceTarget] = useState<number | null>(null);
  const [priceDraft, setPriceDraft] = useState("");
  const [priceReason, setPriceReason] = useState("");

  /** True while a sale / booking is being stored — blocks a second click. */
  const [openShiftOpen, setOpenShiftOpen] = useState(false);
  // Start blank so the cashier must enter the amount actually counted.
  const [float, setFloat] = useState("");
  const [cashier] = useState(user?.name ?? "Cashier");
  useEffect(() => {
    if (openShiftOpen) setFloat("");
  }, [openShiftOpen]);
  /** Who is actually signed in right now — sales are stamped with this, not
   *  the name captured when the shift was opened (users may switch mid-shift). */
  const activeCashier = user?.name || activeShift?.cashier || cashier;
  const tillLocked = !activeShift || shiftClosing;
  const lockedReason = shiftClosing ? "Finish closing the shift" : "Open a shift first";
  const {
    payOpen,
    setPayOpen,
    tendered,
    setTendered,
    method,
    setMethod,
    transferRef,
    setTransferRef,
    tenderRef,
    setTenderRef,
    tenderRefNote,
    setTenderRefNote,
    splitOpen,
    setSplitOpen,
    splitWays,
    setSplitWays,
    tenders,
    setTenders,
    bankName,
    setBankName,
    cardAccountId,
    setCardAccountId,
    tenderOptions,
    activeMethodName,
    needsTenderRef,
    openPayment: openTenderPayment,
    resetTender,
  } = useTender({
    canProcessSale: () => can("can_process_sale"),
    hasLines: () => lines.length > 0,
    getTotal: (paymentMethod) => applyRounding(totals.total, state.settings.integrations.rounding, paymentMethod).total,
  });

  // Recheck wall-clock eligibility at checkout, including tickets held overnight.
  // Never silently charge a different amount: update the cart and require review.
  const validateCouponBeforeCommit = () => {
    // A pause or edit can arrive while an earlier checkout awaits authorization.
    const latest = currentSaleContext.current;
    const currentOffers = itemSaleOffers(latest.rules, offerDayKey(), latest.cluster, latest.branch);
    const changed = priceItemSales(rawCartLines, currentOffers).some((line, index) =>
      line.price !== pricedLines[index].price || line.promoId !== pricedLines[index].promoId);
    const revised = JSON.stringify(clearanceTerms(pricedLines, currentOffers, latest.rules, visibleProducts)) !== JSON.stringify(clearanceTerms(pricedLines, itemOffers, state.promotions, visibleProducts));
    if (latest.branch !== currentStore.id || changed || revised || offerDayKey() !== tradingDay) {
      setLines(current => [...current]);
      toast.info("Sale prices may have changed. Review the current ticket before charging.");
      return false;
    }
    const currentGift = evaluatePromotions({ promotions: latest.rules, products: visibleProducts, lines, base: promoBase, member }).foc;
    if (!giftMatches(lines, currentGift ? focLine(currentGift.promo, currentGift.product, currentGift.qty) : null)) {
      setLines(current => [...current]);
      toast.info("The free item changed. Review this ticket before charging.");
      return false;
    }
    if (currentGift) {
      const product = currentGift.product;
      const requested = lines.reduce((n, line) => n + (!line.credit && line.productId === product.id && line.qty > 0 ? line.qty : 0), 0);
      if (exceedsAvailableStock(availableAt(product, currentStore.id, state.bookings), requested, rules.prevent_negative_stock_sale)) {
        toast.error("Insufficient stock for " + product.name + " including the free quantity. Review the ticket.");
        return false;
      }
    }
    if (!coupon?.reusable) return true;
    const fresh = projectReusableCoupon(pricedLines, coupon, state.promotions, new Date(), currentStore.groupId);
    if (fresh.coupon) return true;
    setLines(fresh.lines);
    setCoupon(null);
    toast.error("This coupon is no longer available. Review the updated total before charging.");
    return false;
  };

  const clearanceReview = () => {
    const terms = clearanceTerms(lines, itemOffers, state.promotions, visibleProducts);
    const snapshot = ticketSnapshot.current();
    const breaches = terms.length ? clearanceBreaches(snapshot, terms) : [];
    const serialized = JSON.stringify(terms);
    const amount = breaches?.length ? clearanceApprovalPercent(snapshot, serialized) : null;
    return {terms, snapshot, breaches, amount, serialized};
  };
  const currentPermit = () => {
    const permit = clearancePermit.current;
    const {snapshot, serialized, amount} = clearanceReview();
    if (!permit || !snapshot?.billNo || permit.branch !== currentStore.id || permit.actor !== (user?.staffId ?? activeCashier) ||
        permit.expires <= Date.now() || permit.payload.clearance_terms !== serialized || permit.amount !== amount ||
        (coupon?.code ?? "") !== permit.payload.coupon_code ||
        snapshotFingerprint({...snapshot, requestedValue: permit.amount}) !== permit.snapshotHash) return null;
    return permit;
  };
  const validateClearance = () => {
    const review = clearanceReview();
    if (review.breaches && (!review.breaches.length || currentPermit())) return true;
    toast.error("Review this bill and obtain clearance approval before charging.");
    return false;
  };
  // A tender may remain open while the operator, cart or campaign changes.
  const latestCheckoutCheck = useRef<() => boolean>(() => false);
  latestCheckoutCheck.current = () => validateCouponBeforeCommit() && validateClearance();
  const verifiedCheckout = async () => {
    if (!validateCouponBeforeCommit() || !latestCheckoutCheck.current()) return false;
    const permit = currentPermit();
    if (!permit?.token) return true;
    try {
      const verified = await verifyBusinessAuthorization({data: {...await getPosCallerAuth(),
        actionKey: "discount_over_limit", storeId: permit.branch, payload: permit.payload,
        snapshotHash: permit.snapshotHash, requestedAmount: permit.amount, grantToken: permit.token}});
      if (verified.ok && verified.required && clearancePermit.current === permit && latestCheckoutCheck.current()) return true;
      toast.error(verified.ok ? "Review the latest bill before charging." : verified.error);
    } catch (error) { notifyError(error, "Checking clearance approval"); }
    return false;
  };

  const charging = useRef(false);
  const openPayment = async (preset?: Parameters<typeof openTenderPayment>[0]) => {
    if (charging.current || !lines.length || tillLocked || !can("can_process_sale")) return;
    if (!validateCouponBeforeCommit()) return;
    charging.current = true;
    try {
      let discounts: TicketDiscount[] = lines.flatMap((line,index) => {
        if (!line.discount || line.qty <= 0) return [];
        const base = Math.max(0, Math.abs(line.price) - Math.abs(line.couponDiscount || 0) / Math.abs(line.qty));
        const entry: TicketDiscount = {index,productId:line.productId,name:line.name,qty:line.qty,price:line.price,
          type:line.discountType ?? "amount",value:line.discount,base,requiresApproval:false};
        return [entry];
      });
      if (cartDiscount > 0) {
        const entry: TicketDiscount = {index:-1,productId:"",name:"Whole bill",qty:1,price:0,
          type:cartDiscountType,value:cartDiscount,base:Math.max(0,r2(totals.subtotal-totals.lineDiscount)),requiresApproval:false};
        discounts.push(entry);
      }
      discounts = markTicketDiscountApprovals(discounts, rules.max_cashier_discount_percent, rules.max_cart_discount_amount);
      const currentApproval = appliedApprovalRef.current;
      const snapshot = ticketSnapshot.current();
      const review = clearanceReview();
      if (!review.breaches || (review.breaches.length && review.amount === null)) {
        toast.error("The item discounts could not be checked. Review the bill before charging.");
        return;
      }
      const campaignLines = new Set(review.terms.map(term => term.index));
      const hasOrdinaryItems = lines.some((line,index) => line.qty > 0 && !campaignLines.has(index));
      const ordinaryApproval = discounts.some(entry => entry.requiresApproval &&
        (!campaignLines.size || (entry.index < 0 ? hasOrdinaryItems : !campaignLines.has(entry.index))));
      const covered = currentApproval?.actionKey === "discount_over_limit" && currentApproval.approvedPayload.discount_scope !== "clearance" && snapshot &&
        currentApproval.appliedSnapshotHash === snapshotFingerprint(snapshot);
      if (review.breaches.length && review.amount !== null) {
        if (!currentPermit()) {
          const detail = review.breaches.map(b => `${lines[b.index].name}: ${b.percent}% (${b.limit}% campaign limit)`).join(", ");
          const grant = await askManager({action: "discount_over_limit", title: "Approve clearance discounts",
            reason: `Clearance limit exceeded. ${detail}`.slice(0,400), detail: detail.slice(0,400),
            storeId: currentStore.id, requestedBy: activeCashier, requestedAmount: review.amount,
            requesterDirectLimit: rules.max_cashier_discount_percent, valueUnit: "percent",
            payload: {discount_scope: "clearance", clearance_terms: review.serialized, coupon_code: coupon?.code ?? ""}});
          if (grant === null) return;
        }
      } else if (ordinaryApproval && !covered) {
        const grant = await askManager({action:"discount_over_limit",title:"Approve bill discounts",
          reason:"Review the whole bill and approve the requested discounts before payment.",
          storeId:currentStore.id,requestedBy:activeCashier,
          requestedAmount:ticketDiscountApprovalPercent(discounts),
          requesterDirectLimit:rules.max_cashier_discount_percent,valueUnit:"percent",
          payload:{discount_scope:"ticket",requested_discounts:JSON.stringify(discounts)},
          detail:discounts.map(entry => `${entry.name}: ${entry.type === "percent" ? `${entry.value}%` : money(entry.value)}`).join("; ").slice(0,400),
        });
        if (grant === null) return;
      }
      if (!latestCheckoutCheck.current()) return;
      openTenderPayment(preset);
    } catch (error) { notifyError(error,"Opening payment"); }
    finally { charging.current = false; }
  };

  const [waNumber, setWaNumber] = useState("");
  const [waSending, setWaSending] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const [memberMatches, setMemberMatches] = useState<Member[]>([]);
  const [bookMemberMatches, setBookMemberMatches] = useState<Member[]>([]);
  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const [quickMemberOpen, setQuickMemberOpen] = useState(false);
  const memberInputRef = useRef<HTMLInputElement>(null);
  const [historyMemberId, setHistoryMemberId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const {
    bookOpen,
    setBookOpen,
    deposit,
    setDeposit,
    depositMethod,
    setDepositMethod,
    dueDate,
    setDueDate,
    bookName,
    setBookName,
    bookPhone,
    setBookPhone,
    bookNote,
    setBookNote,
    serviceId,
    setServiceId,
    customService,
    setCustomService,
    payTiming,
    setPayTiming,
    bookMode,
    setBookMode,
    racketModel,
    setRacketModel,
    stringType,
    setStringType,
    tensionMain,
    setTensionMain,
    tensionCross,
    setTensionCross,
    tensionUnit,
    setTensionUnit,
    grommetNotes,
    setGrommetNotes,
    jobNotes,
    setJobNotes,
    promisedAt,
    setPromisedAt,
    stencil,
    setStencil,
    overgrip,
    setOvergrip,
    jobTag,
    setJobTag,
    printRacketTag,
    setPrintRacketTag,
    bookingHubOpen,
    setBookingHubOpen,
    editBookingId,
    setEditBookingId,
    notifyWhatsApp,
    setNotifyWhatsApp,
    intakeCharges,
    setIntakeCharges,
    liabilityOk,
    setLiabilityOk,
    bookMemberQuery,
    setBookMemberQuery,
    racketProductId,
    setRacketProductId,
    racketCustomerOwned,
    setRacketCustomerOwned,
    stringProductId,
    setStringProductId,
    stringCustomerOwned,
    setStringCustomerOwned,
    labourUnlocked,
    setLabourUnlocked,
    labourReason,
    setLabourReason,
    resetJobCard,
  } = useBookingIntake();

  const [actionsPage, setActionsPage] = useState<"main" | "price-items" | "back-from-price">("main");
  const [inlineBillTools, setInlineBillTools] = useState(false);
  // The menu is portalled outside the cart. Use the zoomed, resizable row
  // to decide which surface owns the shortcuts, including keyboard access.
  const measureBillTools = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      setInlineBillTools(row.clientWidth >= 44 * rem);
    };
    measure();
    return observeLayout([row], measure);
  }, []);
  const choosingPriceItem = actionsPage === "price-items";
  // Each view replaces the focused menu item. Give its counterpart focus on mount.
  const focusMenuItem = useCallback((node: HTMLDivElement | null) => node?.focus(), []);
  const [receiptPreview, setReceiptPreview] = useState(false);
  /* No-sale drawer open */
  const [noSaleOpen, setNoSaleOpen] = useState(false);
  const [noSaleReason, setNoSaleReason] = useState("");
  const [noSaleNote, setNoSaleNote] = useState("");

  // One pass over the catalogue instead of one per render — the search dialog
  // gets the same array back until the catalogue or the branch actually change.
  const includeAutoZeroStock = state.settings.integrations.autoArchiveZeroStock !== false && !rules.prevent_negative_stock_sale;
  const catalogueVisible = useMemo(() => createCatalogueVisibility(state.settings, state.stores, state.transfers), [state.settings, state.stores, state.transfers]);
  const visibleProducts = useMemo(
    () => state.products.filter((p) => catalogueVisible(p, state.currentStoreId)),
    [state.products, catalogueVisible, state.currentStoreId],
  );
  // The advanced dialog also accepts unknown scans. Never leave an invisible filter behind.
  const deferredProductQuery = useDeferredValue(productSearchOpen ? query : "");
  const lookup = useMemo(() => createSellingLookup(visibleProducts, includeAutoZeroStock),
    [visibleProducts, includeAutoZeroStock]);
  const recommendedProducts = useMemo(
    () => frequentRecentProducts(visibleProducts, state.sales, currentStore.id, 8),
    [visibleProducts, state.sales, currentStore.id],
  );
  const scanProduct = useMemo(() => measureFirstScan(lookup.scan), [lookup]);
  useScreenReady(barcodeTimer, registerReady && !!user);
  const [lookupLimit, setLookupLimit] = useState(20);
  useEffect(() => setLookupLimit(20), [deferredProductQuery, state.currentStoreId]);
  const allLookupProducts = useMemo(() => {
    if (catalogOpen) return [];
    const needle = deferredProductQuery.trim();
    if (!needle) return recommendedProducts;
    return lookup.search(needle);
  }, [catalogOpen, deferredProductQuery, recommendedProducts, lookup]);
  const standardLookupProducts = allLookupProducts.slice(0, lookupLimit);

  const member = useMemo(
    () =>
      state.members.find((m) => m.id === memberId) ??
      (selectedMember?.id === memberId ? selectedMember : null),
    [state.members, memberId, selectedMember],
  );

  useEffect(() => {
    if (!memberId) setSelectedMember(null);
  }, [memberId]);

  useEffect(() => {
    const q = memberQuery.trim();
    if (!q) {
      setMemberMatches([]);
      return;
    }
    const lower = q.toLowerCase();
    setMemberMatches(
      state.members
        .filter(
          (m) =>
            m.name.toLowerCase().includes(lower) ||
            m.phone.replace(/\s/g, "").includes(lower.replace(/\s/g, "")) ||
            m.code.toLowerCase().includes(lower),
        )
        .slice(0, 5),
    );
    let alive = true;
    const timer = window.setTimeout(() => {
      void getPosCallerAuth()
        .then((auth) => searchMembershipForPos({ data: { ...auth, query: q, limit: 5 } }))
        .then((rows) => {
          if (alive && rows.length) setMemberMatches(rows as Member[]);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [memberQuery, state.members]);

  useEffect(() => {
    const q = bookMemberQuery.trim();
    if (!q) {
      setBookMemberMatches([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      void getPosCallerAuth()
        .then((auth) => searchMembershipForPos({ data: { ...auth, query: q, limit: 5 } }))
        .then((rows) => {
          if (alive) setBookMemberMatches(rows as Member[]);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [bookMemberQuery]);

  /** A bill number is reserved the moment a ticket starts, so the header, the
   *  held record and the printed receipt all carry the same number. */
  const billReservation = useRef<{ branchId: string; promise: Promise<string> } | null>(null);
  function ensureDraftBillNumber() {
    if (billNo) return Promise.resolve(billNo);
    if (billReservation.current?.branchId === currentStore.id) return billReservation.current.promise;
    const branchId = currentStore.id;
    const promise = reserveBillNumber(
      currentStore.receiptPrefix?.trim() || currentStore.code || "R",
      state.sales.map((s) => s.receiptNo),
      {
        ...(state.settings.integrations.billNumbering ?? {}),
        timeZone: state.settings.integrations.timeZone || undefined,
      },
    ).finally(() => { if (billReservation.current?.promise === promise) billReservation.current = null; });
    billReservation.current = { branchId, promise };
    return promise;
  }
  useEffect(() => {
    if (!lines.length || billNo) return;
    let cancelled = false;
    void ensureDraftBillNumber()
      .then((no) => {
        if (!cancelled) setBillNo(current => current ?? no);
      })
      .catch((err) => {
        // Leave the header blank: checkout reserves the number again and will
        // stop the sale if the counter still cannot be stored.
        toast.error(err instanceof Error ? err.message : "Could not reserve a bill number.");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines.length, billNo, currentStore.id]);

  const taxSettings = state.settings.tax;
  // Promotions run against the subtotal after line-level discounts.
  const preTotals = cartTotals(lines, 0, "amount", taxSettings);
  const promoBase = r2(preTotals.subtotal - preTotals.lineDiscount);
  const promo = evaluatePromotions({
    promotions: state.promotions,
    products: visibleProducts,
    lines,
    base: promoBase,
    member,
  });
  // One conversion, one place: the calculator turns the cashier's entry into
  // money and folds automatic promotions and a whole-bill coupon in on the
  // same base, so none of them cancels another out.
  const billCouponDiscount = coupon && coupon.scope === "bill" ? r2(coupon.discount || 0) : 0;
  const totals = cartTotals(
    lines,
    cartDiscount,
    cartDiscountType,
    taxSettings,
    r2(promo.promoDiscount + billCouponDiscount),
  );
  const appliedApprovalText = appliedApproval
    ? (() => {
        const formatValue = (value: number) =>
          appliedApproval.valueUnit === "percent"
            ? `${value.toFixed(2)}%`
            : appliedApproval.valueUnit === "currency"
              ? money(value)
              : value.toFixed(2);
        const approved =
          appliedApproval.approvedAmount === null
            ? ""
            : ` · ${formatValue(appliedApproval.approvedAmount)} approved`;
        const extra =
          appliedApproval.approvedAmount !== null && appliedApproval.requesterDirectLimit !== null
            ? ` · ${formatValue(Math.max(0, appliedApproval.approvedAmount - appliedApproval.requesterDirectLimit))} extra`
            : "";
        const approver = appliedApproval.approvedByName || appliedApproval.approvedBy;
        const reference = appliedApproval.requestId
          ? `#${appliedApproval.requestId.slice(-8).toUpperCase()}`
          : "DIRECT PIN";
        return `${reference}${approver ? ` · by ${approver}` : ""}${approved}${extra} · payable ${money(totals.total)}`;
      })()
    : "";
  const pointsEarned = member ? Math.max(0, Math.round(totals.total * promo.pointsRate)) : 0;

  // Keep the qualifying FOC freebie in sync with the open ticket.
  const gift = promo.foc ? focLine(promo.foc.promo, promo.foc.product, promo.foc.qty) : null;
  const giftIsCurrent = giftMatches(lines, gift);
  // The desktop close button warns when a ticket is still open.
  useEffect(() => {
    setTicketDirty(lines.length > 0);
    return () => setTicketDirty(false);
  }, [lines.length]);
  useEffect(() => {
    if (!giftIsCurrent) setLines(current => reconcileGift(current, gift));
  }, [gift, giftIsCurrent, setLines]);
  // Total rounding: display and tender validation use the same rounded figure
  // the checkout charges and stores.
  const rounding = applyRounding(totals.total, state.settings.integrations.rounding, roundingPaymentMethod(method, tenders));
  const roundedTotal = rounding.total;
  const totalSaving = r2(totals.discount + offerSaving);
  const balanceDue = roundedTotal >= 0 ? roundedTotal : 0;
  const refundDue = roundedTotal < 0 ? r2(-roundedTotal) : 0;

  const {
    couponOpen,
    setCouponOpen,
    couponCode,
    setCouponCode,
    couponScope,
    setCouponScope,
    couponLine,
    setCouponLine,
    voucherToken,
    setVoucherToken,
    memberVouchers,
    voucherPickerOpen,
    setVoucherPickerOpen,
    applyCoupon,
    applyVoucher,
    voucherPreview,
    removeCoupon,
  } = usePromotions({
    clusterId: currentStore.groupId,
    setLines,
    products: state.products,
    promotions: state.promotions,
    members: state.members,
    storeId: currentStore.id,
    lines,
    promoBase,
    coupon,
    setCoupon,
    memberId,
    setMemberId,
    unlockDiscounts,
  });

  const {
    exchangeOpen,
    setExchangeOpen,
    beginExchange,
    billQuery,
    setBillQuery,
    billHit,
    setBillHit,
    picks,
    setPicks,
    lookupBill,
    addExchangeCredits,
    billBlockReason,
  } = useExchange({
    sales: state.sales,
    hasShift: () => !!activeShift,
    setLines,
    setExchangeRef,
    requirePermission,
  });

  const { held, holdOrder, resumeHeld, getDraftId } = useRegisterHeldOrders({
    shiftId: activeShift?.id ?? null,
    shiftClosing,
    ensureBillNumber: ensureDraftBillNumber,
    lines,
    total: totals.total,
    cartDiscount,
    cartDiscountType,
    exchangeRef,
    memberId,
    memberName: member?.name ?? null,
    coupon,
    billNo,
    storeId: currentStore.id,
    cashier: activeCashier,
    setLines,
    setCartDiscount,
    setCartDiscountType,
    setExchangeRef,
    setMemberId,
    setCoupon,
    setBillNo,
    resetCart,
    snapshot: () => ticketSnapshot.current(),
    onApprovalCleared: clearAppliedApproval,
    activeApproval: appliedApproval,
    calculateTotal: (nextLines, nextCartDiscount, nextCartDiscountType) => {
      const nextPreTotals = cartTotals(nextLines, 0, "amount", taxSettings);
      const nextPromo = evaluatePromotions({
        promotions: state.promotions,
        products: visibleProducts,
        lines: nextLines,
        base: r2(nextPreTotals.subtotal - nextPreTotals.lineDiscount),
        member,
      });
      return cartTotals(
        nextLines,
        nextCartDiscount,
        nextCartDiscountType,
        taxSettings,
        r2(nextPromo.promoDiscount + billCouponDiscount),
      ).total;
    },
    onApprovalClaimed: (grant) => {
      const applied: AppliedApproval = {
        requestId: grant.requestId,
        actionKey: grant.actionKey,
        approvedPayload: grant.approvedPayload,
        grantToken: grant.grantToken,
        approvedAmount: grant.approvedAmount,
        requestedAmount: grant.requestedAmount,
        requesterDirectLimit: grant.requesterDirectLimit,
        valueUnit: grant.valueUnit,
        approvedBy: grant.approvedBy,
        approvedByName: grant.approvedByName,
        appliedSnapshotHash: null,
      };
      appliedApprovalRef.current = applied;
      setAppliedApproval(applied);
      toast.success(
        grant.approvedAmount === null
          ? `Approval by ${grant.approvedByName || grant.approvedBy || "authorised staff"} applied to this ticket`
          : `Approved ${
              grant.valueUnit === "percent"
                ? `${grant.approvedAmount.toFixed(2)}%`
                : grant.valueUnit === "currency"
                  ? money(grant.approvedAmount)
                  : grant.approvedAmount.toFixed(2)
            } by ${grant.approvedByName || grant.approvedBy || "authorised staff"} — applied to this ticket`,
      );
    },
  });
  // Keep the picture of the open ticket current for anything that needs it.
  currentDraftId.current = getDraftId;
  ticketSnapshot.current = () =>
    lines.length === 0
      ? null
      : {
          ticketId: billNo ?? `draft-${currentStore.id}`,
          capturedAt: new Date().toISOString(),
          storeId: currentStore.id,
          terminalId: posTerminalId(),
          cashier: activeCashier,
          ...(billNo ? { billNo } : {}),
          lines: lines.map((l) => ({
            sku: l.productId,
            name: l.name,
            qty: l.qty,
            unitPrice: l.price,
            discount: l.discount ?? 0,
            discountType: l.discountType ?? "amount",
            couponDiscount: l.couponDiscount ?? 0,
            couponCode: l.couponCode ?? "",
            variantCode: l.variantCode ?? "",
            lineTotal: r2(l.price * l.qty - Math.sign(l.qty) * lineDiscountTotal(l)),
            priceOverridden: !!l.priceOverridden,
          })),
          subtotal: totals.subtotal,
          discount: totals.discount ?? 0,
          tax: totals.tax ?? 0,
          serviceCharge: 0,
          total: totals.total,
          cartDiscount,
          cartDiscountType,
          promoDiscount: r2(promo.promoDiscount + billCouponDiscount),
          member: member
            ? {
                id: member.id,
                code: member.code,
                name: member.name,
                phone: maskSnapshotPhone(member.phone),
                email: maskSnapshotEmail(member.email),
                tier: member.tier,
                points: member.points,
                totalSpend: member.totalSpend,
              }
            : null,
        };
  useLayoutEffect(() => {
    parkTicket.current = (id, pending) => holdOrder(true, id, pending);
  }, [holdOrder]);
  // Capture the ticket immediately after the approved change is applied. Any
  // later line, quantity, member, coupon or total change voids the database
  // approval before its signed grant can be accepted again.
  useEffect(() => {
    const approval = appliedApprovalRef.current;
    if (!approval) return;
    const snapshot = ticketSnapshot.current();
    if (!snapshot) {
      void invalidateAppliedApproval("Approved bill was removed before completion");
      return;
    }
    const currentHash = snapshotFingerprint(snapshot);
    if (!approval.appliedSnapshotHash) {
      const bound = { ...approval, appliedSnapshotHash: currentHash };
      appliedApprovalRef.current = bound;
      setAppliedApproval(bound);
      return;
    }
    if (approval.appliedSnapshotHash !== currentHash) {
      void invalidateAppliedApproval("Approved bill or item changed before completion");
    }
  }, [
    billNo,
    cartDiscount,
    cartDiscountType,
    coupon,
    invalidateAppliedApproval,
    lines,
    memberId,
    totals.discount,
    totals.subtotal,
    totals.tax,
    totals.total,
  ]);
  const detail = detailId === null ? null : productsById.get(detailId) ?? null;

  const isVoucherCode = (code: string) => /(^|\/)vch_[a-z0-9]+$/i.test(code.trim());
  /** Adds the product matching a scanned/typed code to the ticket. */
  function scanCode(raw: string) {
    const code = raw.trim();
    if (!code) return;
    // Customer vouchers arrive as a token or as the full redeem.* URL.
    if (isVoucherCode(code)) {
      void applyVoucher(code);
      return;
    }
    if (!activeShift) {
      toast.error("Open a shift before ringing up a sale");
      setOpenShiftOpen(true);
      return;
    }
    const matches = scanProduct(code);
    if (matches.length > 1) {
      toast.error(`Barcode “${code}” belongs to more than one product. Select the correct item and correct the duplicate code in Inventory.`);
      setQuery(code);
      setUnknownCode(null);
      setCatalogOpen(true);
      return;
    }
    const hit = matches[0];
    if (!hit) {
      toast.error(`No active product available at this branch matches “${code}”`);
      // A mis-read or unknown barcode drops the cashier straight into search.
      setQuery(code);
      setUnknownCode(code);
      setCatalogOpen(true);
      return;
    }
    addLine(hit.id, variantForBarcode(hit, code));
  }

  /** Attaches a member to the ticket and surfaces any vouchers they hold. */
  function attachMember(m: Member) {
    const existing = state.members.find((candidate) => candidate.id === m.id);
    // Online lookup returns the membership project's current identity fields,
    // while SQL Server remains authoritative for locally accrued points and
    // spend. Never replace those local totals with a stale lookup snapshot.
    const cached = existing
      ? {
          ...m,
          points: existing.points,
          totalSpend: existing.totalSpend,
          joinedAt: existing.joinedAt || m.joinedAt,
        }
      : m;
    setSelectedMember(cached);
    setMemberId(cached.id);
    setMemberQuery("");
    toast.success(`${cached.name} attached to receipt`);
    // Cache the verified member in the existing SQL members table as soon as
    // they are attached. The till can then find and reuse the member during an
    // outage or after an app restart; no separate membership outbox is needed.
    void upsertMember(cached).catch((error) =>
      notifyError(error, "Member attached, but the offline copy could not be saved"),
    );
    void loadMemberVouchers(cached.id)
      .then((vs) => {
        if (!vs.length) return;
        toast.info(
          vs.length === 1
            ? `${cached.name} has a voucher: ${vs[0]!.campaign.name}`
            : `${cached.name} has ${vs.length} vouchers available`,
          {
            action: {
              label: "Apply",
              onClick: () => void applyVoucher(vs[0]!.voucher.tokenSlug),
            },
          },
        );
      })
      .catch(() => undefined);
  }

  const displayBase = {
    companyName: state.settings.receipt.companyName || currentStore.name,
    logo: state.settings.receipt.showLogo ? state.settings.receipt.logo || "" : "",
    storeName: `${currentStore.name} (${currentStore.code})`,
    cashier: activeCashier,
    payment: state.settings.payment,
  };

  const cartSnapshot = (): DisplaySnapshot => ({
    at: Date.now(),
    ...displayBase,
    mode: lines.length ? "cart" : "idle",
    memberName: member?.name ?? null,
    memberPoints: member?.points ?? null,
    lines: lines.map((l, i) => toDisplayLine(l, lineAmounts[i].total)),
    subtotal: totals.subtotal,
    discount: totals.discount,
    couponCode: coupon?.code,
    couponDiscount: Math.min(totals.discount, coupon?.discount ?? 0),
    tax: totals.tax,
    taxRate: taxSettings.rate,
    taxEnabled: taxSettings.enabled,
    ...displayRounding(rounding, state.settings.integrations.rounding),
    paid: 0,
    change: 0,
    balance: 0,
    reference: "",
    dueDate: "",
    promos: promo.applied.map((a) => `${a.name} · ${a.detail}`),
    method: null,
    transferRef: "",
  });

  const { saving, lastSale, changeSale, dismissChange, completeSale, bookAndPayLater, sendSaleOnWhatsApp } = useCheckout({
    getPrintReceipt: () => printThisBill,
    getActiveShift: () => activeShift,
    getCurrentStore: () => currentStore,
    getActiveCashier: () => activeCashier,
    requirePermission,
    getAuthorization: () =>
      appliedApprovalRef.current
        ? {
            requestId: appliedApprovalRef.current.requestId,
            approvedBy:
              appliedApprovalRef.current.approvedPayload.discount_scope === "clearance"
                ? appliedApprovalRef.current.approvedBy
                : appliedApprovalRef.current.approvedByName ?? appliedApprovalRef.current.approvedBy,
          }
        : null,
    validateCouponBeforeCommit: booking => booking ? verifiedCheckout() : validateCouponBeforeCommit() && latestCheckoutCheck.current(),
    verifyClearance: async (receiptNo, terms) => {
      const permit = currentPermit();
      if (!permit || permit.payload.bill_no !== receiptNo || permit.payload.clearance_terms !== terms || !await verifiedCheckout()) return false;
      return {payload:permit.payload, snapshotHash:permit.snapshotHash, amount:permit.amount,
        ...(permit.auditId ? {auditId:permit.auditId} : {}),
        ...(permit.token ? {grantToken:permit.token, auth:await getPosCallerAuth()} : {})};
    },
    getLines: () => lines,
    getTotals: () => totals,
    getMember: () => member,
    getMemberId: () => memberId,
    getCoupon: () => coupon,
    getVoucherToken: () => voucherToken,
    getExchangeRef: () => exchangeRef,
    getPointsEarned: () => pointsEarned,
    getBillNo: () => billNo,
    resetCart,
    setLines,
    setMemberId,
    setVoucherToken,
    getMethod: () => method,
    getTendered: () => tendered,
    getTransferRef: () => transferRef,
    getTenderRef: () => tenderRef,
    getTenderRefNote: () => tenderRefNote,
    getBankName: () => bankName,
    getCardAccountId: () => cardAccountId,
    getTenders: () => tenders,
    getActiveMethodName: () => activeMethodName,
    getNeedsTenderRef: () => needsTenderRef,
    resetTender,
    bookingIntake: {
      bookOpen,
      setBookOpen,
      deposit,
      setDeposit,
      depositMethod,
      setDepositMethod,
      dueDate,
      setDueDate,
      bookName,
      setBookName,
      bookPhone,
      setBookPhone,
      bookNote,
      setBookNote,
      serviceId,
      setServiceId,
      customService,
      setCustomService,
      payTiming,
      setPayTiming,
      bookMode,
      setBookMode,
      racketModel,
      setRacketModel,
      stringType,
      setStringType,
      tensionMain,
      setTensionMain,
      tensionCross,
      setTensionCross,
      tensionUnit,
      setTensionUnit,
      grommetNotes,
      setGrommetNotes,
      jobNotes,
      setJobNotes,
      promisedAt,
      setPromisedAt,
      stencil,
      setStencil,
      overgrip,
      setOvergrip,
      jobTag,
      setJobTag,
      printRacketTag,
      setPrintRacketTag,
      bookingHubOpen,
      setBookingHubOpen,
      editBookingId,
      setEditBookingId,
      notifyWhatsApp,
      setNotifyWhatsApp,
      intakeCharges,
      setIntakeCharges,
      liabilityOk,
      setLiabilityOk,
      bookMemberQuery,
      setBookMemberQuery,
      racketProductId,
      setRacketProductId,
      racketCustomerOwned,
      setRacketCustomerOwned,
      stringProductId,
      setStringProductId,
      stringCustomerOwned,
      setStringCustomerOwned,
      labourUnlocked,
      setLabourUnlocked,
      labourReason,
      setLabourReason,
      resetJobCard,
    },
    getWaNumber: () => waNumber,
    setWaNumber,
    setWaSending,
    cartSnapshot,
    getDisplayBase: () => displayBase,
  });

  const displayKey = JSON.stringify({
    l: lines.map((l) => [l.productId, l.qty, l.discount, l.discountType, l.foc, l.credit]),
    t: roundedTotal,
    ra: rounding.adjustment,
    rl: roundingOf(state.settings.integrations.rounding).receiptLabel,
    rs: showsRoundingLine(rounding.adjustment, state.settings.integrations.rounding),
    d: totals.discount,
    coupon: coupon ? [coupon.code, coupon.discount] : null,
    x: totals.tax,
    xr: taxSettings.rate,
    xe: taxSettings.enabled,
    m: member?.id ?? null,
    s: currentStore.id,
  });
  useEffect(() => {
    publishDisplay(cartSnapshot());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayKey, state.settings.payment]);

  /** Show bank-transfer instructions on the customer screen while the
   *  cashier has that tender selected. */
  useEffect(() => {
    if (!payOpen) return;
    publishDisplay({
      ...cartSnapshot(),
      mode: method === "bank_transfer" ? "transfer" : "cart",
      method,
      transferRef,
      balance: roundedTotal,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payOpen, method, transferRef, displayKey]);

  const serviceTypes = (state.settings.integrations.serviceTypes ?? []).filter(
    (s2) => s2.active && s2.name.trim(),
  );
  const stringingService = serviceTypes.find((s2) => s2.isStringingJob) ?? null;
  const racketMode = bookMode === "racket";

  /** Master lists an admin curates in booking settings. */
  const racketModelList = state.settings.integrations.racketModels ?? [];
  const stringModelList = state.settings.integrations.stringModels ?? [];

  /** House rules for bookings, set in Settings → Booking rules. */
  const bookingRules = bookingRulesOf(state.settings.integrations.bookingRules);
  /** Payment timings the branch allows, in the order they are shown. */
  const allowedTimings = (["now", "deposit", "collection"] as BookingPaymentTiming[]).filter((t) =>
    t === "now"
      ? bookingRules.allowPayNow
      : t === "deposit"
        ? bookingRules.allowPayDeposit
        : bookingRules.allowPayOnCollection,
  );
  /** Ready-by value pre-filled from the branch's default turnaround. */
  const proposedPromisedAt = () => {
    const hours = bookingRules.defaultTurnaroundHours;
    if (!hours) return "";
    return posDateTimeInput(Date.now() + hours * 3_600_000);
  };
  /** Smallest deposit this branch will accept on a booking of `total`. */
  const minDepositFor = (total: number) =>
    !bookingRules.requireDeposit
      ? 0
      : bookingRules.depositMode === "percent"
        ? r2((total * Math.max(0, bookingRules.depositMin)) / 100)
        : r2(Math.max(0, bookingRules.depositMin));

  /** Jobs still on the bench today — drives the badge on the booking button. */
  const activeBookingCount = state.bookings.filter(
    (b) => b.storeId === currentStore.id && b.status === "active" && b.jobStatus !== "collected",
  ).length;

  /** Racket / stringing job started from the products card — cart independent. */
  function startRacketBooking() {
    if (!activeShift) {
      toast.error("Open a shift before taking a booking");
      return;
    }
    resetJobCard();
    setDeposit("");
    setBookName(member?.name ?? "");
    setBookPhone(member?.phone ?? "");
    if (stringingService) setServiceId(stringingService.id);
    setIntakeCharges([
      {
        kind: "labor",
        name: stringingService?.name || "Stringing labour",
        price: r2(
          Math.max(
            0,
            Number(stringingService?.fee ?? state.settings.integrations.baseLaborFee ?? 0),
          ),
        ),
      },
    ]);
    if (bookingRules.autoJobTag) setJobTag(newJobTag());
    setTensionUnit(bookingRules.defaultTensionUnit);
    if (bookingRules.defaultTensionMain) setTensionMain(String(bookingRules.defaultTensionMain));
    if (bookingRules.defaultTensionCross) setTensionCross(String(bookingRules.defaultTensionCross));
    setPromisedAt(proposedPromisedAt());
    if (!allowedTimings.includes(payTiming) && allowedTimings[0]) setPayTiming(allowedTimings[0]);
    /* Auto-fill from the customer's last racket job so regulars are one tap. */
    const past = memberId
      ? state.bookings.find((b) => b.memberId === memberId && b.job?.racketModel)
      : undefined;
    if (past?.job) {
      setRacketModel(past.job.racketModel ?? "");
      setStringType(past.job.stringType ?? "");
      setTensionMain(past.job.tensionMain ? String(past.job.tensionMain) : "");
      setTensionCross(past.job.tensionCross ? String(past.job.tensionCross) : "");
      setTensionUnit(past.job.tensionUnit ?? "lb");
      setStencil(!!past.job.stencil);
      setOvergrip(!!past.job.overgrip);
    }
    setBookMode("racket");
    setBookOpen(true);
  }

  /** Standard / general booking against the cart. */
  function startCartBooking() {
    if (!activeShift) {
      toast.error("Open a shift before taking a booking");
      return;
    }
    setDeposit("");
    setBookName(member?.name ?? "");
    setBookPhone(member?.phone ?? "");
    setBookMode("cart");
    resetJobCard();
    if (!allowedTimings.includes(payTiming) && allowedTimings[0]) setPayTiming(allowedTimings[0]);
    setBookOpen(true);
  }

  /** Re-open the racket dialog on a booking already on the ticket. */
  async function editBookingSpecs(bookingId: string) {
    const b = state.bookings.find((x) => x.id === bookingId);
    if (!b) return;
    if (!(await requirePermission("can_manage_bookings"))) return;
    setEditBookingId(b.id);
    setBookMode("racket");
    setRacketModel(b.job?.racketModel ?? "");
    setStringType(b.job?.stringType ?? "");
    setTensionMain(b.job?.tensionMain ? String(b.job.tensionMain) : "");
    setTensionCross(b.job?.tensionCross ? String(b.job.tensionCross) : "");
    setTensionUnit(b.job?.tensionUnit ?? "lb");
    setGrommetNotes(b.job?.grommetNotes ?? "");
    setJobNotes(b.job?.jobNotes ?? "");
    setStencil(!!b.job?.stencil);
    setOvergrip(!!b.job?.overgrip);
    setNotifyWhatsApp(!!b.job?.notifyWhatsApp);
    setPromisedAt(b.job?.promisedAt ? posDateTimeInput(b.job.promisedAt) : "");
    setJobTag(b.tagId ?? "");
    setBookOpen(true);
  }

  /** Save spec edits made from the cart row back onto the stored booking. */
  async function saveSpecEdits() {
    if (!(await requirePermission("can_manage_bookings"))) return;
    if (!editBookingId) return;
    let readyAt: string | undefined;
    try { readyAt = promisedAt ? posDateTimeToIso(promisedAt) : undefined; }
    catch (error) { notifyError(error, "Checking the ready-by time"); return; }
    const job = {
      racketModel: racketModel.trim() || undefined,
      stringType: stringType.trim() || undefined,
      tensionMain: tensionMain ? Number(tensionMain) : undefined,
      tensionCross: tensionCross ? Number(tensionCross) : undefined,
      tensionUnit,
      grommetNotes: grommetNotes.trim() || undefined,
      jobNotes: jobNotes.trim() || undefined,
      stencil,
      overgrip,
      promisedAt: readyAt,
      notifyWhatsApp,
    };
    let updated;
    try {
      updated = await updateBookingSpecs(editBookingId, job);
    } catch (error) {
      notifyError(error, "Saving the job card");
      return;
    }
    if (!updated) {
      toast.error("That booking is no longer on file");
      return;
    }
    setLines((ls) =>
      ls.map((l) => (l.bookingId === editBookingId ? { ...l, job: updated.job } : l)),
    );
    setBookOpen(false);
    resetJobCard();
    setBookMode("cart");
    toast.success(`Specs updated for ${updated.ref}`);
  }

  /* ---- racket intake: catalogue pickers, customer-provided gear, labour lock ---- */
  const catalogueOptions = (match: RegExp) =>
    visibleProducts
      .filter((p) => !p.archived && match.test(`${p.category} ${p.subCategory ?? ""} ${p.name}`))
      .slice(0, 60)
      .map((p) => ({ value: p.id, label: `${p.name} — ${money(p.price)}` }));
  const racketOptions = catalogueOptions(/racket|frame/i);
  const stringOptions = catalogueOptions(/string/i);
  const addOnOptions = catalogueOptions(/grip|grommet|stencil|accessor|add-on/i);

  /** Replace one charge line of a given kind (labour lines are never touched). */
  const setChargeOfKind = (kind: IntakeCharge["kind"], next: IntakeCharge) =>
    setIntakeCharges((rows) => [...rows.filter((r) => r.kind !== kind), next]);

  function pickRacketProduct(id: string) {
    const p = productsById.get(id);
    if (p && lines.some(line => line.productId === id)) {
      toast.error("This racket is already in the ticket. Remove it from the ticket before selecting it here, so it is charged only once.");
      return;
    }
    setRacketProductId(id);
    if (!p) {
      setIntakeCharges(rows => rows.filter(row => !(row.kind === "accessory" && /^racket/i.test(row.name))));
      return;
    }
    setRacketCustomerOwned(false);
    setRacketModel(p.name);
    setIntakeCharges((rows) => [
      ...rows.filter((r) => !(r.kind === "accessory" && /^racket/i.test(r.name))),
      { kind: "accessory", name: `Racket — ${p.name}`, price: r2(p.price), productId: p.id },
    ]);
  }

  function setCustomerRacket(on: boolean) {
    setRacketCustomerOwned(on);
    if (!on) return;
    setRacketProductId("");
    setIntakeCharges((rows) =>
      rows.filter((r) => !(r.kind === "accessory" && /^racket/i.test(r.name))),
    );
  }

  async function pickStringProduct(id: string) {
    const p = productsById.get(id);
    if (p && lines.some(line => line.productId === id)) {
      toast.error("This string is already in the ticket. Remove it from the ticket before selecting it here, so it is charged only once.");
      return;
    }
    if (p) {
      // Stocked job materials follow the same saved policy as ordinary lines.
      const onHand = availableAt(p, currentStore.id, state.bookings);
      if (exceedsAvailableStock(onHand, 1, rules.prevent_negative_stock_sale)) {
        toast.error(`${p.name}: only ${onHand} available at ${currentStore.name}`);
        return;
      }
      if (onHand <= 0) toast.warning(`${p.name} is out of stock at ${currentStore.name} — using the saved policy to continue`);
    }
    setStringProductId(id);
    if (!p) {
      setIntakeCharges(rows => rows.filter(row => row.kind !== "string"));
      return;
    }
    setStringCustomerOwned(false);
    setStringType(p.name);
    setChargeOfKind("string", {
      kind: "string",
      name: p.name,
      price: r2(p.price),
      productId: p.id,
    });
  }

  function setCustomerString(on: boolean) {
    setStringCustomerOwned(on);
    if (!on) return;
    setStringProductId("");
    setIntakeCharges((rows) =>
      rows.map((r) =>
        r.kind === "string" ? { ...r, price: 0, customerProvided: true, productId: undefined } : r,
      ),
    );
  }

  function addAddOnProduct(id: string) {
    const p = productsById.get(id);
    if (!p) return;
    setIntakeCharges((rows) => [
      ...rows,
      {
        kind: /grip/i.test(p.category + p.name) ? "grip" : "accessory",
        name: p.name,
        price: r2(p.price),
        productId: p.id,
      },
    ]);
  }

  function scanBookingProduct(code: string, kind: "racket" | "string") {
    const matches = sellingCodeMatches(visibleProducts, code.trim());
    if (matches.length !== 1) {
      toast.error(matches.length ? "This barcode matches multiple products. Select the correct catalogue item." : "No active product at this branch matches this barcode.");
      return;
    }
    if (kind === "racket") pickRacketProduct(matches[0].id);
    else void pickStringProduct(matches[0].id);
  }

  /** Unlock the read-only labour fee — supervisor gate or a written reason. */
  async function unlockLabour() {
    if (labourUnlocked) return;
    if (!(await requirePermission("can_override_price"))) return;
    setLabourUnlocked(true);
    toast.info("Labour fee unlocked — record the reason.");
  }

  /** Racket + string bought together earns the configured combo on labour. */
  const combo = applyCombo(intakeCharges, bookingRules);
  /** Tension above the branch limit (or customer gear) flags the liability box. */
  const highTension =
    Number(tensionMain || 0) > bookingRules.highTensionThreshold ||
    Number(tensionCross || 0) > bookingRules.highTensionThreshold ||
    stringCustomerOwned;
  const intake = intakeTotals(
    combo.charges,
    state.settings.tax,
    0,
    state.settings.integrations.categoryMap,
  );
  const serviceCharge = racketMode ? intake.subtotal : 0;
  const bookingTotal = r2(totals.total + serviceCharge);
  /* Live deposit breakdown shown on the booking form: what the branch demands
     up front, what the cashier is taking now, and what is left to collect. */
  const bookingMinDeposit = Math.min(minDepositFor(bookingTotal), bookingTotal);
  const bookingPaidNow =
    payTiming === "collection"
      ? 0
      : payTiming === "now"
        ? bookingTotal
        : r2(Math.max(0, Number(deposit || 0)));
  const bookingBalance = r2(Math.max(0, bookingTotal - bookingPaidNow));
  const bookingDepositShort = bookingMinDeposit > 0 && bookingPaidNow + 0.001 < bookingMinDeposit;

  /* ── Operation deck helpers ─────────────────────────────────────── */

  /** Arriving from the Hold tickets screen with ?resume=<id>. */
  const { resume, booking: bookingFlow } = Route.useSearch();
  const navigate = useNavigate();
  useEffect(() => {
    if (!resume) return;
    if (can("can_reopen_held_order")) void resumeHeld(resume);
    else toast.error("Reopen held ticket permission is required");
    void navigate({ to: "/", search: { sell: true }, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume]);

  /** Arriving from /pos/racket-service or /pos/general-booking. */
  useEffect(() => {
    if (!bookingFlow) return;
    if (bookingFlow === "racket") startRacketBooking();
    else startCartBooking();
    void navigate({ to: "/", search: { sell: true }, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingFlow]);

  const splitShares = useMemo(() => {
    const cents = Math.round(balanceDue * 100);
    const base = Math.floor(cents / splitWays);
    return Array.from(
      { length: splitWays },
      (_, i) => (base + (i < cents - base * splitWays ? 1 : 0)) / 100,
    );
  }, [balanceDue, splitWays]);

  /** Provisional receipt rendered from the live ticket for the overlay. */
  const previewHtml = useMemo(() => {
    if (!receiptPreview) return "";
    const source: Sale | null = lines.length
      ? {
          id: "preview",
          receiptNo: "PREVIEW",
          storeId: currentStore.id,
          shiftId: activeShift?.id ?? "",
          lines,
          subtotal: totals.subtotal,
          discount: totals.discount,
          tax: totals.tax,
          total: totals.total,
          paid: 0,
          change: 0,
          method,
          memberId,
          pointsEarned,
          cashier: activeCashier,
          createdAt: new Date().toISOString(),
          ...(exchangeRef
            ? { exchangeOfReceiptNo: exchangeRef, exchangeCredit: totals.credit }
            : {}),
        }
      : lastSale;
    return source ? saleReceiptPreview(source, member, "sale") : "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptPreview, displayKey, method, lastSale, member]);

  const terminalKey = readTerminalConfig()?.tokenId ?? currentStore.id ?? "default";

  const closeShiftFromRegister = async () => {
    // F9 and the button can both fire before the permission dialog mounts.
    if (!activeShift || shiftClosing || checkingCloseRef.current || closeShiftDialogId === activeShift.id) return;
    checkingCloseRef.current = true;
    setCheckingClose(true);
    try {
      if (!(await requirePermission("can_close_shift"))) return;
      const grant = await authorize({
        action: "shift_close",
        title: "Authorise shift close",
        reason: "Closing the shift produces the final drawer count and Z report.",
        storeId: currentStore.id,
        terminalId: terminalKey,
        requestedBy: user?.staffId ?? user?.name ?? null,
      });
      if (!grant.ok) return;
      setCloseShiftDialogId(activeShift.id);
    } catch (error) {
      notifyError(error, "Checking shift close permission");
    } finally {
      checkingCloseRef.current = false;
      setCheckingClose(false);
    }
  };

  const billShortcuts = [
    {
      label: "Exchange", icon: Repeat, visible: visible("register.exchange"),
      disabled: false, open: () => void beginExchange(),
    },
    {
      label: "Manage Booking", icon: CalendarClock, visible: true, count: activeBookingCount,
      disabled: tillLocked, open: () => setBookingHubOpen(true),
    },
  ].filter(action => action.visible).map(({ label, icon: Icon, count, disabled, open }) => {
    const content = (
      <>
        <Icon className="size-4" aria-hidden />
        {label}
        {!!count && <Badge className="ml-auto h-5 min-w-5 justify-center px-1.5 text-[10px]">{count}</Badge>}
      </>
    );
    return inlineBillTools ? (
      <Button key={label} type="button" variant="outline" disabled={disabled} onClick={open}>
        {content}
      </Button>
    ) : (
      <DropdownMenuItem key={label} disabled={disabled} onSelect={open}>
        {content}
      </DropdownMenuItem>
    );
  });

  const slot_billHeader = (
    <div className="selling-bill-header flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
      <div className="grid min-w-0 grow grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><ReceiptText className="size-5" aria-hidden /></span>
          <div className="min-w-0">
          <p className="text-lg font-semibold tracking-tight">Current bill</p>
          <p className="numeric mt-1 break-all text-sm font-semibold leading-snug text-primary" aria-label="Current bill number">
            {billNo ? `#${billNo}` : "New bill — scan an item to start"}
          </p>
          {appliedApproval && (
            <p className="break-words text-xs font-medium text-success">
              Approval certificate · {appliedApprovalText}
            </p>
          )}
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2 py-1 text-[11px] font-medium ${
            shiftClosing
              ? "border-warning/40 bg-warning/10 text-warning"
              : activeShift
              ? "border-success/40 bg-success/10 text-success"
              : "border-destructive/40 bg-destructive/10 text-destructive"
          }`}
        >
          {shiftClosing ? "Closing" : activeShift ? "Shift open" : "No shift open"}
        </span>
      </div>
      {lines.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="selling-clear rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          aria-label="Clear current bill"
          title="Clear current bill"
          onClick={() => void clearCart("clear")}
        >
          <Trash2 aria-hidden />
        </Button>
      )}
    </div>
  );

  const focusBarcode = () => document.querySelector<HTMLInputElement>("[data-scan-focus] input")?.focus();
  function closeProductSearch() {
    setProductSearchOpen(false);
    setQuery("");
    focusBarcode();
  }

  const slot_scanBar = (
    <div className="selling-scan-row" data-scan-focus>
      <ScanBar onScan={scanCode} inlineAdd />
      <Button type="button" variant="outline" size="icon" className="selling-scan-search"
        aria-label={productSearchOpen ? "Close search" : "Search"}
        title={productSearchOpen ? "Close search" : "Search products"}
        aria-expanded={productSearchOpen} aria-controls={productSearchOpen ? "register-product-search" : undefined}
        disabled={!activeShift && !productSearchOpen}
        onClick={() => productSearchOpen ? closeProductSearch() : setProductSearchOpen(true)}>
        {productSearchOpen ? <X aria-hidden /> : <Search aria-hidden />}
      </Button>
    </div>
  );

  const workspaceBackButton = (
    <Button
      variant="outline"
      size="sm"
      className="selling-back"
      aria-label="Back to workspace"
      title="Back to workspace"
      onClick={() => void navigate({ to: "/", search: {}, replace: true })}
    >
      <ArrowLeft aria-hidden="true" /><span>Back to workspace</span>
    </Button>
  );

  const slot_standardProductLookup = (
    <section className="flex h-full min-h-0 flex-col bg-background">
      <div className="register-lookup-controls space-y-3 border-b border-border bg-card p-3 sm:p-4">
        <div className="selling-register-tools">
          {workspaceBackButton}
          <SellingShortcuts placement="lookup" />
        </div>
        <div className="selling-lookup-heading">
          <div className="min-w-0">
            <p className="text-base font-semibold tracking-tight">Product lookup</p>
            <p className="break-words text-xs text-muted-foreground">{currentStore.name}</p>
          </div>
          {activeShift ? (
            visible("register.closeShift") && (
              <Button type="button" variant="outline" className="selling-shift-control selling-shift-close"
                aria-keyshortcuts="F9" aria-busy={checkingClose}
                disabled={shiftClosing || checkingClose}
                onClick={() => void closeShiftFromRegister()}>
                <Clock3 aria-hidden="true" />
                {shiftClosing ? "Closing…" : checkingClose ? "Checking…" : "Close shift"}
              </Button>
            )
          ) : (
            <Button type="button" className="selling-shift-control" onClick={() => setOpenShiftOpen(true)}>
              <Clock3 aria-hidden="true" /> Open shift
            </Button>
          )}
        </div>
        {slot_scanBar}
        {productSearchOpen && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="register-product-search"
              autoFocus
              value={query}
              disabled={!activeShift}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  closeProductSearch();
                }
              }}
              placeholder="Name, SKU, barcode or category"
              aria-label="Search products"
              className="h-12 rounded-xl pl-10 text-base"
            />
          </div>
        )}
      </div>

      <ScrollArea className={`register-lookup-results min-h-24 flex-1 ${deferredProductQuery.trim() ? "" : "register-lookup-suggestions"}`}>
        <div className="space-y-2 p-3">
          {!deferredProductQuery.trim() && recommendedProducts.length > 0 && (
            <p className="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Frequent &amp; recent
            </p>
          )}
          {standardLookupProducts.map((product) => (
            <Button
              key={product.id}
              type="button"
              variant="outline"
              disabled={!activeShift}
              onClick={() => addLine(product.id)}
              className="grid h-auto min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl bg-card px-3 py-3 text-left font-normal shadow-none transition-colors hover:border-primary/60 hover:bg-primary/5"
            >
              <span className="min-w-0">
                <span className="block break-words text-sm font-medium leading-snug">{product.name}</span>
                <span className="numeric block break-words text-xs text-muted-foreground">
                  {product.sku} · {stockAt(product, currentStore.id)} in stock
                </span>
              </span>
              <span className="selling-product-price numeric shrink-0 text-sm font-semibold text-primary">
                <span>{money(product.price)}</span>
                <span className="selling-add-hint">+ Add to cart</span>
              </span>
            </Button>
          ))}
          {allLookupProducts.length > standardLookupProducts.length && (
            <Button variant="outline" className="w-full" onClick={() => setLookupLimit(limit => limit + 20)}>
              Show more ({standardLookupProducts.length} of {allLookupProducts.length})
            </Button>
          )}
          {!standardLookupProducts.length && (
            <div className="px-4 py-10 text-center">
              <PackageSearch className="mx-auto size-8 text-muted-foreground/60" />
              <p className="mt-3 text-sm text-muted-foreground">
                {deferredProductQuery.trim()
                  ? `No products match “${deferredProductQuery.trim()}”.`
                  : "Looking for more items? Search above."}
              </p>
            </div>
          )}
        </div>
      </ScrollArea>

      <div className="shrink-0 border-t border-border p-3">
        <Button variant="outline" className="h-auto min-h-10 w-full gap-2 whitespace-normal rounded-lg px-3 py-2 text-xs" disabled={!activeShift} onClick={() => setCatalogOpen(true)}>
          <PackageSearch className="size-4" /> Browse all / Advanced search
        </Button>
      </div>
    </section>
  );

  const slot_memberSearch = (
      <div className="selling-member min-w-0">
        {member ? (
          <div className="flex items-center gap-2 rounded-lg border border-accent/50 bg-accent/10 px-3 py-2">
            <BadgeCheck className="size-4 shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-medium">{member.name}</p>
              <p className="numeric whitespace-normal break-words text-xs text-muted-foreground">
                {member.code} · {member.tier} · {member.points} pts · {member.phone}
              </p>
            </div>
            {can("can_view_member_history") && (
              <Button
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                aria-label="Purchase history"
                onClick={() => setHistoryMemberId(memberId)}
              >
                <History className="size-3.5" />
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
              aria-label="Detach member"
              onClick={() => setMemberId(null)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        ) : null}
        {member && memberVouchers.length ? (
          <Button
            variant="outline"
            size="sm"
            className="mt-2 h-8 w-full text-xs"
            onClick={() => setVoucherPickerOpen(true)}
          >
            <TicketPercent className="size-3.5" /> Vouchers ({memberVouchers.length})
          </Button>
        ) : null}
        {member ? null : (
          <>
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={memberInputRef}
                  value={memberQuery}
                  onChange={(e) => setMemberQuery(e.target.value)}
                  aria-label="Search loyalty member"
                  placeholder="Member name or phone"
                  className="h-11 rounded-lg pl-9 text-sm"
                />
              </div>
              {can("can_add_member") && (
                <Button
                  variant="outline"
                  aria-label="New member"
                  title="New member"
                  size="icon"
                  className="size-11 shrink-0 rounded-lg"
                  onClick={() => setQuickMemberOpen(true)}
                >
                  <UserPlus className="size-4" />
                </Button>
              )}
            </div>
            <div className="selling-member-results mt-2 space-y-1 empty:hidden">
              {memberMatches.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1.5"
                >
                  <div className="min-w-0 grow basis-32">
                    <p className="break-words text-sm font-medium">{m.name}</p>
                    <p className="numeric text-[11px] text-muted-foreground">
                      {m.phone} · {m.points} pts · {m.tier}
                    </p>
                  </div>
                  {can("can_view_member_history") && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      onClick={() => setHistoryMemberId(m.id)}
                    >
                      <History className="size-3" /> History
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => attachMember(m)}
                  >
                    <UserPlus className="size-3" /> Attach
                  </Button>
                </div>
              ))}
              {memberQuery.trim() && !memberMatches.length && (
                <div className="space-y-2 py-1">
                  <p className="text-[11px] text-muted-foreground">
                    No member matches “{memberQuery}”.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      onClick={() => {
                        setMemberQuery("");
                        memberInputRef.current?.focus();
                      }}
                    >
                      <Search className="size-3" /> Search again
                    </Button>
                    {can("can_add_member") && (
                      <Button
                        size="sm"
                        className="h-7 text-[11px]"
                        onClick={() => setQuickMemberOpen(true)}
                      >
                        <UserPlus className="size-3" /> Enroll new member
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
  );

  const slot_cartLines = (
    <>
      <ScrollArea
        className="min-h-0 flex-1"
        data-register-cart
        tabIndex={-1}
        aria-label="Current cart"
      >
        <div className="register-lines">
          {lines.map((l, i) => (
            <div
              key={`${l.credit ? "C" : "S"}-${l.productId}-${i}`}
              className={l.credit ? "bg-accent/5" : undefined}
            >
              <div className="register-line grid items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="min-w-0 break-words">{l.name}</span>
                    {l.credit && (
                      <Badge variant="outline" className="ml-2 text-[10px]">
                        credit
                      </Badge>
                    )}
                    {l.foc && (
                      <Badge className="ml-2 bg-success/15 text-[10px] text-success">
                        FREE PROMO
                      </Badge>
                    )}
                    {l.bookingRef && (
                      <Badge variant="outline" className="ml-2 text-[10px]">
                        {l.bookingRef}
                      </Badge>
                    )}
                  </div>
                  {l.bookingId && (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {[
                        l.job?.racketModel,
                        l.job?.stringType,
                        l.job?.tensionMain || l.job?.tensionCross
                          ? `${l.job?.tensionMain ?? "—"}x${l.job?.tensionCross ?? l.job?.tensionMain ?? "—"} ${l.job?.tensionUnit ?? "lb"}`
                          : "",
                        l.job?.stencil ? "stencil" : "",
                        l.job?.overgrip ? "overgrip" : "",
                        l.job?.promisedAt
                          ? `ready ${posDisplayDateTime(new Date(l.job.promisedAt))}`
                          : "",
                      ]
                        .filter(Boolean)
                        .map((chip) => (
                          <Badge
                            key={chip as string}
                            variant="secondary"
                            className="text-[10px] font-normal"
                          >
                            {chip}
                          </Badge>
                        ))}
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-[11px]"
                        onClick={() => editBookingSpecs(l.bookingId!)}
                      >
                        Edit specs
                      </Button>
                    </div>
                  )}
                  <div className="numeric flex flex-wrap gap-x-2 text-muted-foreground">
                    {(l.qty !== 1 || !lineAmounts[i].saving) && (
                      <span>{money(l.price)}{l.qty > 1 ? " each" : ""}</span>
                    )}
                    {lineAmounts[i].saving > 0 && (
                      <span className="font-medium text-success">Saved {money(lineAmounts[i].saving)}</span>
                    )}
                    {taxSettings.enabled && <span>Tax {taxSettings.rate}%</span>}
                  </div>
                </div>
                {l.foc && !l.credit ? <span className="numeric text-sm">Qty {l.qty}</span> :
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="icon"
                    variant="outline"
                    className="size-9"
                    aria-label={`Decrease quantity for ${l.name}`}
                    onClick={() => void setQty(i, -1)}
                  >
                    <Minus className="size-3" />
                  </Button>
                  <span className="numeric min-w-7 text-center text-sm">{l.qty}</span>
                  <Button
                    size="icon"
                    variant="outline"
                    className="size-9"
                    aria-label={`Increase quantity for ${l.name}`}
                    onClick={() => void setQty(i, 1)}
                  >
                    <Plus className="size-3" />
                  </Button>
                </div>}
                {!l.credit && !l.foc && (
                  <div className="register-line-actions flex min-w-0 flex-col gap-1">
                    {(() => {
                      const offer = l.itemSaleBasePrice !== undefined ? itemOffers.get(recordId(l.productId)) : undefined;
                      return (
                        <ClearanceCartOffer
                          key={JSON.stringify([offer?.id, offer?.saleCampaign?.revision])}
                          line={l}
                          offer={offer}
                          discountAllowed={discountAllowed}
                          onManual={() => discountAllowed ? setPadTarget(i) : void unlockDiscounts()}
                          onChoose={clearanceChoice => patchLine(i, { clearanceChoice })}
                        />
                      );
                    })()}
                  </div>
                )}
                <span
                  className={`numeric register-line-total text-right text-sm font-semibold ${l.credit ? "text-accent" : ""}`}
                >
                  {!!l.clearanceChoice?.percent && (
                    <span className="basis-full text-sm font-semibold text-success">{l.clearanceChoice.percent}% discount</span>
                  )}
                  {lineAmounts[i].saving > 0 && (
                    <del className="text-sm font-normal text-muted-foreground">
                      <span className="sr-only">Original price </span>{money(lineAmounts[i].original)}
                    </del>
                  )}
                  <span>{money(lineAmounts[i].total)}</span>
                </span>
              </div>
            </div>
          ))}
          {!lines.length && (
            <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
              <span className="grid size-14 place-items-center rounded-2xl bg-muted text-muted-foreground"><PackageSearch className="size-6" aria-hidden /></span>
              <div className="space-y-1"><p className="text-base font-medium">Your bill is empty</p>
                <p className="text-sm text-muted-foreground">Scan a barcode or choose a product to get started.</p></div>
            </div>
          )}
        </div>
      </ScrollArea>
    </>
  );

  const atom_totalsBlock = (
    <div className="selling-totals w-full min-w-0 space-y-2 px-4 py-2 text-sm">
      {exchangeRef && (
        <div className="flex items-center justify-between rounded-md border border-accent/40 bg-accent/10 px-2 py-1.5 text-[11px]">
          <span className="min-w-0 break-words">Exchange against bill #{exchangeRef}</span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-9 shrink-0"
            aria-label="Remove exchange"
            title="Remove exchange"
            onClick={() => {
              setLines((ls) => ls.filter((l) => !l.credit));
              setExchangeRef(null);
            }}
          >
            <X className="size-4" />
          </Button>
        </div>
      )}
      <Row label={offerSaving > 0 ? "Before offers" : "Subtotal"} value={money(r2(totals.subtotal + offerSaving))} />
      {totals.lineDiscount > 0 && <Row label="Item discounts" value={`−${money(totals.lineDiscount)}`} />}
      {totals.credit > 0 && (
        <Row label={`Store credit #${exchangeRef ?? ""}`} value={`-${money(totals.credit)}`} />
      )}
      <Row label="Bill discount" value={
        cartDiscount ? (cartDiscountType === "percent" ? `${cartDiscount}%` : money(cartDiscount)) : "—"
      } />
      {totals.billDiscount > 0 && (
        <Row
          label={promo.promoDiscount > 0 || billCouponDiscount > 0 ? "Bill savings incl. offers" : "Bill savings"}
          value={`−${money(totals.billDiscount)}`}
        />
      )}
      {promo.promoDiscount > 0 && (
        <Row
          label={promo.promoDiscount > totals.billDiscount ? "Promotion before bill limit" : "Includes promotion discount"}
          value={money(promo.promoDiscount)}
        />
      )}
      {totalSaving > 0 ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-emerald-800 dark:text-emerald-300" aria-label="Total discount applied">
          <span className="text-sm font-semibold">{offerSaving > 0 ? "Total saved incl. offers" : "Discount applied"}</span>
          <strong className="numeric text-xl font-bold">−{money(totalSaving)}</strong>
        </div>
      ) : <Row label="Discount applied" value={money(-totals.discount || 0)} />}
      {taxSettings.enabled && !!totals.tax && (
        <Row
          label={
            taxSettings.mode === "inclusive"
              ? `Tax ${taxSettings.rate}% (included)`
              : `Tax ${taxSettings.rate}%`
          }
          value={money(totals.tax)}
        />
      )}
      {rounding.adjustment !== 0 && (
        <Row
          label={rounding.adjustment < 0 ? roundingOf(state.settings.integrations.rounding).receiptLabel : "Round up"}
          value={`${rounding.adjustment < 0 ? "−" : "+"}${money(Math.abs(rounding.adjustment))}`}
        />
      )}
      {promo.applied.length > 0 && (
        <div className="rounded-md border border-success/30 bg-success/5 px-2 py-2">
          <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-success">
            <Sparkles className="size-3" /> Active promotions applied
          </p>
          <ul className="mt-1 space-y-0.5">
            {promo.applied.map((a) => (
              <li key={a.id} className="text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground">{a.name}</span> · {a.detail}
              </li>
            ))}
          </ul>
          {member && (
            <p className="numeric mt-1 text-[11px] text-muted-foreground">
              {member.name} earns {pointsEarned} pts on this bill
            </p>
          )}
        </div>
      )}
      {coupon && (
        <div className="flex items-center justify-between rounded-md border border-primary/40 bg-primary/10 px-2 py-1.5 text-[11px]">
          <span className="min-w-0 break-words">
            Coupon <span className="font-semibold">{coupon.code}</span> ·{" "}
            {coupon.scope === "item" ? coupon.productName : "whole bill"} ·{" "}
            <span className="numeric">-{money(coupon.discount)}</span>
          </span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-9 shrink-0"
            aria-label="Remove coupon"
            title="Remove coupon"
            onClick={removeCoupon}
          >
            <X className="size-4" />
          </Button>
        </div>
      )}
    </div>
  );

  const atom_balanceDue = (
    <div className="flex h-full min-w-0 items-center justify-between gap-3 px-4">
      <span className="text-base font-semibold">
        {refundDue > 0 ? "Refund due" : "Balance due"}
      </span>
      <span
        className={`numeric text-2xl font-bold ${refundDue > 0 ? "text-accent" : "text-primary"}`}
      >
        {money(refundDue > 0 ? refundDue : balanceDue)}
      </span>
    </div>
  );

  const receiptToggle = <Button type="button" variant={printThisBill ? "outline" : "secondary"}
    aria-label="Skip printing this bill" aria-pressed={!printThisBill}
    title={printThisBill ? "Printing on. Click to skip the receipt for this bill only." : "Printing off for this bill only. The drawer still follows its cash-payment rules."}
    disabled={saving || !lines.length} onClick={() => setPrintThisBill(value => !value)}>
    {printThisBill ? <Printer className="size-4" /> : <PrinterX className="size-4" />}
    <span>{printThisBill ? "Print on" : "Print off"}</span>
  </Button>;
  const showCharge = visible("register.paymentExecution") && can("can_process_sale");
  const canHold = visible("register.holdOrder") && can("can_hold_cart");
  const canViewHeld = visibleRoute("/holds") && can("can_view_held_orders");
  const showBillTools = canViewHeld || (canHold && lines.length > 0);
  const billDiscountLabel = !discountAllowed
    ? "Bill discount locked · supervisor override"
    : cartDiscount ? "Edit bill discount" : "Add bill discount";
  const billOffers = (
    <div className="selling-bill-offers">
      {visible("register.coupon") && (
        <Button type="button" variant="outline" disabled={tillLocked} title={tillLocked ? lockedReason : "Add voucher or apply coupon"}
          onClick={() => setCouponOpen(true)}>
          <TicketPercent aria-hidden />
          <span>Add voucher</span>
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        className="selling-bill-discount border-primary/25 bg-primary/5 text-primary hover:bg-primary/10"
        aria-label={billDiscountLabel}
        title={billDiscountLabel}
        onClick={() => discountAllowed ? setPadTarget("bill") : void unlockDiscounts()}
      >
        {!discountAllowed ? <LockKeyhole aria-hidden /> : cartDiscountType === "percent" ? <Percent aria-hidden /> : <DollarSign aria-hidden />}
        <span>{!discountAllowed ? "Unlock discount" : cartDiscount ? "Edit discount" : "Add discount"}</span>
      </Button>
    </div>
  );
  const billActions = (
    <div className="selling-footer-actions">
      {showCharge && receiptToggle}
      {showBillTools && (
        <HeldBillsButton
          key={currentStore.id}
          held={held}
          storeId={currentStore.id}
          currentDraftId={getDraftId()}
          currentBillNo={billNo}
          hasCart={lines.length > 0}
          canHold={canHold}
          canView={canViewHeld}
          canReopen={can("can_reopen_held_order")}
          lockedReason={tillLocked ? lockedReason : saving ? "Saving the bill…" : undefined}
          onHold={() => holdOrder()}
          onReopen={resumeHeld}
        />
      )}
      {showCharge && (
        <ActionButton
          layout="inline"
          className="h-full w-full rounded-xl border-transparent bg-primary px-6 text-lg font-semibold text-primary-foreground shadow-md transition-[transform,box-shadow] hover:bg-primary/90 hover:shadow-lg active:scale-[0.995]"
          disabled={!lines.length || tillLocked || (refundDue > 0 && !canRefund)}
          disabledReason={tillLocked ? lockedReason : undefined}
          onClick={() => openPayment()}
          icon={<Banknote className="size-5" />}
          label={
            !activeShift
              ? "Shift closed — selling locked"
              : refundDue > 0
                ? canRefund
                  ? `Refund ${money(refundDue)}`
                  : "Refunds locked for this user"
                : `Charge ${money(balanceDue)}`
          }
        />
      )}
    </div>
  );

  const lastBillMessage = lastSale && state.settings.whatsapp.enabled && can("can_send_whatsapp_bill") ? (
    <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
      <Input
        value={waNumber}
        onChange={(e) => setWaNumber(e.target.value)}
        placeholder="WhatsApp number"
        className="numeric h-9 w-44"
      />
      <Button
        variant="outline"
        size="sm"
        disabled={waSending || !waNumber.trim()}
        onClick={() => void sendSaleOnWhatsApp(lastSale, waNumber)}
      >
        <MessageCircle className="size-4" />
        {waSending ? "Sending…" : "Send bill"}
      </Button>
    </div>
  ) : null;

  const slot_billFooter = (
    <div className="selling-payment">
      <div className="selling-summary">
        {atom_totalsBlock}
        <div className="selling-balance">{atom_balanceDue}</div>
      </div>
      <div className="selling-charge">
        {billOffers}
        {(showCharge || showBillTools) && billActions}
      </div>
    </div>
  );

  const registerActionHandlers: ActionHandlers = {
    "cart.focus": () => {
      const cart = document.querySelector<HTMLElement>("[data-register-cart]");
      cart?.scrollIntoView({ block: "nearest", inline: "nearest" });
      cart?.focus({ preventScroll: true });
    },
    "cart.charge": () => openPayment(),
    "cart.fastCash": () => openPayment(),
    "cart.clear": () => void clearCart("clear"),
    "cart.coupon": () => setCouponOpen(true),
    "cart.split": () => setSplitOpen(true),
    "cart.receipt": () => setReceiptPreview((v) => !v),
    "cart.barcode": focusBarcode,
    "hold.new": () => {
      if (can("can_hold_cart")) void holdOrder();
    },
    "void.cart": () => void clearCart(),
    "book.hub": () => {
      if (can("can_manage_bookings")) setBookingHubOpen(true);
    },
    "shift.open": () => { if (!shiftClosing) setOpenShiftOpen(true); },
    "shift.close": closeShiftFromRegister,
    "drawer.open": () => {
      void requirePermission("can_open_drawer").then((approved) => {
        if (!approved) return;
        setNoSaleNote("");
        setNoSaleReason("");
        setNoSaleOpen(true);
      });
    },
    "member.add": () => {
      if (can("can_add_member")) setQuickMemberOpen(true);
    },
    "product.search": () => setCatalogOpen(true),
    "exchange.open": () => void beginExchange(),
    ...(lastSale && can("can_reprint_bill")
      ? {
          "receipt.reprint": () =>
            printSaleReceipt(
              lastSale,
              state.members.find((m) => m.id === lastSale.memberId) ?? null,
              "duplicate",
            ),
        }
      : {}),
  };

  return (
    <AppShell>
      <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
          <ZoomCanvas>
            <RegisterActionsProvider handlers={registerActionHandlers}>
              <div className="flex h-full min-h-0 flex-col">
                <div className="register-standard-viewport min-h-0 w-full flex-1">
                  <div className="pos-scaled register-standard">
                    {/* Product lookup stays deliberately smaller than the sale. */}
                    <section
                      className="register-lookup flex flex-col border-b border-border"
                      style={{ ["--lookup-w" as string]: `${lookupWidth}px` }}
                    >
                      {slot_standardProductLookup}
                    </section>

                    <ColumnResizer
                      width={lookupWidth}
                      onWidth={setLookupWidth}
                      min={240}
                      max={1200}
                      direction="right"
                      label="Resize product lookup"
                    />

                    {/* Current sale owns the remaining width. */}
                    <section className="register-sale flex flex-col bg-background">
                      {slot_billHeader}

                      <div className="selling-bill-tools border-b border-border bg-card" ref={measureBillTools}>
                        {slot_memberSearch}
                        {/* Only the selected dialog should lock background interaction.
                            Keep the item chooser inside this menu even on narrow phones. */}
                        <DropdownMenu modal={false} onOpenChange={open => { if (!open) setActionsPage("main"); }}>
                          <div className="selling-member-actions">
                            {inlineBillTools && billShortcuts}
                            <DropdownMenuTrigger asChild>
                              <Button type="button" variant="outline" size="icon" className="selling-more-trigger"
                                aria-label="More actions" title="More actions">
                                <Ellipsis className="size-5" />
                              </Button>
                            </DropdownMenuTrigger>
                          </div>
                          <DropdownMenuContent
                            align="end"
                            collisionPadding={10}
                            aria-label={choosingPriceItem ? "Choose a bill item" : "More actions"}
                            className="selling-actions-menu w-64 max-w-[calc(100vw-20px)] rounded-xl p-1.5"
                            onCloseAutoFocus={event => {
                              // A delayed close must not take focus from a reopened menu or its dialog.
                              if (document.querySelector('[role="dialog"][data-state="open"], .selling-actions-menu[data-state="open"]')) {
                                event.preventDefault();
                              }
                            }}
                          >
                            {choosingPriceItem ? (
                              <>
                                <DropdownMenuItem
                                  key="back"
                                  ref={focusMenuItem}
                                  onSelect={event => { event.preventDefault(); setActionsPage("back-from-price"); }}
                                >
                                  <ArrowLeft /> Back to actions
                                </DropdownMenuItem>
                                <DropdownMenuLabel>Choose a bill item</DropdownMenuLabel>
                                {lines.map((line, index) => !line.credit && !line.foc && (
                                  <DropdownMenuItem key={index} className="justify-between" disabled={tillLocked || saving}
                                    onSelect={() => {
                                      setPriceTarget(index);
                                      setPriceDraft(String(line.price));
                                      setPriceReason("");
                                    }}>
                                    <span className="min-w-0 break-words">{index + 1}. {line.name} × {line.qty}</span>
                                    <span className="shrink-0 tabular-nums">{money(line.price)}</span>
                                  </DropdownMenuItem>
                                ))}
                              </>
                            ) : (
                              <>
                                <DropdownMenuItem onSelect={() => setReceiptPreview(true)}>
                                  <Printer /> Receipt
                                </DropdownMenuItem>
                                {!inlineBillTools && billShortcuts}
                                {visible("register.splitBill") && (
                                  <DropdownMenuItem disabled={balanceDue <= 0 || tillLocked} onSelect={() => setSplitOpen(true)}>
                                    <Split /> Split bill
                                  </DropdownMenuItem>
                                )}
                                {lines.some(line => !line.credit && !line.foc) && (
                                  <DropdownMenuItem disabled={tillLocked || saving}
                                    ref={actionsPage === "back-from-price" ? focusMenuItem : undefined}
                                    onSelect={event => { event.preventDefault(); setActionsPage("price-items"); }}>
                                    <Pencil /> Price override <ChevronRight className="ml-auto" />
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem disabled={tillLocked} onSelect={async () => {
                                  if (!(await requirePermission("can_open_drawer"))) return;
                                  setNoSaleNote("");
                                  setNoSaleReason("");
                                  setNoSaleOpen(true);
                                }}>
                                  <Vault /> Open cash drawer
                                </DropdownMenuItem>
                                <SellingShortcuts placement="actions" />
                                {lastSale && lastSale.storeId === currentStore.id && can("can_reprint_bill") && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuLabel className="break-words text-muted-foreground">
                                      Last bill · {lastSale.receiptNo}
                                    </DropdownMenuLabel>
                                    <DropdownMenuItem disabled={tillLocked} onSelect={() => {
                                      printSaleReceipt(
                                        lastSale,
                                        state.members.find((m) => m.id === lastSale.memberId) ?? null,
                                        "duplicate",
                                      );
                                      logTicketEvent(TICKET_ACTIONS.reprinted, {
                                        saleId: lastSale.id,
                                        receiptNo: lastSale.receiptNo,
                                        template: "duplicate",
                                        storeId: currentStore.id,
                                      });
                                    }}>
                                      <Printer /> Reprint
                                    </DropdownMenuItem>
                                    <DropdownMenuItem disabled={tillLocked} onSelect={() => {
                                      printSaleReceipt(lastSale, null, "gift");
                                      logger.log("print", "Gift receipt printed", "register", {
                                        saleId: lastSale.id,
                                        receiptNo: lastSale.receiptNo,
                                      });
                                    }}>
                                      <Gift /> Gift
                                    </DropdownMenuItem>
                                    <DropdownMenuItem disabled={tillLocked} onSelect={() => {
                                      printSaleReceipt(lastSale, null, "kitchen");
                                      logger.log("print", "Kitchen receipt printed", "register", {
                                        saleId: lastSale.id,
                                        receiptNo: lastSale.receiptNo,
                                      });
                                    }}>
                                      <ChefHat /> Kitchen
                                    </DropdownMenuItem>
                                  </>
                                )}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-destructive focus:text-destructive"
                                  disabled={!lines.length || tillLocked} onSelect={() => void clearCart()}>
                                  <Trash2 /> Void cart
                                </DropdownMenuItem>
                                {tillLocked && <DropdownMenuLabel className="text-muted-foreground">{lockedReason}</DropdownMenuLabel>}
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>

                      {slot_cartLines}

                      {slot_billFooter}
                      {lastBillMessage}
                    </section>
                  </div>
                </div>
              </div>
            </RegisterActionsProvider>
            {/* Unknown scans and manual lookups land in the search & add modal. */}
            <ProductSearchDialog
              open={catalogOpen}
              onOpenChange={(v) => {
                setCatalogOpen(v);
                if (!v) {
                  setUnknownCode(null);
                  if (!productSearchOpen) setQuery("");
                }
              }}
              query={query}
              onQueryChange={setQuery}
              products={visibleProducts}
              search={lookup.search}
              storeId={currentStore.id}
              unknownCode={unknownCode}
              canCreateProduct={can("can_add_new_product")}
              canLinkBarcode={can("can_link_product_barcode")}
              onAdd={(id) => {
                const product = visibleProducts.find(candidate => candidate.id === id);
                addLine(id, product ? variantForBarcode(product, query) : undefined);
                setCatalogOpen(false);
                setUnknownCode(null);
                setQuery("");
              }}
              onLinkBarcode={async (id, code) => {
                if (!can("can_link_product_barcode")) {
                  toast.error("Link barcodes to products permission required");
                  return;
                }
                const product = productsById.get(id);
                if (!product) return;
                await upsertProduct({
                  ...product,
                  barcodes: Array.from(new Set([...(product.barcodes ?? []), code])),
                  ...(product.barcode || !can("can_edit_product_details") ? {} : { barcode: code }),
                });
                toast.success(`${code} linked to ${product.name}`);
                addLine(id);
                setUnknownCode(null);
                setQuery("");
              }}
              onCreateProduct={async (draft) => {
                if (!can("can_add_new_product")) {
                  toast.error("Add new products permission required");
                  return;
                }
                const created = {
                  id: crypto.randomUUID(),
                  name: draft.name,
                  sku: draft.sku,
                  barcode: draft.barcode,
                  category: draft.category,
                  price: draft.price,
                  cost: 0,
                  stockByStore: { [currentStore.id]: 1 },
                  reorderLevel: 0,
                  taxRate: state.settings.tax.enabled ? state.settings.tax.rate / 100 : 0,
                };
                await upsertProduct(created);
                toast.success(`${created.name} added to the catalogue`);
                addLine(created.id);
                setUnknownCode(null);
                setQuery("");
              }}
            />
          </ZoomCanvas>
        </div>
      </div>

      {/* Live receipt preview overlay */}
      <Sheet open={receiptPreview} onOpenChange={setReceiptPreview}>
        <SheetContent side="right" className="w-[min(420px,100vw)] sm:max-w-none">
          <SheetHeader>
            <SheetTitle>Live receipt preview</SheetTitle>
          </SheetHeader>
          <div className="mt-4 h-[calc(100vh-8rem)] overflow-hidden rounded-md border border-border bg-white">
            {previewHtml ? (
              <iframe title="Receipt preview" srcDoc={previewHtml} className="h-full w-full" />
            ) : (
              <p className="p-6 text-center text-sm text-muted-foreground">
                Add items to the ticket to preview the printed receipt.
              </p>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* Apply coupon */}
      <Dialog open={couponOpen} onOpenChange={setCouponOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Add voucher or coupon</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="register-coupon-code">Voucher or coupon code</Label>
            <Input
              id="register-coupon-code"
              autoFocus
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value)}
              placeholder="Scan a voucher or enter a code"
            />
            {isVoucherCode(couponCode) ? (
              <p className="text-sm text-muted-foreground">The voucher determines which items qualify.</p>
            ) : state.promotions.some((rule) => rule.type === "code" && rule.name.toUpperCase() === couponCode.trim().toUpperCase()) ? (
              <p className="text-sm text-muted-foreground">The campaign’s saved bill/item scope and store coverage apply automatically.</p>
            ) : <><Label>Apply to</Label>
            <div className="flex gap-2">
              <Button
                size="sm"
                className="flex-1"
                variant={couponScope === "bill" ? "default" : "outline"}
                onClick={() => setCouponScope("bill")}
              >
                Whole bill
              </Button>
              <Button
                size="sm"
                className="flex-1"
                variant={couponScope === "item" ? "default" : "outline"}
                onClick={() => setCouponScope("item")}
              >
                Single item
              </Button>
            </div>
            {couponScope === "item" && (
              <div className="max-h-40 space-y-1 overflow-auto rounded-md border border-border p-2">
                {lines.filter((l) => !l.credit && !l.foc).length === 0 && (
                  <p className="text-[11px] text-muted-foreground">
                    No eligible items in the cart.
                  </p>
                )}
                {lines
                  .filter((l) => !l.credit && !l.foc)
                  .map((l) => (
                    <button
                      key={l.productId}
                      onClick={() => setCouponLine(l.productId)}
                      className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs ${
                        couponLine === l.productId
                          ? "bg-primary text-primary-foreground"
                          : "hover:bg-muted"
                      }`}
                    >
                      <span className="truncate">{l.name}</span>
                      <span className="numeric">×{l.qty}</span>
                    </button>
                  ))}
              </div>
            )}
            </>}
            <p className="text-[11px] text-muted-foreground">
              Codes match an active promotion by name. Every application, its scope and the item it
              touched are written to the audit trail with a timestamp.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCouponOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => {
              if (tillLocked) return;
              if (!isVoucherCode(couponCode)) return void applyCoupon();
              setCouponOpen(false);
              setCouponCode("");
              void applyVoucher(couponCode);
            }}>Apply</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Split bill */}
      <Dialog open={splitOpen} onOpenChange={setSplitOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Split bill</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Bill total</span>
              <span className="numeric font-semibold">{money(balanceDue)}</span>
            </div>
            <div className="space-y-1">
              <Label>Split between</Label>
              <div className="flex items-center gap-2">
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => setSplitWays((n) => Math.max(2, n - 1))}
                >
                  <Minus className="size-3" />
                </Button>
                <span className="numeric w-10 text-center text-lg font-semibold">{splitWays}</span>
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => setSplitWays((n) => Math.min(12, n + 1))}
                >
                  <Plus className="size-3" />
                </Button>
                <span className="text-sm text-muted-foreground">guests</span>
              </div>
            </div>
            <div className="rounded-md border border-border p-3">
              {splitShares.map((amount, i) => (
                <div key={i} className="flex items-center justify-between py-0.5 text-sm">
                  <span className="text-muted-foreground">Guest {i + 1}</span>
                  <span className="numeric font-semibold">{money(amount)}</span>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Take each share as a separate tender, then complete the bill on the final payment.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSplitOpen(false)}>
              Close
            </Button>
            <Button
              onClick={() => {
                setSplitOpen(false);
                logger.log("sale", "Bill split across guests", "register", {
                  ways: splitWays,
                  billTotal: balanceDue,
                  shares: splitShares,
                  storeId: currentStore.id,
                  memberId,
                });
                openPayment("cash");
              }}
            >
              Take payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cross-store stock */}
      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetailId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{detail?.name}</DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="space-y-3">
              <p className="numeric text-xs text-muted-foreground">
                {detail.sku} · {detail.barcode} · {money(detail.price)}
              </p>
              <Separator />
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Stock across all locations
              </p>
              <div className="space-y-1">
                {state.stores.map((s) => {
                  const qty = stockAt(detail, s.id);
                  return (
                    <div
                      key={s.id}
                      className={`flex items-center justify-between rounded-md border px-3 py-2 text-sm ${
                        s.id === currentStore.id
                          ? "border-primary/50 bg-primary/10"
                          : "border-border"
                      }`}
                    >
                      <span>
                        {s.name}{" "}
                        <span className="text-[11px] text-muted-foreground">({s.code})</span>
                      </span>
                      <span
                        className={`numeric font-semibold ${
                          qty <= 0
                            ? "text-destructive"
                            : qty <= detail.reorderLevel
                              ? "text-warning"
                              : "text-foreground"
                        }`}
                      >
                        {qty}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Stock counts are shared company-wide. Financial metrics stay locked to{" "}
                {currentStore.name}.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={changeSale !== null}>
        <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Change for customer</AlertDialogTitle>
            <AlertDialogDescription>
              Sale {changeSale?.receiptNo} completed. Give the customer their change before continuing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="numeric text-center text-4xl font-bold">{money(changeSale?.change ?? 0)}</p>
          <p className="text-center text-sm text-muted-foreground">
            Total {money(changeSale?.total ?? 0)} · Received {money(changeSale?.paid ?? 0)}
          </p>
          <AlertDialogFooter>
            <Button onClick={dismissChange}>Change given — Close</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Payment */}
      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {refundDue > 0
                ? `Refund customer · ${money(refundDue)}`
                : `Take payment · ${money(balanceDue)}`}
            </DialogTitle>
          </DialogHeader>
          {exchangeRef && (
            <p className="rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-xs">
              Store credit of {money(totals.credit)} from bill #{exchangeRef} applied to this
              ticket.
            </p>
          )}
          <div className="grid grid-cols-5 gap-2">
            {tenderOptions.map((opt) => {
              const Icon = tenderIcon(opt.icon, opt.code);
              return (
                <button
                  key={opt.code}
                  onClick={() => {
                    setMethod(opt.code);
                    setTenderRef("");
                    setTenderRefNote("");
                  }}
                  className={`flex flex-col items-center gap-1 rounded-md border px-2 py-3 text-xs transition-colors ${
                    method === opt.code
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="size-4" />
                  {opt.name}
                </button>
              );
            })}
          </div>

          {needsTenderRef && refundDue === 0 && (
            <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3">
              <Label htmlFor="tender-reference">
                Enter voucher / coupon serial number & reference details
              </Label>
              <Input
                id="tender-reference"
                autoFocus
                value={tenderRef}
                onChange={(e) => setTenderRef(e.target.value)}
                placeholder="e.g. GV-2026-004512"
              />
              <Input
                value={tenderRefNote}
                onChange={(e) => setTenderRefNote(e.target.value)}
                placeholder="Issuer, batch or notes (optional)"
                className="text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                {activeMethodName} cannot be completed without this reference. It is stored against
                the bill for reconciliation.
              </p>
            </div>
          )}

          {method === "cash" && refundDue > 0 && (
            <p className="numeric text-sm text-muted-foreground">
              Pay {money(refundDue)} back to the customer as cash or store credit.
            </p>
          )}
          {method === "cash" && refundDue === 0 && (
            <div className="space-y-2">
              <Label>Cash tendered</Label>
              <Input
                value={tendered}
                onChange={(e) => setTendered(e.target.value)}
                className="numeric h-12 text-xl"
              />
              <div className="flex gap-2">
                {[balanceDue, 20, 50, 100].map((v, i) => (
                  <Button
                    key={i}
                    variant="outline"
                    size="sm"
                    onClick={() => setTendered(v.toFixed(2))}
                  >
                    {money(v)}
                  </Button>
                ))}
              </div>
              <p className="numeric text-sm text-muted-foreground">
                Change due {money(Math.max(0, Number(tendered || 0) - balanceDue))}
              </p>
            </div>
          )}
          {method === "points" && (
            <p className="text-sm text-muted-foreground">
              {member
                ? `${member.name} has ${member.points} points (100 pts = $1).`
                : "Attach a member to pay with points."}
            </p>
          )}
          {method === "card" && refundDue === 0 && tenders.length === 0 && (
            <div className="space-y-2">
              <Label>Bank / card machine used</Label>
              <CardMachineSelect accountId={cardAccountId} bankName={bankName}
                onChange={value => { setBankName(value.bankName); setCardAccountId(value.accountId); }} />
            </div>
          )}

          {refundDue === 0 && (
            <TenderSplit
              total={balanceDue}
              tenders={tenders}
              onChange={setTenders}
              onBeforeAdd={() => requirePermission("can_edit_tenders")}
            />
          )}
          {method === "bank_transfer" && (
            <div className="space-y-2 rounded-md border border-border p-3">
              <p className="text-xs text-muted-foreground">
                The customer screen is now showing your bank details and WhatsApp QR code so the
                shopper can transfer {money(balanceDue)}.
              </p>
              <div className="numeric space-y-0.5 text-sm">
                {state.settings.payment.bankName && <p>{state.settings.payment.bankName}</p>}
                {state.settings.payment.accountName && <p>{state.settings.payment.accountName}</p>}
                {state.settings.payment.accountNumber && (
                  <p className="font-bold">{state.settings.payment.accountNumber}</p>
                )}
              </div>
              <Label>Transfer reference / slip number</Label>
              <Input
                value={transferRef}
                onChange={(e) => setTransferRef(e.target.value)}
                placeholder="e.g. TRX-889210"
              />
            </div>
          )}

          <DialogFooter className="items-center gap-2">
            <div className="mr-auto flex items-center gap-2">{receiptToggle}<span className="text-xs text-muted-foreground">{printThisBill ? "Print receipt" : "No receipt · this bill only"}</span></div>
            {refundDue === 0 &&
              tenders.length > 0 &&
              validateTenders(balanceDue, tenders).error && (
                <span className="mr-auto text-[11px] font-medium text-destructive">
                  {validateTenders(balanceDue, tenders).error}
                </span>
              )}
            <Button variant="outline" onClick={() => setPayOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={completeSale}
              disabled={
                !can("can_process_sale") || saving ||
                (refundDue === 0 &&
                  tenders.length > 0 &&
                  !!validateTenders(balanceDue, tenders).error)
              }
            >
              {saving ? "Saving…" : printThisBill ? "Complete & print" : "Complete sale"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* No-sale drawer open */}
      <Dialog open={noSaleOpen} onOpenChange={setNoSaleOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Open drawer without a sale</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            This open is logged against {user?.name ?? "this user"} with a timestamp.
          </p>
          <div className="space-y-2">
            <Label htmlFor="no-sale-reason">Reason (type it out)</Label>
            <Input
              id="no-sale-reason"
              autoFocus
              value={noSaleReason}
              maxLength={NO_SALE_REASON_MAX}
              placeholder="e.g. Adding change float for the till"
              onChange={(e) => setNoSaleReason(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              {noSaleReason.trim().length < NO_SALE_REASON_MIN
                ? `Type at least ${NO_SALE_REASON_MIN} characters — no preset reasons.`
                : `${noSaleReason.trim().length}/${NO_SALE_REASON_MAX} characters`}
            </p>
            <Label>Note (optional)</Label>
            <Input value={noSaleNote} onChange={(e) => setNoSaleNote(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoSaleOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={noSaleReason.trim().length < NO_SALE_REASON_MIN}
              onClick={async () => {
                const reason = noSaleReason.trim();
                if (reason.length < NO_SALE_REASON_MIN) return;
                const approved = await requirePermission("can_no_sale_open");
                if (!approved) return;
                try {
                  await recordNoSale({
                    storeId: currentStore.id,
                    terminalId: null,
                    shiftId: activeShift?.id ?? null,
                    staffId: user?.staffId ?? "unknown",
                    staffName: user?.name ?? "Unknown",
                    role: user?.role ?? "unknown",
                    reason,
                    note: noSaleNote.trim(),
                    approvedBy: can("can_no_sale_open") ? null : "supervisor override",
                  });
                } catch (error) {
                  notifyError(error, "Logging the drawer opening");
                  return;
                }
                if (canOpenDrawer()) openCashDrawer();
                setNoSaleOpen(false);
                setNoSaleReason("");
                setNoSaleNote("");
                toast.success("Drawer opened and logged");
              }}
            >
              Open &amp; log
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Exchange lookup */}
      <Dialog
        open={exchangeOpen}
        onOpenChange={(o) => {
          setExchangeOpen(o);
          if (!o) {
            setBillHit(null);
            setPicks({});
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Exchange item</DialogTitle>
          </DialogHeader>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              lookupBill();
            }}
          >
            <div className="relative min-w-0 flex-1">
            <Input
              autoFocus
              value={billQuery}
              onChange={(e) => setBillQuery(e.target.value)}
              placeholder="Scan or type original bill number…"
              className={`numeric h-11 ${isNativeApp() ? "pr-12" : ""}`}
            />
            {isNativeApp() && (
              <Button type="button" variant="ghost" size="icon" className="absolute inset-y-0 right-1 my-auto size-8" aria-label="Scan original bill barcode" title="Scan original bill barcode" onClick={() => { void scanOnceNative().then((value) => { if (value) setBillQuery(value); }).catch((error) => toast.error(error instanceof Error ? error.message : "The camera is not available.")); }}>
                <ScanBarcode className="size-4" />
              </Button>
            )}
            </div>
            <Button type="submit" className="h-11">
              <Search className="size-4" /> Find
            </Button>
          </form>

          {isAdmin && <details className="rounded-md border p-3"><summary className="cursor-pointer font-medium">Old POS exchange · Admin</summary>
            <LegacyExchangeForm products={state.products} onAdd={async (reference, credits) => {
              if (!isAdmin) throw new Error("Only an administrator can enter an old POS exchange.");
              if (!activeShift) throw new Error("Open a shift before processing an exchange.");
              if (!(await requirePermission("can_process_exchange"))) return;
              if (state.sales.some(sale => sale.storeId === currentStore.id && sale.exchangeOfReceiptNo === reference))
                throw new Error("This old POS receipt has already been exchanged at this branch.");
              setLines(current => [...credits, ...current.filter(line => !line.credit)]);
              setExchangeRef(reference);
              setExchangeOpen(false);
              toast.success("Old POS credit added. Add replacement items, then charge the difference.");
            }} />
          </details>}
          {billHit && (
            <div className="space-y-3">
              <p className="numeric text-xs text-muted-foreground">
                {billHit.receiptNo} · {posDisplayDateTime(new Date(billHit.createdAt))} ·{" "}
                {money(billHit.total)} · {billHit.cashier}
                {billHit.exchangedToReceiptNo
                  ? ` · already exchanged to ${billHit.exchangedToReceiptNo}`
                  : ""}
              </p>
              {billBlockReason && (
                <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {billBlockReason}
                </p>
              )}
              <Separator />
              <div className="max-h-64 space-y-1 overflow-y-auto">
                {exchangePreviewLines(billHit).map(({ line: l, index: idx, unit }) => {
                  const picked = picks[idx] ?? 0;
                  return (
                    <div
                      key={`${l.productId}-${idx}`}
                      className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
                    >
                      <Checkbox
                        aria-label={`Exchange ${l.name} ${l.variantCode ?? ""}`.trim()}
                        checked={picked > 0}
                        onCheckedChange={(checked) =>
                          setPicks((p) => ({ ...p, [idx]: checked === true ? l.qty : 0 }))
                        }
                        className="size-4"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{l.name}</p>
                        <p className="numeric text-[11px] text-muted-foreground">
                          {l.variantCode && <span className="block break-all">{l.variantLabel} {l.variantCode}</span>}
                          {l.qty} sold · {money(unit)} credit each
                        </p>
                      </div>
                      <Input
                        value={picked || ""}
                        onChange={(e) => {
                          const v = Math.max(0, Math.min(l.qty, Number(e.target.value) || 0));
                          setPicks((p) => ({ ...p, [idx]: v }));
                        }}
                        placeholder="0"
                        className="numeric h-8 w-16 text-right"
                      />
                      <span className="numeric w-20 text-right text-sm font-semibold text-accent">
                        -{money(unit * picked)}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Returned items are credited even when their stock at {currentStore.name} is 0 — the
                stock is added back on completion.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setExchangeOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!billHit || !!billBlockReason} onClick={addExchangeCredits}>
              Add credit to cart
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Book & pay later (goods) / racket stringing booking */}
      <Dialog open={bookingHubOpen} onOpenChange={setBookingHubOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Manage Booking</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Button
              className="h-auto w-full flex-col items-start gap-1 py-3 text-left"
              onClick={() => {
                setBookingHubOpen(false);
                void navigate({ to: "/pos/racket-service" });
              }}
            >
              <span className="font-semibold">🏸 Racket service / stringing</span>
              <span className="text-xs opacity-80">
                Racket + string specs, tension, stencil, job tag
              </span>
            </Button>
            <Button
              variant="outline"
              className="h-auto w-full flex-col items-start gap-1 py-3 text-left"
              onClick={() => {
                setBookingHubOpen(false);
                void navigate({ to: "/pos/general-booking" });
              }}
            >
              <span className="font-semibold">🛒 Standard / general booking</span>
              <span className="text-xs text-muted-foreground">
                Reserve cart items with a deposit and pickup date
              </span>
            </Button>
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => {
                setBookingHubOpen(false);
                void navigate({ to: "/bookings" });
              }}
            >
              Manage bookings ({activeBookingCount} active)
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bookOpen}
        onOpenChange={(o) => {
          setBookOpen(o);
          if (!o && racketMode) resetJobCard();
        }}
      >
        <DialogContent
          className={
            racketMode
              ? "flex h-[92vh] max-h-[92vh] w-[94vw] max-w-[720px] flex-col"
              : "flex max-h-[90dvh] w-[94vw] max-w-[720px] flex-col"
          }
        >
          <DialogHeader>
            <DialogTitle>
              {racketMode ? "Racket / stringing booking" : "Book & pay later"}
            </DialogTitle>
          </DialogHeader>
          <div
            className="-mr-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-2"
          >
            <div className="rounded-md border border-border px-3 py-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Booking total</span>
                <span className="numeric font-semibold">{money(bookingTotal)}</span>
              </div>
              {bookingMinDeposit > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Minimum deposit</span>
                  <span className="numeric font-medium">{money(bookingMinDeposit)}</span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Paying now</span>
                <span className="numeric font-medium">{money(bookingPaidNow)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Balance on collection</span>
                <span className="numeric font-semibold text-primary">{money(bookingBalance)}</span>
              </div>
              {bookingDepositShort && (
                <p className="mt-1 rounded bg-destructive/10 px-2 py-1 text-[11px] font-medium text-destructive">
                  This branch needs at least {money(bookingMinDeposit)} up front —{" "}
                  {money(bookingPaidNow)} entered.
                </p>
              )}
              <p className="mt-1 text-[11px] text-muted-foreground">
                {racketMode
                  ? `Job taken at ${currentStore.name}${lines.length ? " · ticket items are also included below" : ""}.`
                  : `${lines.reduce((a, l) => a + l.qty, 0)} unit(s) are reserved at ${currentStore.name} until the collect-by date.`}
              </p>
            </div>
            {(!racketMode || lines.length > 0) && (
              <BookingCartPanel
                lines={lines}
                money={money}
                onScan={scanCode}
                onSearch={() => setCatalogOpen(true)}
                onQty={(i, d) => void setQty(i, d)}
              />
            )}
            {racketMode && (
              <div className="space-y-2 rounded-md border border-border p-2">
                <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="Racket service type">
                  <Button type="button" size="sm" variant={racketCustomerOwned ? "default" : "outline"} onClick={() => setCustomerRacket(true)}>Restringing only</Button>
                  <Button type="button" size="sm" variant={!racketCustomerOwned ? "default" : "outline"} onClick={() => setCustomerRacket(false)}>New racket + service</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => {
                    if (racketProductId && !lines.some(line => line.productId === racketProductId)) addLine(racketProductId);
                    setBookMode("cart");
                    toast.info("Racket-only purchase uses General booking. Add the racket to the ticket; no stringing labour is charged.");
                  }}>Racket only · book later</Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    {racketCustomerOwned ? <p className="py-2 text-xs text-muted-foreground">Customer’s own racket. Enter its model and tension in the job details; no racket price is added.</p> : <>
                    <Label>New racket</Label>
                    <ScanBar captureGlobal={false} autoFocus={false} onScan={code => scanBookingProduct(code, "racket")} />
                    <ThemedSelect
                      ariaLabel="Racket from catalogue"
                      value={racketProductId}
                      placeholder="Pick a racket"
                      onChange={(v) => pickRacketProduct(v)}
                      options={racketOptions}
                    />
                    </>}
                  </div>
                  <div className="space-y-1">
                    {!stringCustomerOwned && <><Label>String from catalogue</Label>
                    <ScanBar captureGlobal={false} autoFocus={false} onScan={code => scanBookingProduct(code, "string")} />
                    <ThemedSelect
                      ariaLabel="String from catalogue"
                      value={stringProductId}
                      placeholder="Pick a string"
                      onChange={(v) => pickStringProduct(v)}
                      options={stringOptions}
                    />
                    </>}
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={stringCustomerOwned}
                        onCheckedChange={(checked) => setCustomerString(checked === true)}
                      />
                      Customer brings own string (no string charge)
                    </label>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label>Add-ons from stock</Label>
                  <ThemedSelect
                    ariaLabel="Add an add-on from stock"
                    value=""
                    placeholder="Grips, grommets, stencil work…"
                    onChange={(v) => addAddOnProduct(v)}
                    options={addOnOptions}
                  />
                </div>
                <details className="rounded-md border p-2"><summary className="cursor-pointer text-sm font-medium">Charges &amp; price overrides · {money(intake.subtotal)}</summary>
                <div className="flex items-center justify-between">
                  <Label>Job charges</Label>
                  <button
                    type="button"
                    className="text-[11px] text-primary hover:underline"
                    onClick={() =>
                      setIntakeCharges((c) => [...c, { kind: "accessory", name: "", price: 0 }])
                    }
                  >
                    + Add charge
                  </button>
                </div>
                {intakeCharges.map((c, i) => {
                  const lockedLabour = c.kind === "labor" && !labourUnlocked;
                  return (
                    <div
                      key={i}
                      className="grid grid-cols-[minmax(0,1fr)_5rem_1.5rem] items-center gap-1.5 rounded-md border p-2 sm:grid-cols-[7rem_minmax(0,1fr)_6rem_1.5rem]"
                    >
                      <ThemedSelect
                        ariaLabel="Charge type"
                        value={c.kind}
                        onChange={(v) =>
                          setIntakeCharges((rows) =>
                            rows.map((r, j) =>
                              j === i ? { ...r, kind: v as IntakeCharge["kind"] } : r,
                            ),
                          )
                        }
                        options={[
                          { value: "labor", label: "Labour" },
                          { value: "string", label: "String" },
                          { value: "grip", label: "Grip" },
                          { value: "accessory", label: "Add-on" },
                        ]}
                      />
                      <Input
                        placeholder="Description"
                        value={c.name}
                        onChange={(e) =>
                          setIntakeCharges((rows) =>
                            rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)),
                          )
                        }
                      />
                      <Input
                        className="numeric text-right"
                        inputMode="decimal"
                        placeholder="0.00"
                        disabled={lockedLabour || !!c.customerProvided}
                        value={c.price ? String(c.price) : ""}
                        onChange={(e) =>
                          setIntakeCharges((rows) =>
                            rows.map((r, j) =>
                              j === i
                                ? { ...r, price: Math.max(0, Number(e.target.value) || 0) }
                                : r,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        aria-label="Remove charge"
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => setIntakeCharges((rows) => rows.filter((_, j) => j !== i))}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-muted-foreground">
                    Labour is locked to the fee set in Settings → Booking rules.
                  </span>
                  <Button size="sm" variant="outline" onClick={() => void unlockLabour()}>
                    {labourUnlocked ? "Labour unlocked" : "Override / waive charge"}
                  </Button>
                </div>
                {labourUnlocked && (
                  <Input
                    placeholder="Reason for the override (required)"
                    value={labourReason}
                    onChange={(e) => setLabourReason(e.target.value)}
                  />
                )}
                {combo.label && (
                  <p className="text-[11px] font-medium text-primary">{combo.label}</p>
                )}
                <div className="flex items-center justify-between border-t border-border pt-1 text-xs">
                  <span className="text-muted-foreground">Charges total</span>
                  <span className="numeric font-semibold">{money(intake.subtotal)}</span>
                </div>
                </details>
              </div>
            )}
            <div className="space-y-1">
              <Label>When does the customer pay?</Label>
              <div className="flex overflow-hidden rounded-md border border-border">
                {allowedTimings.map((t) => (
                  <button
                    key={t}
                    onClick={() => setPayTiming(t)}
                    className={`flex-1 px-2 py-2 text-xs ${
                      payTiming === t
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {BOOKING_TIMING_LABELS[t]}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>{payTiming === "now" ? "Full payment now" : "Deposit taken now"}</Label>
                <Input
                  value={
                    payTiming === "now"
                      ? bookingTotal.toFixed(2)
                      : payTiming === "collection"
                        ? "0.00"
                        : deposit
                  }
                  disabled={payTiming !== "deposit"}
                  onChange={(e) => setDeposit(e.target.value)}
                  placeholder="0.00"
                  className="numeric"
                />
              </div>
              <div className="space-y-1">
                <Label>Payment method</Label>
                <div className="flex overflow-hidden rounded-md border border-border">
                  {(["cash", "card", "wallet"] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setDepositMethod(m)}
                      className={`flex-1 px-2 py-2 text-xs capitalize ${
                        depositMethod === m
                          ? "bg-primary/15 text-primary"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <details open={!racketMode} className="rounded-md border p-2"><summary className="cursor-pointer text-sm font-medium">Collection / payment deadline</summary>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Collect &amp; settle by</Label>
                <Input
                  type="date"
                  value={dueDate}
                  min={isoDaysFromNow(0)}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="numeric"
                />
              </div>
              <div className="space-y-1">
                <Label>Quick window</Label>
                <div className="flex gap-1">
                  {[7, 14, 30, 60].map((d) => (
                    <button
                      key={d}
                      onClick={() => setDueDate(isoDaysFromNow(d))}
                      className="flex-1 rounded-md border border-border py-2 text-xs text-muted-foreground hover:text-foreground"
                    >
                      {d}d
                    </button>
                  ))}
                </div>
              </div>
            </div>
            </details>
            <div className="space-y-2 rounded-md border border-border p-2">
              <div className="flex items-center justify-between">
                <Label>Customer</Label>
                <button
                  type="button"
                  disabled={!can("can_add_member")}
                  className="text-[11px] text-primary hover:underline"
                  onClick={() => {
                    if (!can("can_add_member")) return;
                    setMemberQuery(bookMemberQuery);
                    setQuickMemberOpen(true);
                  }}
                >
                  + Quick add customer
                </button>
              </div>
              <Input
                value={bookMemberQuery}
                onChange={(e) => setBookMemberQuery(e.target.value)}
                placeholder="Search by name or phone…"
              />
              {bookMemberQuery.trim() && !member ? (
                <div className="space-y-1">
                  {bookMemberMatches.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="flex w-full items-center justify-between rounded-md border border-border px-2 py-1.5 text-left text-xs hover:bg-muted"
                      onClick={() => {
                        attachMember(m);
                        setBookName(m.name);
                        setBookPhone(m.phone);
                        setBookMemberQuery("");
                      }}
                    >
                      <span className="truncate">
                        {m.name} · {m.phone}
                      </span>
                      <Badge variant="outline">
                        {m.code} · {m.tier}
                      </Badge>
                    </button>
                  ))}
                </div>
              ) : null}
              {member ? (
                <p className="text-[11px] text-muted-foreground">
                  Attached: {member.name} · {member.code} · {member.tier}
                </p>
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Customer name</Label>
                  <Input value={bookName} onChange={(e) => setBookName(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>Phone</Label>
                  <Input
                    value={bookPhone}
                    onChange={(e) => setBookPhone(e.target.value)}
                    className="numeric"
                  />
                </div>
              </div>
            </div>
            <details className="rounded-md border p-2"><summary className="cursor-pointer text-sm font-medium">Additional booking note (optional)</summary>
            <div className="space-y-1">
              <Label>Note</Label>
              <Input
                value={bookNote}
                onChange={(e) => setBookNote(e.target.value)}
                placeholder="Colour, size, collection instructions…"
              />
            </div>

            </details>

            {/* Racket stringing job card — racket bookings only */}
            {racketMode && (
              <div className="rounded-md border border-border">
                <div className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium">
                  <span className="flex min-w-0 items-center gap-2">
                    <Wrench className="size-4 shrink-0 text-primary" />
                    <span className="truncate">Racket / stringing job card</span>
                  </span>
                </div>
                <div className="space-y-3 border-t border-border p-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Racket brand / model</Label>
                      {!racketCustomerOwned && racketProductId ? <p className="rounded-md border bg-muted/30 p-2 text-sm">{racketModel}</p> : <Input
                        value={racketModel}
                        readOnly={!racketCustomerOwned && !!racketProductId}
                        list="racket-models"
                        onChange={(e) => setRacketModel(e.target.value)}
                        placeholder="Enter customer racket model"
                      />}
                      <datalist id="racket-models">
                        {racketModelList.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                    <div className="space-y-1">
                      <Label>{stringCustomerOwned ? "Customer string type / brand" : "Selected string"}</Label>
                      {!stringCustomerOwned ? <p className="rounded-md border bg-muted/30 p-2 text-sm">{stringProductId ? stringType : "Choose catalogue string above, or select Customer brings own string."}</p> : <Input
                        value={stringType}
                        readOnly={!stringCustomerOwned && !!stringProductId}
                        list="string-models"
                        onChange={(e) => setStringType(e.target.value)}
                        placeholder="Enter customer-provided string"
                      />}
                      <datalist id="string-models">
                        {stringModelList.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={stencil}
                        onCheckedChange={(checked) => setStencil(checked === true)}
                      />
                      Stencil the string
                    </label>
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={overgrip}
                        onCheckedChange={(checked) => setOvergrip(checked === true)}
                      />
                      Replace overgrip
                    </label>
                    {jobTag && <Badge variant="outline">Job tag {jobTag}</Badge>}
                    {editBookingId && (
                      <Button size="sm" onClick={() => void saveSpecEdits()}>
                        Save spec changes
                      </Button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <Label>Tension main</Label>
                      <Input
                        value={tensionMain}
                        inputMode="decimal"
                        onChange={(e) => setTensionMain(e.target.value)}
                        className="numeric"
                        placeholder="26"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Tension cross</Label>
                      <Input
                        value={tensionCross}
                        inputMode="decimal"
                        onChange={(e) => setTensionCross(e.target.value)}
                        className="numeric"
                        placeholder="28"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Unit</Label>
                      <div className="flex overflow-hidden rounded-md border border-border">
                        {(["lb", "kg"] as const).map((u) => (
                          <button
                            key={u}
                            onClick={() => setTensionUnit(u)}
                            className={`flex-1 px-2 py-2 text-xs uppercase ${
                              tensionUnit === u
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {u}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label>Promised ready date &amp; time</Label>
                    <Input
                      type="datetime-local"
                      value={promisedAt}
                      onChange={(e) => setPromisedAt(e.target.value)}
                      className="numeric"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Racket inspection / pre-existing condition</Label>
                    <Textarea
                      rows={2}
                      value={grommetNotes}
                      onChange={(e) => setGrommetNotes(e.target.value)}
                      placeholder="Two cracked grommets at 12 o'clock, replace grip"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Anything else the stringer needs</Label>
                    <Input
                      value={jobNotes}
                      onChange={(e) => setJobNotes(e.target.value)}
                      placeholder="Knot preference, stencil, urgent…"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Checkbox
                      checked={notifyWhatsApp}
                      onCheckedChange={(checked) => setNotifyWhatsApp(checked === true)}
                    />
                    Notify the customer on WhatsApp when the racket is ready
                  </label>
                  {bookingRules.serviceTerms.trim() ? (
                    <div
                      className={`space-y-2 rounded-md border p-3 ${
                        highTension
                          ? "border-warning/60 bg-warning/10"
                          : "border-border bg-muted/30"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-medium">
                          Service &amp; high-tension liability terms
                        </p>
                        {highTension ? (
                          <span className="rounded border border-warning/60 px-2 py-0.5 text-[10px] uppercase tracking-wide text-warning">
                            High tension
                          </span>
                        ) : null}
                      </div>
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        {bookingRules.serviceTerms}
                      </p>
                      <label className="flex items-start gap-2 text-xs">
                        <Checkbox
                          checked={liabilityOk}
                          onCheckedChange={(checked) => setLiabilityOk(checked === true)}
                        />
                        Customer has read, acknowledged, and accepted the Service &amp; High-Tension
                        Liability Terms.
                      </label>
                    </div>
                  ) : null}
                  <label className="flex items-center gap-2 text-sm"><Checkbox checked={printRacketTag} onCheckedChange={value => setPrintRacketTag(value === true)} />Print separate racket tag as well as customer slip</label>
                  <p className="text-xs text-muted-foreground">The customer slip always prints. Select this only when you need a second document to attach to the racket.</p>
                </div>
              </div>
            )}
            {!racketMode && bookingRules.serviceTerms.trim() ? (
              <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                <p className="text-xs font-medium">Booking terms &amp; conditions</p>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {bookingRules.serviceTerms}
                </p>
                <label className="flex items-start gap-2 text-xs">
                  <Checkbox
                    checked={liabilityOk}
                    onCheckedChange={(checked) => setLiabilityOk(checked === true)}
                  />
                  Customer has read and accepted the booking terms &amp; conditions.
                </label>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBookOpen(false)}>
              Cancel
            </Button>
            {allowedTimings.includes("now") && (
              <Button
                variant="secondary"
                disabled={saving}
                onClick={() => {
                  setPayTiming("now");
                  void bookAndPayLater("now");
                }}
              >
                Pay now
              </Button>
            )}
            <Button
              onClick={() => void bookAndPayLater()}
              disabled={
                saving ||
                (!racketMode && !lines.length) ||
                bookingDepositShort ||
                (!racketMode && !!bookingRules.serviceTerms.trim() && !liabilityOk)
              }
            >
              {saving
                ? "Saving…"
                : racketMode
                  ? "Save job & print ticket"
                  : "Save pay-later booking"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Open shift */}
      <Dialog open={openShiftOpen && !shiftClosing} onOpenChange={setOpenShiftOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Open shift</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>
                Cashier <span className="text-destructive">*</span>
              </Label>
              {/* Locked to the signed-in user: a shift is always attributed to
                  whoever is at the terminal, so it cannot be typed over. */}
              <Input value={user?.name ?? cashier} readOnly disabled />
            </div>
            <div className="space-y-1">
              <Label>
                Opening float{" "}
                {rules.require_opening_float_count && <span className="text-destructive">*</span>}
              </Label>
              <Input
                value={float}
                inputMode="decimal"
                placeholder="0.00"
                onChange={(e) => setFloat(e.target.value)}
                className="numeric"
              />
              {rules.require_opening_float_count && parsePositiveAmount(float) === null && (
                <p className="text-[11px] text-destructive">
                  Count the drawer and enter the opening float.
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button
              disabled={
                !cashier.trim() ||
                (rules.require_opening_float_count && parsePositiveAmount(float) === null)
              }
              onClick={async () => {
                if (shiftClosing) return;
                if (!can("can_open_shift")) {
                  toast.error("You are not allowed to open a shift");
                  return;
                }
                try {
                  // Nothing is announced or unlocked until the shift is stored.
                  const target = await openShift(
                    (user?.name ?? cashier).trim() || "Cashier",
                    parsePositiveAmount(float) ?? 0,
                  );
                  if (canOpenDrawer()) openCashDrawer();
                  setFloat("");
                  setOpenShiftOpen(false);
                  toast.success(`Shift opened — ${commitLabel(target).toLowerCase()}`);
                } catch (e) {
                  notifyError(e, "Opening the shift");
                }
              }}
            >
              Open shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MemberHistoryDialog
        member={state.members.find((m) => m.id === historyMemberId) ?? null}
        onOpenChange={(o) => !o && setHistoryMemberId(null)}
      />

      <QuickMemberDialog
        open={quickMemberOpen}
        onOpenChange={setQuickMemberOpen}
        prefill={memberQuery}
        onCreated={(m) => attachMember(m)}
      />

      {/* Pick which of the member's vouchers goes on this bill */}
      <Dialog open={voucherPickerOpen} onOpenChange={setVoucherPickerOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Member vouchers</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {[...memberVouchers]
              .map((v) => ({ v, preview: voucherPreview(v.campaign) }))
              .sort((a, b) => b.preview.value - a.preview.value)
              .map(({ v, preview }) => {
                const active = voucherToken === v.voucher.tokenSlug;
                const usable = preview.value > 0;
                return (
                  <button
                    key={v.voucher.id}
                    type="button"
                    disabled={!usable}
                    onClick={() => {
                      void applyVoucher(v.voucher.tokenSlug);
                      setVoucherPickerOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left ${
                      active ? "border-accent bg-accent/10" : "border-border"
                    } ${usable ? "hover:bg-muted" : "opacity-50"}`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{v.campaign.name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {discountLabel(v.campaign)} · {scopeLabel(v.campaign)}
                        {v.voucher.expiresAt || v.campaign.expiresAt
                          ? ` · until ${posDisplayDate(new Date(v.voucher.expiresAt ?? v.campaign.expiresAt!))}`
                          : ""}
                      </p>
                      {usable ? null : (
                        <p className="text-[11px] text-destructive">{preview.reason}</p>
                      )}
                    </div>
                    <span className="numeric shrink-0 text-sm font-semibold">
                      −{money(preview.value)}
                    </span>
                  </button>
                );
              })}
            {!memberVouchers.length ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                This member has no live vouchers.
              </p>
            ) : null}
          </div>
          <DialogFooter>
            {voucherToken ? (
              <Button
                variant="outline"
                onClick={() => {
                  removeCoupon();
                  setVoucherPickerOpen(false);
                }}
              >
                Remove applied voucher
              </Button>
            ) : null}
            <Button onClick={() => setVoucherPickerOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Close shift — the one server-driven closing workflow */}
      <ShiftCloseDialog
        open={Boolean(activeShift && !shiftClosing && closeShiftDialogId === activeShift.id)}
        onOpenChange={open => setCloseShiftDialogId(open ? activeShift?.id ?? null : null)}
      />
      <Dialog open={priceTarget !== null} onOpenChange={(open) => !open && setPriceTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Price override</DialogTitle>
            {priceTarget !== null && lines[priceTarget] && (
              <p className="break-words text-sm text-muted-foreground">
                {priceTarget + 1}. {lines[priceTarget].name} · {money(lines[priceTarget].price)} per unit
              </p>
            )}
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>New unit price</Label>
              <Input
                className="numeric"
                inputMode="decimal"
                value={priceDraft}
                onChange={(event) => setPriceDraft(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>
                Reason {rules.require_reason_for_price_override ? "(required)" : "(optional)"}
              </Label>
              <Textarea
                value={priceReason}
                onChange={(event) => setPriceReason(event.target.value.slice(0, 400))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPriceTarget(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const target = priceTarget;
                const line = target === null ? undefined : lines[target];
                const next = Number(priceDraft);
                void (async () => {
                  if (!line || !Number.isFinite(next) || next < 0) {
                    toast.error("Enter a valid unit price");
                    return;
                  }
                  if (rules.require_reason_for_price_override && priceReason.trim().length < 3) {
                    toast.error("Enter why the price is being changed");
                    return;
                  }
                  const offer = itemOffers.get(recordId(line.productId));
                  if (offer?.saleCampaign && !upToOffer(offer) && next > line.price && line.itemSaleBasePrice !== undefined &&
                      next > itemSalePrice(line.itemSaleBasePrice, offer.value!)) {
                    toast.error("The price cannot exceed the fixed clearance price.");
                    return;
                  }
                  const granted = await askManager({
                    action: "price_override",
                    title: "Authorise price override",
                    reason: `${line.name}: ${money(line.price)} → ${money(next)}`,
                    storeId: currentStore.id,
                    requestedBy: activeCashier,
                    requestedAmount: next,
                    valueUnit: "currency",
                    payload: {
                      product_id: line.productId,
                      product_name: line.name,
                      original_price: line.price,
                      requested_price: next,
                      transaction: billNo ?? `draft-${currentStore.id}`,
                    },
                    detail: priceReason.trim(),
                  });
                  if (granted === null) return;
                  patchLine(target!, {
                    price: r2(next),
                    originalPrice: line.originalPrice ?? line.itemSaleBasePrice ?? line.price,
                    clearanceChoice: undefined,
                    priceOverridden: true,
                    priceOverrideReason: priceReason.trim(),
                  });
                  logger.log("discount", "Price overridden", "register", {
                    productId: line.productId,
                    product: line.name,
                    from: line.price,
                    to: r2(next),
                    reason: priceReason.trim(),
                    storeId: currentStore.id,
                  });
                  setPriceTarget(null);
                })();
              }}
            >
              Apply override
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DiscountPad
        open={padTarget !== null}
        onOpenChange={(o) => !o && setPadTarget(null)}
        title={padTarget === "bill" ? "Bill discount" : "Discount"}
        itemName={typeof padTarget === "number" ? lines[padTarget]?.name : undefined}
        value={
          padTarget === "bill"
            ? cartDiscount
            : typeof padTarget === "number"
              ? (lines[padTarget]?.discount ?? 0)
              : 0
        }
        type={
          padTarget === "bill"
            ? cartDiscountType
            : typeof padTarget === "number"
              ? (lines[padTarget]?.discountType ?? "percent")
              : "percent"
        }
        /** What the discount can be taken off — nothing may go below zero.
         *  A line amount is per unit, matching how it is entered. */
        max={
          padTarget === "bill"
            ? Math.max(0, r2(totals.subtotal - totals.lineDiscount))
            : typeof padTarget === "number" && lines[padTarget]
              ? Math.max(
                  0,
                  r2(
                    Math.abs(lines[padTarget]!.price) -
                      Math.min(
                        Math.abs(lines[padTarget]!.price),
                        Math.abs(lines[padTarget]!.couponDiscount || 0) /
                          Math.max(1, Math.abs(lines[padTarget]!.qty)),
                      ),
                  ),
                )
              : 0
        }
        onApply={(v, t) => {
          const target = padTarget;
          void (async () => {
            // Limits come from the database rule set; anything beyond them
            // needs a manager PIN verified on the server.
            const stacking =
              !rules.allow_discount_stacking &&
              !!coupon &&
              v > 0 &&
              (target === "bill" || typeof target === "number");

            if (stacking) {
              toast.error(
                `Discount stacking is switched off for this branch, so coupon “${coupon?.code}” and a manual discount cannot both apply. Remove the coupon first, then enter the discount.`,
              );
              return;
            }
            // Keep discounts editable; Charge reviews the complete ticket once.
            if (target === "bill") {
              setCartDiscount(v);
              setCartDiscountType(t);
            } else if (typeof target === "number") {
              patchLine(target, { discount: v, discountType: t });
            }
          })();
        }}
      />
    </AppShell>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="min-w-0 break-words text-muted-foreground">{label}</span>
      <span className="numeric ml-auto min-w-0 text-right">{value}</span>
    </div>
  );
}
