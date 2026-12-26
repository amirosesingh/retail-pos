type Signal = { table: string; reason: string };

/** Only an authorized database wake, an authenticated pull or a committed
 * local transaction can request price reconciliation. These signals contain
 * no price, product ID or authorization decision. */
export function needsPriceReconciliation(change: Signal) {
  return change.table === "settings_scoped" && (
    change.reason === "database-trigger:settings_scoped" ||
    change.reason === "pull:settings_scoped" ||
    change.reason === "desktop:committed"
  );
}

export function preferPriceSignal<T extends Signal>(previous: T | undefined, next: T): T {
  return previous && needsPriceReconciliation(previous) && !needsPriceReconciliation(next) ? previous : next;
}
