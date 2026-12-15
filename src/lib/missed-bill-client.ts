import { hostedFunction } from "./hosted-function-client";
import {
  readMissedBillAudit as auditDirect,
  readMissedBillOptions as optionsDirect,
  addMissedBill as direct,
  listMissedBillCashiers as listDirect,
} from "./missed-bill.functions";
export const addMissedBill = hostedFunction("missed-bill.checkoutV2", direct);
export const listMissedBillCashiers = hostedFunction(
  "missed-bill.listMissedBillCashiers",
  listDirect,
);
export const readMissedBillOptions = hostedFunction("missed-bill.optionsV2", optionsDirect);
export const readMissedBillAudit = hostedFunction("missed-bill.audit", auditDirect);
