const r2 = (n) => Math.round(n * 100) / 100;
export function roundConfiguredTotal(total, unit, direction) {
  if (!unit || unit <= 0 || !Number.isFinite(total)) return { total: r2(total), adjustment: 0 };
  const steps = Math.round((total / unit) * 10000) / 10000;
  const count =
    direction === "up"
      ? Math.ceil(steps)
      : direction === "down"
        ? Math.floor(steps)
        : Math.round(steps);
  const rounded = r2(count * unit);
  return { total: rounded, adjustment: r2(rounded - r2(total)) };
}
export function settleRoundedTotal(total, raw, method) {
  if (!raw?.enabled || (raw.appliesTo === "cash" && method !== "cash"))
    return { total: r2(total), adjustment: 0 };
  return roundConfiguredTotal(total, Number(raw.unit) > 0 ? Number(raw.unit) : 0.05, raw.direction);
}
