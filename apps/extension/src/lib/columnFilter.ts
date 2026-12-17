/**
 * The text typed in a column's filter box: plain text is "contains"; an operator in front compares instead.
 * Shared by the grid (rows already loaded) and the host (the same filter as a condition the database evaluates).
 */
export type ColumnFilter =
  | { op: "contains" | "notContains"; value: string }
  /** `%` stands for any text: `ab%` starts with ab, `%ab` ends with it. */
  | { op: "like" | "notLike"; value: string }
  | { op: "in" | "notIn"; values: string[] }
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
  if (cmp) {
    const op = cmp[1] === "<>" ? "!=" : (cmp[1] as "=" | "!=" | ">" | ">=" | "<" | "<="), value = cmp[2]!.trim();
    // "=a|b|c" is one of several values; "!=a|b" none of them.
    if ((op === "=" || op === "!=") && value.includes("|")) {
      const values = value.split("|").map((v) => v.trim()).filter((v) => v !== "");
      if (values.length) return { op: op === "=" ? "in" : "notIn", values };
    }
    return { op, value };
  }
  const range = /^(.+?)\s*\.\.\s*(.+)$/.exec(raw);
  if (range) return { op: "between", from: range[1]!.trim(), to: range[2]!.trim() };
  // "!abc" leaves out what contains abc (or matches the pattern).
  const not = raw.startsWith("!") && raw.length > 1;
  const value = not ? raw.slice(1).trim() : raw;
  if (!value) return { op: "contains", value: raw };
  if (value.includes("%")) return { op: not ? "notLike" : "like", value };
  return { op: not ? "notContains" : "contains", value };
}

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Numbers compare as numbers, everything else as text (ISO dates sort correctly as text). */
function compare(a: string, b: string): number {
  const x = Number(a), y = Number(b);
  if (a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return COLLATOR.compare(a, b);
}

/** Equality is exact for text, as in the database; numbers are equal by value (1.50 = 1.5). */
function same(v: string, w: string): boolean {
  const x = Number(v), y = Number(w);
  return v.trim() !== "" && w !== "" && Number.isFinite(x) && Number.isFinite(y) ? x === y : v === w;
}

/** A `%` pattern as a case-insensitive regular expression over the whole value. */
function likeRegex(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("%").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*")}$`, "i");
}

/** Whether a loaded cell (as the grid shows it; null for NULL) passes the filter. */
export function matchesColumnFilter(cell: string | null | undefined, f: ColumnFilter): boolean {
  const v = cell ?? null;
  switch (f.op) {
    case "empty": return v === null || v === "";
    case "notEmpty": return v !== null && v !== "";
    case "contains": return (v === null ? "null" : v.toLowerCase()).includes(f.value.toLowerCase());
    case "notContains": return !(v === null ? "null" : v.toLowerCase()).includes(f.value.toLowerCase());
    case "like": return v !== null && likeRegex(f.value).test(v);
    case "notLike": return v === null || !likeRegex(f.value).test(v);
    case "in": return v !== null && f.values.some((w) => same(v, w));
    case "notIn": return v !== null && !f.values.some((w) => same(v, w));
    case "between": return v !== null && compare(v, f.from) >= 0 && compare(v, f.to) <= 0;
    default: {
      if (v === null) return false;
      if (f.op === "=") return same(v, f.value);
      if (f.op === "!=") return !same(v, f.value);
      const d = compare(v, f.value);
      return f.op === ">" ? d > 0 : f.op === ">=" ? d >= 0 : f.op === "<" ? d < 0 : d <= 0;
    }
  }
}
