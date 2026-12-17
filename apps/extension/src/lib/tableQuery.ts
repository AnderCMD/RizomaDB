import { parseColumnFilter, type ColumnFilter } from "./columnFilter.js";

export type FilterKind = "sql" | "mongo" | "es" | "cypher";

const SQL_DRIVERS = new Set(["sqlite", "postgres", "mysql", "mssql", "oracle", "clickhouse", "duckdb", "trino"]);
/** Which engines get the filter box above a table, and what kind of text it takes. */
export function filterKindOf(driver: string): FilterKind | undefined {
  if (SQL_DRIVERS.has(driver)) return "sql";
  return driver === "mongodb" ? "mongo" : driver === "elasticsearch" ? "es" : driver === "neo4j" ? "cypher" : undefined;
}

export class FilterError extends Error {}

/** The text without quoted strings, for scans that must not be fooled by their content. */
const unquoted = (s: string) => s.replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.)*"|`[^`]*`/g, " ");
/** A WHERE / ORDER BY fragment is one expression: it cannot end the statement or start a comment. */
function fragment(text: string, what: string): string {
  const x = text.trim();
  if (/;|--|\/\*|\*\//.test(unquoted(x))) throw new FilterError(`${what} cannot contain ";" or comments`);
  return x;
}
/** Brackets must pair up, so the text cannot close the call it is placed in and add its own. */
function balanced(text: string, what: string): string {
  const stack: string[] = [], pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) stack.push(c);
    else if (pairs[c]) { if (stack.pop() !== pairs[c]) throw new FilterError(`${what} has unbalanced brackets`); }
  }
  if (stack.length || quote) throw new FilterError(`${what} has unbalanced brackets or quotes`);
  return text.trim();
}

export interface TableQueryInput { driver: string; quoted: string; schema?: string | undefined; name: string; where: string; order: string; limit: number; rowid?: boolean }

/** Oracle rows edited by their address: the select list puts it first, as text, under the name the edit key uses. */
const ROWID_SELECT = (q: string) => `ROWIDTOCHAR(${q}.ROWID) "ROWID", ${q}.*`;

/** The statement that shows a table with the filter and order the user typed. Throws FilterError for text it will not place in a statement. */
export function buildTableQuery(i: TableQueryInput): string {
  const kind = filterKindOf(i.driver);
  const n = Math.max(1, Math.floor(i.limit));
  if (kind === "sql") {
    const w = fragment(i.where, "The filter"), o = fragment(i.order, "The order");
    const tail = `${w ? ` WHERE ${w}` : ""}${o ? ` ORDER BY ${o}` : ""}`;
    if (i.driver === "mssql") return `SELECT TOP ${n} * FROM ${i.quoted}${tail}`;
    if (i.driver === "oracle") return i.rowid ? `SELECT ${ROWID_SELECT("rz_t")} FROM ${i.quoted} rz_t${tail} FETCH FIRST ${n} ROWS ONLY` : `SELECT * FROM ${i.quoted}${tail} FETCH FIRST ${n} ROWS ONLY`;
    return `SELECT * FROM ${i.quoted}${tail} LIMIT ${n}`;
  }
  if (kind === "mongo") {
    const f = balanced(i.where, "The filter") || "{}", s = balanced(i.order, "The sort");
    const db = i.schema ? `.getSiblingDB(${JSON.stringify(i.schema)})` : "";
    return `db${db}.getCollection(${JSON.stringify(i.name)}).find(${f})${s ? `.sort(${s})` : ""}.limit(${n})`;
  }
  if (kind === "es") {
    if (!/^[\w.,*-]+$/.test(i.name)) throw new FilterError("The index name has characters a search path cannot hold");
    const o = i.order.trim();
    if (o && !/^[\w.@-]+(:(asc|desc))?$/i.test(o)) throw new FilterError("The order must look like field or field:desc");
    const [field, dir] = o.split(":");
    const body: Record<string, unknown> = { size: n, query: i.where.trim() ? { query_string: { query: i.where.trim() } } : { match_all: {} }, ...(field ? { sort: [{ [field]: { order: (dir ?? "asc").toLowerCase() } }] } : {}) };
    return `GET /${i.name}/_search\n${JSON.stringify(body, null, 2)}`;
  }
  if (kind === "cypher") {
    const w = balanced(fragment(i.where, "The filter"), "The filter"), o = fragment(i.order, "The order");
    return `MATCH (n:${i.quoted}) ${w ? `WHERE ${w} ` : ""}RETURN n${o ? ` ORDER BY ${o}` : ""} LIMIT ${n}`;
  }
  throw new FilterError("This engine has no table filter");
}

