import { hundredths, validateCollection, type Collection, type WholesaleWorkspaceData } from "./wholesale-documents";

export const emptyTender = { amount: "", method: "cash" as Collection["method"], reference: "", accountId: "", cardType: "" };
export type Tender = typeof emptyTender;

export function tenderValue(tender: Tender, balance: number, data: WholesaleWorkspaceData) {
  const { method, reference, accountId, cardType } = tender;
  const payment: Collection = { amount: hundredths(tender.amount) ?? -1, method, reference: reference.trim() };
  if (method === "card") {
    const machine = data.machines?.find(row => row.id === accountId);
    if (!machine) throw new Error("Choose a configured card machine.");
    payment.accountId = accountId;
    if (machine.acceptedCards.length) {
      if (!machine.acceptedCards.includes(cardType)) throw new Error("Choose a configured card type.");
      payment.cardType = cardType;
    }
  }
  validateCollection(payment, balance);
  return payment;
}
