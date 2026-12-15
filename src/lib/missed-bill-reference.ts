/** Keep legacy references readable. New entries use the reserved daily MB01 series. */
const legacy = /^MB-[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const daily = /^([A-Z0-9]+)-MB01-(\d{8})-(\d{4,15})$/;
export function isMissedBillReference(reference: string) {
  return legacy.test(reference) || daily.test(reference);
}
export function matchesDailyReceipt(
  reference: unknown,
  day: string | undefined,
  branchCode?: string,
) {
  if (typeof reference !== "string" || !day) return false;
  const parts = daily.exec(reference);
  if (!parts || parts[2] !== day || Number(parts[3]) === 0) return false;
  return (
    branchCode === undefined || parts[1] === branchCode.toUpperCase().replace(/[^A-Z0-9]/g, "")
  );
}