const SQL_SELECT = /^\s*select\b/i;
/** A user's query can be filtered in the database by reading it as a subquery: one SELECT (WITH too, where a subquery may hold one), nothing after it. */
export function wrappable(driver: string, sql: string): boolean {
  if (filterKindOf(driver) !== "sql") return false;
  const s = unquoted(sql).replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim().replace(/;\s*$/, "");
  if (s.includes(";")) return false;
  return SQL_SELECT.test(s) || (/^\s*with\b/i.test(s) && !["mssql", "mysql"].includes(driver));
}
/** The user's query read as the source of a filtered statement. */
export const asSource = (sql: string) => `(${sql.trim().replace(/;\s*$/, "")}) rz_q`;

const IDENT = String.raw`(?:"(?:[^"]|"")+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$#]*)`;
const SIMPLE = new RegExp(String.raw`^\s*select\s+\*\s+from\s+(${IDENT})(?:\s*\.\s*(${IDENT}))?(?:\s+(?:as\s+)?(?!where\b|order\b|fetch\b|limit\b|offset\b)${IDENT})?(?:\s+(?:where|order\s+by|fetch|limit|offset)\b[\s\S]*)?\s*;?\s*$`, "i");
const NOT_ONE_TABLE = /\b(join|union|intersect|except|minus|group\s+by|having|for\s+update|connect\s+by|pivot|unpivot|model)\b|,/i;

/**
 * The table a query reads when it is `SELECT * FROM [schema.]table [alias] [WHERE …] [ORDER BY …] [limit]`: its rows are
 * that table's rows, so the grid can edit them like an opened table. Anything else (joins, grouping, chosen columns) is not.
 */
