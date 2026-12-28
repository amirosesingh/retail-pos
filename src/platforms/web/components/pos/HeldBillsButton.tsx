import { useRef, useState } from "react";
import { LoaderCircle, PauseCircle, PlayCircle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import type { HeldOrder } from "@/lib/held-orders";
import { useCancelHeldBill } from "@/lib/register/use-cancel-held-bill";
import { money } from "@/lib/pos-store";
import { formatDateTime } from "@/lib/time-zone";

type Props = {
  held: HeldOrder[];
  storeId: string;
  currentDraftId: string | null;
  currentBillNo: string | null;
  hasCart: boolean;
  canHold: boolean;
  canView: boolean;
  canReopen: boolean;
  lockedReason?: string;
  onHold: () => Promise<HeldOrder | null>;
  onReopen: (id: string) => Promise<boolean | undefined>;
};

export function HeldBillsButton({
  held, storeId, currentDraftId, currentBillNo, hasCart, canHold, canView, canReopen, lockedReason, onHold, onReopen,
}: Props) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<HeldOrder | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  // The branch list also contains the register's autosaved open cart.
  const saved = canView ? held.filter(order => !hasCart ||
    (order.id !== currentDraftId && (!currentBillNo || order.billNo !== currentBillNo))) : [];
  const { canCancel, cancel } = useCancelHeldBill(storeId, order =>
    open && !lockedReason && saved.some(ticket => ticket.id === order.id));
  const label = canView ? (canHold && canReopen ? "Hold / reopen" : "Held bills") : "Hold order";
  const canSwitch = canReopen && (!hasCart || canHold);
  const disabled = !!lockedReason || pending !== null;

  async function select(order?: HeldOrder) {
    if (busy.current || selected || lockedReason) return;
    if (order ? !canView || !canSwitch || !saved.includes(order) : !hasCart || !canHold) return;
    busy.current = true;
    setPending(order?.id ?? "hold");
    try {
      const done = order ? await onReopen(order.id) : await onHold();
      if (done) setOpen(false);
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  async function confirmCancellation() {
    if (!selected || busy.current || disabled || !canCancel) return;
    busy.current = true;
    setPending("cancel");
    try {
      await cancel(selected);
    } finally {
      busy.current = false;
      setPending(null);
      setSelected(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => {
      if (busy.current) return;
      setSelected(null);
      setOpen(next);
    }}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="selling-park relative"
          title={label} aria-label={saved.length ? `${label} (${saved.length})` : label}>
          <PauseCircle aria-hidden />
          <span className="selling-park-label">{label}</span>
          {saved.length > 0 && (
            <Badge className="absolute -right-1 -top-1 h-5 min-w-5 justify-center px-1 text-[10px]">
              {saved.length}
            </Badge>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl gap-3 p-4 sm:p-5" showCloseButton={!pending}
        onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1} className="outline-none">
            {canView ? "Held bills" : "Hold order"}
          </DialogTitle>
          <DialogDescription>
            {lockedReason ?? (hasCart && canView && canReopen && !canHold
              ? "Finish the current bill before reopening another."
              : hasCart && canSwitch && saved.length
                ? "Reopening a bill will put your current bill on hold."
                : hasCart && canHold
                  ? "Save the current bill to finish it later."
                  : canReopen ? "Reopen a saved bill here in the register." : "Saved bills for this branch.")}
          </DialogDescription>
        </DialogHeader>
        {hasCart && canHold && (
          <Button type="button" className="min-h-11 w-full" disabled={disabled} onClick={() => void select()}>
            {pending === "hold" ? <LoaderCircle className="animate-spin" /> : <PauseCircle />}
            {pending === "hold" ? "Holding…" : "Hold current bill"}
          </Button>
        )}
        {canView && (saved.length ? (
          <ul aria-label="Saved bills" className="max-h-[50dvh] divide-y overflow-y-auto overscroll-contain">
            {saved.map(order => (
              <li key={order.id} className="flex flex-wrap items-center gap-2 py-3">
                <div className="min-w-0 flex-[1_1_11rem] space-y-1 [overflow-wrap:anywhere]">
                  <p className="font-semibold">{order.billNo ? `#${order.billNo}` : order.label}</p>
                  <p className="text-sm text-muted-foreground">
                    {[formatDateTime(order.heldAt), order.heldBy, order.memberName].filter(Boolean).join(" · ")}
                  </p>
                  <p className="text-sm">{order.lines[0]?.name}{order.lines.length > 1 && ` +${order.lines.length - 1} more`}</p>
                  {order.pendingRequestId && (
                    <Badge variant="outline">{order.status === "ready" ? "Decision ready" : "Approval requested"}</Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 max-sm:w-full">
                  <div className="min-w-0 sm:text-right">
                    <p className="text-xs text-muted-foreground">Before rounding</p>
                    <p className="numeric font-semibold">{money(order.total)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {canReopen && (
                      <Button type="button" variant="outline" className="min-h-11 px-3" disabled={disabled || !canSwitch}
                        onClick={() => void select(order)}>
                        {pending === order.id ? <LoaderCircle className="animate-spin" /> : <PlayCircle />}
                        {pending === order.id ? "Opening…" : "Reopen"}
                      </Button>
                    )}
                    {canCancel && (
                      <Button type="button" variant="ghost" className="min-h-11 px-2 text-destructive hover:text-destructive"
                        disabled={disabled} onClick={() => setSelected(order)}>
                        <Trash2 aria-hidden /> Cancel bill
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-4 text-center text-sm text-muted-foreground">No other saved bills in this branch.</p>
        ))}
        <AlertDialog open={!!selected && canView && canCancel}
          onOpenChange={next => { if (!next && !busy.current) setSelected(null); }}>
          <AlertDialogContent className="max-w-sm">
            <AlertDialogHeader>
              <AlertDialogTitle className="[overflow-wrap:anywhere]">
                Cancel {selected?.billNo ? `#${selected.billNo}` : selected?.label}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                This removes the unpaid bill ({money(selected?.total ?? 0)} before rounding) from Held bills.
                {selected?.pendingRequestId && " Its linked approval will also be cancelled."}
                {" "}You cannot reopen it afterwards.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="min-h-11" disabled={!!pending}>Keep bill</AlertDialogCancel>
              <Button type="button" variant="destructive" className="min-h-11" disabled={disabled}
                onClick={() => void confirmCancellation()}>
                {pending === "cancel" ? "Cancelling…" : "Confirm cancellation"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
