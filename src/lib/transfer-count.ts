import { hostedFunction } from "./hosted-function-client";
import { getPosCallerAuth } from "./pos-caller-auth";
import { sessionEpoch } from "./session-epoch";
import { transferCount, type CountCommand } from "./transfer-count.functions";

const call = hostedFunction("transfer.count",transferCount);
export type DeliveryLabel = {id:string; name:string; barcode?:string|null; sku?:string|null};
export type CountSummary = {
  id:string; ref:string; from:string; to:string; at:string; operator:string; short:number; extra:number; posted:number;
};
export type Decision = Extract<CountCommand,{action:"resolve"}>["decision"];
export type CountReceipt = CountSummary & {
  lines:{id:string;name:string;sent:number;counted:number;posted:number}[];
  note:string; mayResolve?:boolean;
  resolution?:{operator:string;at:string;request:{decision:Decision;note:string}};
};

export async function readCount(input: Extract<CountCommand,{action:"open"}>): Promise<CountSummary[]>;
export async function readCount(input: Extract<CountCommand,{action:"labels"}>): Promise<DeliveryLabel[]>;
export async function readCount(input: Exclude<CountCommand,{action:"open"|"labels"}>): Promise<CountReceipt|null>;
export async function readCount(command: CountCommand) {
  const epoch = sessionEpoch();
  const proof = await getPosCallerAuth();
  if (sessionEpoch() !== epoch) throw new Error("Reopen the transfer.");
  const result = await call({data:{...proof,command}});
  if (sessionEpoch() !== epoch) throw new Error("The signed-in operator changed.");
  if (!result.ok) throw new Error(result.error);
  if (command.action === "labels") {
    if (!Array.isArray(result.value)) throw new Error("Could not verify the delivery labels.");
    return result.value as DeliveryLabel[];
  }
  if (command.action === "open" && Array.isArray(result.value)) return result.value as CountSummary[];
  if (command.action === "detail" && result.value == null) return null;
  const receipt = result.value as CountReceipt;
  if (command.action === "open" || receipt?.id !== command.id || !Array.isArray(receipt.lines) ||
      (command.action === "resolve" && (!receipt.resolution || receipt.resolution.request.decision !== command.decision ||
        receipt.resolution.request.note !== command.note.trim()))) throw new Error("Transfer result unconfirmed.");
  if (command.action === "submit") {
    const expected = new Map(command.lines.map(line => [line.productId,line.qty]));
    if (expected.size !== receipt.lines.length || receipt.note !== command.note.trim() ||
        receipt.lines.some(line => expected.get(line.id) !== line.counted || !expected.delete(line.id) ||
          line.posted !== Math.min(line.sent,line.counted))) throw new Error("Count unconfirmed. Reopen the transfer.");
  }
  return receipt;
}