export function singleTableOf(driver: string, sql: string): { schema?: string; name: string } | undefined {
  const m = SIMPLE.exec(sql);
  if (!m) return undefined;
  // Joins and table lists live in the FROM clause; a condition may hold a comma (IN (1, 2)), so only the text before WHERE is checked.
  const plain = unquoted(sql);
  const fromClause = plain.slice(/\bfrom\b/i.exec(plain)!.index).split(/\b(?:where|order\s+by|fetch|limit|offset)\b/i)[0]!;
  if (NOT_ONE_TABLE.test(fromClause) || /\b(union|intersect|except|minus|group\s+by|having|for\s+update|connect\s+by)\b/i.test(plain)) return undefined;
  const name = (x: string) => {
    if (/^["`[]/.test(x)) return x.slice(1, -1).replace(/""/g, '"');
    return driver === "oracle" ? x.toUpperCase() : driver === "postgres" ? x.toLowerCase() : x;
  };
  return m[2] ? { schema: name(m[1]!), name: name(m[2]) } : { name: name(m[1]!) };
}

/** `SELECT * FROM t [alias] …` (a query singleTableOf accepts) with the row address added first, for editing by ROWID. */
export function withRowid(sql: string): string {
  const m = new RegExp(String.raw`^(\s*)select\s+\*\s+from\s+(${IDENT}(?:\s*\.\s*${IDENT})?)(?:(\s+(?:as\s+)?)(?!(?:where|order|fetch|offset|limit)\b)(${IDENT}))?(?=\s|;|$)`, "i").exec(sql);
  if (!m) return sql;
  const alias = m[4] ?? "rz_t";
  return `${m[1]}SELECT ${ROWID_SELECT(alias)} FROM ${m[2]} ${alias}${sql.slice(m[0].length)}`;
}

const NUMERIC_TYPE = /int|num|dec|float|double|real|money|serial|bit\b/i, DATE_TYPE = /date|time/i, TEXT_TYPE = /char|text|clob|string|varchar|enum/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/;

/**
 * The condition a column filter becomes in the database: plain text keeps the rows whose column contains it
 * (case-insensitive where the engine allows it); `=`, `!=`, `>`, `>=`, `<`, `<=`, `a..b` compare; `null` keeps the empty ones.
 */
export function columnCondition(driver: string, col: string, nativeType: string, text: string): string {
  const f = parseColumnFilter(text);
  if (!f) return "1 = 1";
  if (!SQL_DRIVERS.has(driver)) throw new FilterError("This engine has no column filter in the database");
  const backslash = driver === "mysql" || driver === "clickhouse";
  const lit = (s: string) => `${driver === "mssql" ? "N" : ""}'${(backslash ? s.replace(/\\/g, "\\\\") : s).replace(/'/g, "''")}'`;
  const t = nativeType.toUpperCase();
  const lob = driver === "oracle" && /LOB/.test(t);
  if (f.op === "empty" || f.op === "notEmpty") {
    // Oracle stores '' as NULL; elsewhere an empty text counts as empty too.
    const text = TEXT_TYPE.test(t) && driver !== "oracle";
    if (f.op === "empty") return text ? `(${col} IS NULL OR ${col} = '')` : `${col} IS NULL`;
    return text ? `(${col} IS NOT NULL AND ${col} <> '')` : `${col} IS NOT NULL`;
  }
  if (f.op === "contains" || f.op === "notContains" || f.op === "like" || f.op === "notLike") {
    const raw = f.value, pattern = f.op === "contains" || f.op === "notContains";
    // The typed text is literal; only a pattern's % is a wildcard. Every engine here takes \ as the escape character.
    // SQL Server's LIKE also reads [ as the start of a character range ([a-c]), so it is escaped there too.
    const chars = String.raw`\\_` + (pattern ? "%" : "") + (driver === "mssql" ? String.raw`\[` : "");
    const special = new RegExp(`[${chars}]`, "g"), needs = new RegExp(`[${chars}]`).test(raw);
    const escaped = needs ? raw.replace(special, "\\$&") : raw;
    const pat = lit(pattern ? `%${escaped}%` : escaped), esc = needs && driver !== "clickhouse" ? ` ESCAPE ${lit("\\")}` : "";
    const match = ((): string => {
      switch (driver) {
        case "postgres": return `CAST(${col} AS TEXT) ILIKE ${pat}${esc}`;
        case "duckdb": return `CAST(${col} AS VARCHAR) ILIKE ${pat}${esc}`;
        case "mysql": return `CAST(${col} AS CHAR) LIKE ${pat}${esc}`;
        case "sqlite": return `CAST(${col} AS TEXT) LIKE ${pat}${esc}`;
        case "mssql": return `CAST(${col} AS NVARCHAR(MAX)) LIKE ${pat}${esc}`;
        case "clickhouse": return pattern ? `positionCaseInsensitiveUTF8(toString(${col}), ${lit(raw)}) > 0` : `ilike(toString(${col}), ${pat})`;
        case "trino": return `lower(CAST(${col} AS VARCHAR)) LIKE lower(${pat})${esc}`;
        default: {
          if (lob) return pattern ? `DBMS_LOB.INSTR(${col}, ${lit(raw)}) > 0` : `${col} LIKE ${pat}${esc}`;
          if (/^(DATE|TIMESTAMP)/.test(t)) return `TO_CHAR(${col}, 'YYYY-MM-DD HH24:MI:SS') LIKE ${pat}${esc}`;
          return `UPPER(TO_CHAR(${col})) LIKE UPPER(${pat})${esc}`;
        }
      }
    })();
    // The grid keeps NULL in "does not contain" (it reads as the text null), so the database does too.
    return f.op === "contains" || f.op === "like" ? match : `(${col} IS NULL OR NOT (${match}))`;
  }
  if (lob) throw new FilterError("A large text or binary column can only be searched, not compared");
  // A value the column's type can read: a number stays a number, a date becomes the engine's date, the rest is text.
  const value = (v: string) => {
    if (NUMERIC_TYPE.test(t) && !DATE_TYPE.test(t) && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v)) return v;
    if (DATE_TYPE.test(t) && ISO_DATE.test(v)) {
      const full = `${v.replace("T", " ")}${v.length === 10 ? " 00:00:00" : v.length === 16 ? ":00" : ""}`;
      if (driver === "oracle") return `TO_TIMESTAMP(${lit(full)}, 'YYYY-MM-DD HH24:MI:SS')`;
      if (driver === "trino") return `CAST(${lit(full)} AS TIMESTAMP)`;
      return lit(full);
    }
    return lit(v);
  };
  if (f.op === "between") return `${col} BETWEEN ${value(f.from)} AND ${value(f.to)}`;
  if (f.op === "in" || f.op === "notIn") return `${col} ${f.op === "in" ? "IN" : "NOT IN"} (${f.values.map(value).join(", ")})`;
  const c = f as Extract<ColumnFilter, { value: string }>;
  return `${col} ${c.op === "!=" ? "<>" : c.op} ${value(c.value)}`;
}

/** How many rows the grid's source has, filters included: the opened table, or the user's query read as a subquery. */
export function countQuery(driver: string, src: { quoted?: string; base?: string; where?: string }): string {
  if (filterKindOf(driver) !== "sql") throw new FilterError("This engine has no column filter in the database");
  const w = fragment(src.where ?? "", "The filter");
  const from = src.base ? asSource(src.base) : src.quoted;
  if (!from) throw new FilterError("Nothing to count");
  return `SELECT COUNT(*) FROM ${from}${w ? ` WHERE ${w}` : ""}`;
}
