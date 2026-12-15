import { useQuery } from "@tanstack/react-query";
import type { Sale } from "@/core/types/pos-types";
import { useAuth } from "@/lib/pos-auth";
import { pageDataScope } from "@/lib/page-data-cache";
import { readMissedBillAudit } from "@/lib/missed-bill-client";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import { withReadDeadline } from "@/lib/read-retry";
import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { Button } from "@/components/ui/button";

export function MissedBillAudit({ sale }: { sale: Sale }) {
  const { isAdmin, user } = useAuth();
  const audit = useQuery({
    queryKey: ["missed-bill-audit", ...pageDataScope(user), sale.storeId, sale.id],
    enabled: isAdmin,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60000,
    queryFn: ({ signal }) =>
      withReadDeadline(async () => {
        const result = await readMissedBillAudit({
          signal,
          data: { ...(await getPosCallerAuth()), storeId: sale.storeId, saleId: sale.id },
        });
        if (!result.ok) throw new Error(result.error);
        return result;
      }, 15000),
  });
  if (!isAdmin) return null;
  return (
    <div className="space-y-1 break-words text-sm">
      {audit.data ? (
        <>
          <p>Original sale · {posDisplayDateTime(new Date(sale.createdAt))}</p>
          <p>
            Original cashier · {sale.cashier} ({audit.data.cashier})
          </p>
          <p>
            Late entry by <strong>{audit.data.actor}</strong> ·{" "}
            {posDisplayDateTime(new Date(audit.data.enteredAt))}
          </p>
        </>
      ) : audit.isError || audit.fetchStatus === "paused" ? (
        <p role="status">
          Connect online to verify who entered this bill.{" "}
          <Button size="sm" variant="ghost" onClick={() => void audit.refetch()}>
            Retry
          </Button>
        </p>
      ) : (
        <p role="status">Checking original entry…</p>
      )}
      {sale.payments?.map((p, i) =>
        p.method === "card" && p.bankName ? (
          <p key={i}>Card machine · {[p.bankName, p.referenceNote].filter(Boolean).join(" · ")}</p>
        ) : null,
      )}
    </div>
  );
}
