import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/pos-auth";
import { money, usePos } from "@/lib/pos-store";
import { formatDateTime } from "@/lib/time-zone";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { draftUnits } from "@/lib/wholesale-documents";
import type {
  CardMachine,
  InvoiceDraft,
  QuotedProduct,
  WholesaleDocument,
  WholesaleSource,
  WholesaleWorkspaceData,
} from "@/lib/wholesale-documents";
import { InventoryHeader, InventorySearch } from "./InventoryWorkspace";
import { WholesaleEditor } from "./WholesaleEditor";
import { DocumentView } from "./WholesaleWorkspace";

type Grant = {
  id: string;
  origin: WholesaleSource;
  numbers: number;
  machines: CardMachine[];
  products: (QuotedProduct & { available: number })[];
};
type Plan = {
  id: string;
  phase: "intent" | "protected" | "granted" | "returning";
  items: { productId: string; quantity: number }[];
};
type Register = {
  needsDownload:boolean;
  plans: Plan[];
  grants: Grant[];
  documents: { paper: WholesaleDocument; pending: boolean }[];
};
type Bridge = {
  (request: { action: "read" }): Promise<Register>;
  (request: {
    action: "reserve";
    id: string;
    items: { productId: string; quantity: number }[];
    count: number;
  }): Promise<{ id: string }>;
  (request: { action: "check" | "release"; id?: string }): Promise<{ ok?: boolean; id?: string }>;
  (request: { action: "issue"; grantId: string; command: unknown }): Promise<WholesaleDocument>;
};
export default function WholesaleTill() {
  const { user, terminalStoreId, isAdmin } = useAuth();
  const { currentStore } = usePos();
  const bridge = (window as unknown as { pos?: { wholesale?: Bridge } }).pos?.wholesale;
  if (!user || !bridge || !isAdmin || !terminalStoreId || terminalStoreId !== currentStore.id)
    return <p role="alert">Choose the registered location and sign in as an administrator.</p>;
  return (
    <Till key={JSON.stringify([user.staffId, terminalStoreId])} source={terminalStoreId} bridge={bridge} />
  );
}

