export const allFields = "All columns";
export const comparisons = {
  contains: "Contains",
  exact: "Equals",
  starts: "Starts with",
  ends: "Ends with",
  excludes: "Does not contain",
  empty: "Is empty",
  auto: "Value or status",
  eq: "Equals",
  gt: "Greater than",
  lt: "Less than",
  between: "Between",
  zero: "Zero",
  negative: "Negative",
};
export type Comparison = keyof typeof comparisons;
export type Condition = { op: Comparison; value: string; end: string };
export type SearchState = { mode: "all" | "any"; terms: Record<string, Condition> };
export const emptySearch = (): SearchState => ({ mode: "all", terms: {} });
export const amounts = new Set([
  "Total",
  "Requested",
  "Granted",
  "Items",
  "Claimed",
  "Redeemed",
  "After discount",
  "Price",
  "Purchase Cost",
  "Total Unit Cost",
  "Profit / unit",
  "Margin",
  "Other stores",
]);
export const numericField = (name: string) => amounts.has(name) || name.startsWith("Stock · ");
export function operations(name: string): Comparison[] {
  if (name === allFields) return ["contains"];
  if (!numericField(name)) return ["contains", "exact", "starts", "ends", "excludes", "empty"];
  return ["auto", "eq", "gt", "lt", "between", "zero", "negative", "empty"];
}
export const initialCondition = (name: string): Condition => ({
  op: operations(name)[0],
  value: "",
  end: "",
});
export const withoutValue = (op: Comparison) =>
  op === "empty" || op === "negative" || op === "zero";
export const activeCondition = (q: Condition) =>
  withoutValue(q.op) || !!q.value.trim() || (q.op === "between" && !!q.end.trim());
export function changeCondition(s: SearchState, field: string, q: Condition | null): SearchState {
  const terms = { ...s.terms };
  if (q === null) delete terms[field];
  else terms[field] = q;
  return { mode: Object.values(terms).filter(activeCondition).length < 2 ? "all" : s.mode, terms };
}
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
export function amount(input: string) {
  const text = input.trim();
  return decimal.test(text) && Number.isFinite(Number(text)) ? Number(text) : null;
}
export function searchError(q: Condition) {
  if (!activeCondition(q)) return "";
  if (["eq", "lt", "gt", "between"].includes(q.op) && amount(q.value) === null)
    return "Enter a valid number.";
  if (q.op === "between") {
    if (amount(q.end) === null) return "Enter both ends of the range.";
    if (Number(q.end) < Number(q.value)) return "Maximum must be at least the minimum.";
  }
  return "";
}
export function describeCondition(q: Condition) {
  if (withoutValue(q.op)) return comparisons[q.op];
  if (q.op === "between") return [q.value || "…", q.end || "…"].join(" – ");
  const prefix = {
    auto: "",
    contains: "",
    exact: "= ",
    eq: "= ",
    gt: "> ",
    lt: "< ",
    starts: "Starts with ",
    ends: "Ends with ",
    excludes: "Excludes ",
  };
  return (prefix[q.op as keyof typeof prefix] ?? "") + q.value.trim();
}
export function allowedSearch(state: SearchState, labels: readonly string[]) {
  return {
    ...state,
    terms: Object.fromEntries(
      Object.entries(state.terms).filter(
        ([field]) => field === allFields || labels.includes(field),
      ),
    ),
  };
}
export const activeTerms = (state: SearchState) =>
  Object.entries(state.terms).filter(([, q]) => activeCondition(q));

export type ListField = string | number | undefined | null | readonly string[];
export type ListColumns<T> = Record<string, (row: T) => ListField>;
const fold = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();

function criterion(q: Condition) {
  const needle = fold(q.value),
    low = amount(q.value),
    high = amount(q.end);
  const single = (raw: string | number | null | undefined) => {
    if (raw == null || raw === "") return q.op === "empty";
    if (q.op === "empty") return typeof raw === "string" && !fold(raw);
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) return false;
      switch (q.op) {
        case "negative":
          return raw < 0;
        case "zero":
          return raw === 0;
        case "between":
          return low !== null && high !== null && raw >= low && raw <= high;
        case "lt":
          return low !== null && raw < low;
        case "gt":
          return low !== null && raw > low;
        default:
          return low !== null && raw === low && !(q.op === "contains" && /^0\d/.test(needle));
      }
    }
    const value = fold(raw);
    switch (q.op) {
      case "exact":
        return value === needle;
      case "starts":
        return value.startsWith(needle);
      case "ends":
        return value.endsWith(needle);
      default:
        return value.includes(needle);
    }
  };
  return (value: ListField) => {
    const match =
      typeof value === "object" && value !== null
        ? q.op === "empty"
          ? value.every((v) => !fold(v))
          : value.some(single)
        : single(value);
    return q.op === "excludes" ? !match : match;
  };
}

// Callers provide display fields only, on rows already authorized by the page reader.
export function filterList<T>(
  rows: T[],
  columns: ListColumns<T>,
  state: SearchState,
  exactInGlobal: readonly string[] = [],
): T[] {
  const entries = activeTerms(allowedSearch(state, Object.keys(columns)));
  if (!entries.length) return rows;
  if (entries.some(([, term]) => searchError(term))) return [];
  const tests = entries.map(([field, term]) => {
    const check = criterion(term);
    if (field !== allFields) return (row: T) => check(columns[field](row));
    const exact = criterion({ ...term, op: "exact" });
    const read = Object.entries(columns).map(([name, get]) => {
      const test = exactInGlobal.includes(name) ? exact : check;
      return (row: T) => test(get(row));
    });
    return (row: T) => read.some((test) => test(row));
  });
  return rows.filter((row) =>
    state.mode === "any" ? tests.some((test) => test(row)) : tests.every((test) => test(row)),
  );
}
