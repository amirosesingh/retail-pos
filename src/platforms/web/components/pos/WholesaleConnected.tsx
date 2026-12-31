import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { runWholesale, WholesaleError } from "@/lib/wholesale-client";
import { webCommand, type WholesaleCommand } from "@/lib/wholesale-input";
import type { WholesaleCustomer, WholesaleDocument, WholesaleSource, WholesaleWorkspaceData as Data } from "@/lib/wholesale-documents";
import WholesaleWorkspace from "./WholesaleWorkspace";

type Register = Pick<Data, "rules" | "shipments" | "clusters" | "documents" | "report" | "mayEditRules" | "machines"> & {
  source: WholesaleSource; more: boolean;
};
type Write = Exclude<Extract<WholesaleCommand, { operationId: string }>, { action: "customer" }>;
const firstPage = { index: 0, search: "" };

export default function WholesaleConnected() {
  const { currentStore, stores } = usePos();
  const { user, isAdmin, terminalStoreId, can } = useAuth();
  const bound = terminalStoreId || user?.storeId;
  const choices = stores.filter(s => !bound || s.id === bound);
  const [selected, select] = useState("");
  const source = choices.find(s => s.id === selected)?.id ?? bound ?? currentStore?.id;
  if (!user || !isAdmin || !can("can_view_inventory") || !choices.some(s => s.id === source))
    return <p role="alert">Choose an authorized location.</p>;
  return <RegisterView key={JSON.stringify([user.staffId, bound, currentStore?.id, source])}
    source={source} choices={choices} select={select} />;
}

function RegisterView({ source, choices, select }: {
  source: string; choices: { id: string; name: string }[]; select: (id: string) => void;
}) {
  const [page, setPage] = useState(firstPage);
  const [record, setRecord] = useState<Register>();
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [pending, setPending] = useState<Write>();
  const [revision, reload] = useState(0);
  const active = useRef(false);
  const writing = useRef(false);
  const refresh = () => reload(n => n + 1);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    let stale = false;
    runWholesale({ action: "load", source, offset: page.index * 25, query: page.search })
      .then(value => {
        if (stale) return;
        const result = value as Register;
        if (result?.source?.id !== source || !Array.isArray(result.documents) ||
            !Array.isArray(result.shipments) || !result.report) throw new Error("Invalid wholesale data.");
        setRecord(result);
        setError("");
      }).catch(e => {
        if (stale) return;
        setRecord(undefined);
        setError(e instanceof WholesaleError ? e.message : "The wholesale register could not be loaded.");
      });
    return () => { stale = true; };
  }, [page, revision, source]);
  async function post(command: Write) {
    if (writing.current) throw new Error("A save is in progress.");
    if (!webCommand.safeParse(command).success) throw new Error("Check the order, amount and field lengths.");
    writing.current = true;
    setLocked(true);
    try {
      const result = await runWholesale(command) as WholesaleDocument;
      if (!active.current) throw new Error("Return to the original location and verify the invoice.");
      if (command.action !== "rule" && (!result?.reference || result.origin?.id !== source ||
          result.id !== (command.action === "collect" ? command.invoiceId : command.operationId) ||
          (command.action === "accountIssue" && ((result.customerId ?? undefined) !== command.customerId || result.terms !== command.terms)) ||
          (command.payment && !result.collections?.some(row => row.id === command.operationId && row.amount === command.payment?.amount))))
        throw new Error("Unconfirmed receipt.");
      setPending(undefined);
      refresh();
      return result;
    } catch (e) {
      if (!(e instanceof WholesaleError) || e.retry) {
        setPending(command);
        throw new Error("Response unconfirmed. Retry the original operation.", { cause: e });
      }
      throw e;
    } finally { writing.current = false; setLocked(false); }
  }
  if (pending) return <section className="stock-panel m-4 space-y-3 p-4">
    <p role="alert">{error || "Save unconfirmed. Retry the same operation to check its receipt."}</p>
    <Button disabled={locked} onClick={() => post(pending).catch(e => setError(e.message))}>Verify original save</Button>
  </section>;
  if (!record) return error ? <div role="alert" className="space-y-2 p-4"><p>{error}</p>
    <Button onClick={refresh}>Reload</Button></div> : <LoadingSkeleton label="Loading wholesale…" className="p-4" />;
  const data: Data = {
    ...record, sources: [record.source],
    page: { ...page, more: record.more, change: (index, search) => {
      setPage({ index, search });
    } },
    products: () => record.shipments.flatMap(row => row.lines.flatMap(line =>
      line.product ? [{ ...line.product, available: 0 }] : [])),
    searchProducts: async query => await runWholesale({ action: "products", query, source }) as ReturnType<Data["products"]>,
    saveRule: async rule => {
      const previous = record.rules.find(r => r.from === rule.from && r.to === rule.to)?.mode ?? null;
      await post({ action: "rule", source, ...rule, previous, operationId: crypto.randomUUID() });
    },
    accounts: {
      search: async (query, offset) => {
        const rows = await runWholesale({ action: "customers", source, query, offset }) as WholesaleCustomer[];
        if (!active.current || !Array.isArray(rows) || rows.some(c => !c.id || c.source !== source))
          throw new Error("Check the selected account location.");
        return rows;
      },
      create: async (operationId, profile) => {
        const row = await runWholesale({ action: "customer", source, ...profile, operationId }) as WholesaleCustomer;
        if (!active.current || row?.id !== operationId || row.source !== source)
          throw new Error("Unable to verify the saved customer.");
        return row;
      },
      statement: async (customerId, offset) => {
        const result = await runWholesale({ action: "statement", customerId, source, offset }) as {
          customer: WholesaleCustomer; documents: WholesaleDocument[];
        };
        if (!active.current || result?.customer?.source !== source || result.customer.id !== customerId ||
            !Array.isArray(result.documents) || result.documents.some(d => d.origin.id !== source || d.customerId !== customerId))
          throw new Error("Check the selected customer and branch.");
        return result;
      },
    },
    issue: draft => {
      const details = { source, operationId: draft.operationId, address: draft.address, customer: draft.customer,
        description: draft.description ?? "", entries: draft.entries.map(line => ({ ...line, retail: line.retail ?? -1 })),
        payment: draft.payment };
      if (!draft.shipmentId && draft.mode === "wholesale") {
        if (!draft.terms || draft.shipmentId || draft.mode !== "wholesale") throw new Error("Review the customer account.");
        return post({ ...details, action: "accountIssue", mode: "wholesale", customerId: draft.customerId, terms: draft.terms });
      }
      return post({ ...details, action: "issue", mode: draft.mode, defaultMode: draft.defaultMode, shipmentId: draft.shipmentId });
    },
    collect: (invoiceId, operationId, payment) => post({ action: "collect", invoiceId, operationId, payment, source }),
  };
  return <WholesaleWorkspace data={data} location={choices.length > 1 && <select value={source} aria-label="Dispatch location"
    disabled={locked} onChange={event => select(event.target.value)}>
    {choices.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
  </select>} />;
}
