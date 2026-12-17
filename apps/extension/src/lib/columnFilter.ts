/**
 * The text typed in a column's filter box: plain text is "contains"; an operator in front compares instead.
 * Shared by the grid (rows already loaded) and the host (the same filter as a condition the database evaluates).
 */
export type ColumnFilter =
  | { op: "contains"; value: string }
  | { op: "=" | "!=" | ">" | ">=" | "<" | "<="; value: string }
  | { op: "between"; from: string; to: string }
  | { op: "empty" | "notEmpty" };

const EMPTY = /^(null|empty|vac[ií]o)$/i, NOT_EMPTY = /^(!|not\s+)(null|empty|vac[ií]o)$/i;

export function parseColumnFilter(text: string): ColumnFilter | undefined {
  const raw = text.trim();
  if (!raw) return undefined;
  if (EMPTY.test(raw)) return { op: "empty" };
  if (NOT_EMPTY.test(raw)) return { op: "notEmpty" };
  const cmp = /^(>=|<=|!=|<>|=|>|<)\s*([\s\S]*)$/.exec(raw);
  if (cmp) return { op: cmp[1] === "<>" ? "!=" : (cmp[1] as "=" | "!=" | ">" | ">=" | "<" | "<="), value: cmp[2]!.trim() };
  const range = /^(.+?)\s*\.\.\s*(.+)$/.exec(raw);
  if (range) return { op: "between", from: range[1]!.trim(), to: range[2]!.trim() };
  return { op: "contains", value: raw };
}

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Numbers compare as numbers, everything else as text (ISO dates sort correctly as text). */
function compare(a: string, b: string): number {
  const x = Number(a), y = Number(b);
  if (a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return COLLATOR.compare(a, b);
}

/** Whether a loaded cell (as the grid shows it; null for NULL) passes the filter. */
export function matchesColumnFilter(cell: string | null | undefined, f: ColumnFilter): boolean {
  const v = cell ?? null;
  switch (f.op) {
    case "empty": return v === null || v === "";
    case "notEmpty": return v !== null && v !== "";
    case "contains": return (v === null ? "null" : v.toLowerCase()).includes(f.value.toLowerCase());
    case "between": return v !== null && compare(v, f.from) >= 0 && compare(v, f.to) <= 0;
    default: {
      if (v === null) return false;
      // Equality is exact for text, as in the database; numbers are equal by value (1.50 = 1.5).
      const same = () => { const x = Number(v), y = Number(f.value); return v.trim() !== "" && f.value !== "" && Number.isFinite(x) && Number.isFinite(y) ? x === y : v === f.value; };
      if (f.op === "=") return same();
      if (f.op === "!=") return !same();
      const d = compare(v, f.value);
      return f.op === ">" ? d > 0 : f.op === ">=" ? d >= 0 : f.op === "<" ? d < 0 : d <= 0;
    }
  }
}
