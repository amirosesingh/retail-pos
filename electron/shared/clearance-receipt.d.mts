import type { ClearanceTerm } from "./clearance-approval.mjs";
export interface ClearanceBill {
  branch: string;
  bill: string;
  member: string;
  coupon: string;
  subtotal: number;
  discount: number;
  tax: number;
  lines: {
    sku: string;
    variant: string;
    qty: number;
    unitPrice: number;
    discount: number;
    discountType: string;
    couponDiscount: number;
    couponCode: string;
    lineTotal: number;
  }[];
}
export function reviewedClearanceBill(snapshot: unknown, couponCode: unknown): ClearanceBill;
export function committedClearanceBill(sale: unknown, items: unknown): ClearanceBill;
export function clearanceMaterial(bill: ClearanceBill, terms: ClearanceTerm[]): string;
export function requiredClearancePercent(bill: ClearanceBill, terms: ClearanceTerm[]): number;
