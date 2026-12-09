import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { runCatalogueAssignment, type CatalogueAssignmentReview } from "@/lib/catalogue-assignment.functions";
import { requestBackgroundRefresh } from "@/lib/background-refresh";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import { sessionEpoch } from "@/lib/session-epoch";

export function CatalogueAssignmentDialog({ branchId, branchName, onClose }: {
  branchId: string;
  branchName: string;
  onClose: () => void;
}) {
  const [review, setReview] = useState<CatalogueAssignmentReview | null>(null);
  const [operationId, setOperationId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function read(after: string | null) {
    setBusy(true);
    setError("");
    setMessage("");
    setReview(null);
    setOperationId(null);
    const epoch = sessionEpoch();
    try {
      const proof = await getPosCallerAuth();
      if (epoch !== sessionEpoch()) return;
      const result = await runCatalogueAssignment({ data: { ...proof, action: "review", branchId, after } });
      if (epoch !== sessionEpoch() || result.action !== "review") return;
      setReview(result.review);
    } catch (failure) {
      if (epoch === sessionEpoch()) setError(failure instanceof Error ? failure.message : "The review could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  async function assign() {
    if (!review?.candidates.length || busy) return;
    const id = operationId ?? crypto.randomUUID();
    setOperationId(id);
    setBusy(true);
    setError("");
    const epoch = sessionEpoch();
    try {
      const proof = await getPosCallerAuth();
      if (epoch !== sessionEpoch()) return;
      const result = await runCatalogueAssignment({ data: {
        ...proof, action: "assign", branchId, operationId: id,
        plan: review.candidates.map(({ product_id, evidence }) => ({ product_id, evidence })),
      } });
      if (epoch !== sessionEpoch() || result.action !== "assign") return;
      requestBackgroundRefresh();
      setMessage(String(result.receipt.assigned) + " products assigned to " + branchName + ".");
      setReview(null);
      setOperationId(null);
    } catch (failure) {
      if (epoch === sessionEpoch()) setError(failure instanceof Error ? failure.message : "The assignment could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Review catalogue assignments</DialogTitle>
        <DialogDescription>
          Assign archived, zero-stock products whose posted purchases and sales identify {branchName}.
        </DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
      {review?.candidates.length ? <ul className="divide-y rounded-md border">
        {review.candidates.map(product => <li key={product.product_id} className="px-3 py-2">
          <div className="font-medium">{product.name} {product.sku && <span className="text-muted-foreground">· {product.sku}</span>}</div>
          <div className="text-sm text-muted-foreground">Posted purchases {product.purchases} · Sales {product.sales}</div>
        </li>)}
      </ul> : review && <p role="status" className="text-sm">No unassigned products with enough evidence at this location.</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void read(null)}>Load review</Button>
        {review?.next && <Button variant="outline" disabled={busy} onClick={() => void read(review.next)}>Next products</Button>}
        {!!review?.candidates.length && <Button disabled={busy} onClick={() => void assign()}>Assign reviewed products</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
