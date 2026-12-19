const subjects: Record<string,string> = {
  authorization_log:"Approval history",
  sales:"Sales",sale_items:"Bill items",payment_transactions:"Payments",stock_delta_applied:"Stock movements",
  stock_history_movements:"Stock history",change_history:"Change history",pos_store_settings:"Store settings",
  held_orders:"Held bills",audit_logs:"Audit log",item_activity_logs:"Item activity",activity_events:"Activity",
  wholesale_documents:"Wholesale invoices",shift_cash_counts:"Shift counts",
};
export function subject(value:string) {
  return Object.hasOwn(subjects, value) ? subjects[value] : value.replaceAll("_"," ").replace(/^./,first=>first.toUpperCase());
}