function Till({ source, bridge }: { source: string; bridge: Bridge }) {
  const { state, currentStore } = usePos();
  const [register, setRegister] = useState<Register>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [draft, setDraft] = useState<{ grant: Grant; initial: InvoiceDraft }>();
  const [paper, setPaper] = useState<{ doc: WholesaleDocument; delivery: boolean }>();
  const [query, setQuery] = useState("");
  const [units, setUnits] = useState<Record<string, number>>({});
  const [attempt, setAttempt] = useState<string>();
  useEffect(() => {
    let active = true;
    bridge({ action: "read" })
      .then((value) => {
        if (!active) return;
        if (
          !Array.isArray(value.plans) ||
          !Array.isArray(value.grants) ||
          !Array.isArray(value.documents) ||
          value.grants.some((g) => g.origin.id !== source) ||
          value.documents.some((r) => r.paper.origin.id !== source)
        )
          throw new Error("Check the registered location.");
        if (attempt && value.plans.some((p) => p.id === attempt)) {
          setAttempt(undefined);
          setUnits({});
          setQuery("");
        }
        setRegister(value);
      })
      .catch(() => {
        if (active) {
          setRegister(undefined);
          setError("Verify the till enrollment and local wholesale database.");
        }
      });
    return () => {
      active = false;
    };
  }, [bridge, revision, source, attempt]);
  const items = Object.entries(units).map(([productId, quantity]) => ({ productId, quantity }));
  const total = items.reduce((n, row) => n + row.quantity, 0);
  async function reserve() {
    if (busy || !items.length || total > 100 || items.some((i) => !i.quantity)) return;
    const id = attempt ?? crypto.randomUUID();
    setAttempt(id);
    setError("");
    setBusy(true);
    try {
      const reply = await bridge({ action: "reserve", id, items, count: Math.min(total, 100) });
      if (reply.id !== id) throw new Error("Unverified reservation.");
      setAttempt(undefined);
      setUnits({});
      setQuery("");
      refresh((n) => n + 1);
    } catch {
      setError("Reservation unconfirmed. Reconnect and retry this same reservation.");
      refresh((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }
  async function updateReservations(id?: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const result = await bridge(id ? { action: "release", id } : { action: "check" });
      if (id ? result.id !== id : !result.ok) throw new Error();
      refresh((n) => n + 1);
    } catch {
      setError("Complete pending uploads and reconnect each registered till before retrying.");
    } finally {
      setBusy(false);
    }
  }
  const grant = draft?.grant;
  const data: WholesaleWorkspaceData = {
    sources: grant ? [grant.origin] : [],
    machines: grant?.machines,
    products: () => grant?.products ?? [],
    rules: [],
    clusters: [],
    documents: [],
    shipments: [],
    mayEditRules: false,
    saveRule: async () => {
      throw new Error("Manage cluster rules online.");
    },
    issue: async (invoice) => {
      if (!grant || invoice.originId !== source) throw new Error("Check the reserved location.");
      const reply = await bridge({
        action: "issue",
        grantId: grant.id,
        command: {
          operationId: invoice.operationId,
          action: "issue",
          source,
          mode: "wholesale",
          entries: invoice.entries,
          customer: invoice.customer.trim(),
          address: invoice.address.trim(),
          description: invoice.description?.trim() ?? "",
          ...(invoice.payment ? { payment: invoice.payment } : {}),
        },
      });
      if (reply.id !== invoice.operationId || reply.origin.id !== source)
        throw new Error("Verify this invoice in the register.");
      return reply;
    },
  };
  const choices = query.trim()
    ? state.products
        .filter(
          (product) =>
            !product.archived &&
            product.stockByStore[source] > 0 &&
            matchesInventorySearch(query, product.name, product.sku, product.barcode),
        )
        .slice(0, 6)
    : [];
  return (
    <div className="pos-page-container stock-workspace wholesale">
      {paper ? (
        <DocumentView
          data={data}
          paper={paper}
          onBack={() => {
            setPaper(undefined);
            refresh((n) => n + 1);
          }}
          onPaid={() => {}}
          onToggle={() => setPaper({ ...paper, delivery: !paper.delivery })}
        />
      ) : draft ? (
        <WholesaleEditor
          data={data}
          initial={draft.initial}
          onCancel={() => setDraft(undefined)}
          onIssued={(doc) => {
            setDraft(undefined);
            setPaper({ doc, delivery: false });
          }}
        />
      ) : (
        <>
          <InventoryHeader
            path="/inventory-hub"
            title="Wholesale"
            description={currentStore.name + " · Registered till"}
          />
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {!register ? (
            <Button
              variant="outline"
              onClick={() => {
                setError("");
                refresh((n) => n + 1);
              }}
            >
              Check local register
            </Button>
          ) : (
            <>
              <section className="stock-panel space-y-3 p-4">
                <div className="stock-toolbar">
                  <h2 className="font-semibold">Reserved for this till</h2>
                  <Button variant="outline" disabled={busy} onClick={() => updateReservations()}>
                    Check branch reservations
                  </Button>
                </div>
                <p className="text-muted-foreground">
                  Check online on each branch PC before the first invoice. Other tills must confirm stock
                  protection.
                </p>
                {register.needsDownload && <p role="status">Another till has closed a reservation. Sync stock and check again before using those items.</p>}
                {register.plans.map((p) => (
                  <div key={p.id} className="stock-toolbar">
                    <span>
                      {p.items
                        .map(
                          (row) =>
                            (state.products.find((product) => product.id === row.productId)?.name ??
                              row.productId) +
                            " × " +
                            row.quantity,
                        )
                        .join(", ")}
                      {" · "}
                      {p.phase === "granted"
                        ? "Allocated"
                        : p.phase === "returning"
                          ? "Return pending"
                          : p.phase === "intent"
                            ? "Request pending"
                            : "Waiting for branch confirmation"}
                    </span>
                    {
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          if (
                            p.phase === "returning" ||
                            window.confirm(
                              "Close this reservation and release all unused units? Issued invoices will be kept.",
                            )
                          )
                            void updateReservations(p.id);
                        }}
                      >
                        {p.phase === "returning"
                          ? "Retry return"
                          : p.phase === "intent"
                            ? "Cancel request"
                            : "Release unused stock"}
                      </Button>
                    }
                  </div>
                ))}
                {register.grants
                  .filter((g) => register.plans.some((p) => p.id === g.id && p.phase === "granted"))
                  .map((g) => (
                    <div key={g.id} className="stock-toolbar">
                      <div>
                        <strong>{g.products.map((p) => p.name + " × " + p.available).join(", ")}</strong>
                        <p className="text-muted-foreground">{g.numbers} invoice numbers left</p>
                      </div>
                      <Button
                        disabled={!g.numbers || !!attempt || busy}
                        onClick={() =>
                          setDraft({
                            grant: g,
                            initial: {
                              operationId: crypto.randomUUID(),
                              originId: source,
                              mode: "wholesale",
                              customer: "",
                              address: "",
                              entries: [],
                            },
                          })
                        }
                      >
                        New invoice
                      </Button>
                    </div>
                  ))}
                {!register.grants.length && !register.plans.length && (
                  <p>Reserve units online before issuing an offline invoice.</p>
                )}
              </section>
              <section className="stock-panel space-y-3 p-4">
                <h2 className="font-semibold">Reserve stock online</h2>
                <p>Reserved units are held for this till. On-hand stock changes when an invoice is issued.</p>
                <fieldset disabled={!!attempt} className="space-y-2">
                  <InventorySearch label="Search product, SKU or barcode" value={query} onChange={setQuery} />
                  {choices.map((p) => (
                    <div className="stock-toolbar" key={p.id}>
                      <span>
                        {p.name} · {p.sku}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={Object.hasOwn(units, p.id)}
                        onClick={() => {
                          setUnits({ ...units, [p.id]: 1 });
                          setQuery("");
                        }}
                      >
                        Add
                      </Button>
                    </div>
                  ))}
                  {items.map((row) => (
                    <div key={row.productId} className="stock-toolbar">
                      <span>{state.products.find((p) => p.id === row.productId)?.name}</span>
                      <div className="stock-actions">
                        <Input
                          aria-label="Reserve units"
                          inputMode="numeric"
                          value={row.quantity || ""}
                          onChange={(e) => {
                            const quantity = draftUnits(e.target.value, 6);
                            if (quantity !== null) setUnits({ ...units, [row.productId]: quantity });
                          }}
                        />
                        <Button
                          variant="outline"
                          onClick={() => {
                            const rest = { ...units };
                            delete rest[row.productId];
                            setUnits(rest);
                          }}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                  ))}
                </fieldset>
                <Button
                  disabled={
                    !total ||
                    busy ||
                    register.plans.some((p) => p.phase === "intent") ||
                    total > 100 ||
                    items.some((i) => !i.quantity)
                  }
                  onClick={reserve}
                >
                  {attempt ? "Retry reservation" : "Reserve " + total + " units"}
                </Button>
                {total > 100 && <p>Reserve up to 100 units per batch for offline numbering.</p>}
              </section>
              <section className="stock-panel space-y-3 p-4">
                <h2 className="font-semibold">Recent invoices on this till</h2>
                {register.documents.map(({ paper: doc, pending }) => (
                  <div className="stock-toolbar" key={doc.id}>
                    <div>
                      <strong>
                        {doc.reference} · {doc.customer}
                      </strong>
                      <p>{formatDateTime(doc.issuedAt)}</p>
                    </div>
                    <span>
                      {money(doc.total / 100)} · {pending ? "Pending upload" : "Accepted"}
                    </span>
                    <Button variant="outline" onClick={() => setPaper({ doc, delivery: false })}>
                      View
                    </Button>
                  </div>
                ))}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
