import { meta, quoteIdent } from "./meta.js";
import { connectJdbc, jdbcAvailable } from "./jdbc.js";
import oracledb from "oracledb";
import {
  DriverError, type ColumnInfo, type Connection, type DriverErrorKind, type DriverPlugin,
  type ExecuteRequest, type ForeignKey, type IndexInfo, type IntrospectionApi, type ResultEvent, type RoutineInfo, type SynonymInfo, type TableInfo, type Transaction, type Value,
} from "@rizomadb/driver-api";



const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER), SAFE_MIN = BigInt(Number.MIN_SAFE_INTEGER);

export function mapError(e: unknown): DriverError {
  if (e instanceof DriverError) return e;
  const err = e as { message?: string; errorNum?: number; code?: string; offset?: number };
  const msg = err.message ?? String(e);
  const n = err.errorNum ?? Number(/ORA-(\d+)/.exec(msg)?.[1] ?? 0);
  const opt = { ...(n ? { code: `ORA-${String(n).padStart(5, "0")}` } : {}), ...(err.offset !== undefined ? { position: err.offset + 1 } : {}), cause: e };
  let kind: DriverErrorKind = "unknown";
  if ([900, 902, 903, 904, 905, 906, 907, 908, 909, 911, 923, 933, 936, 942, 955, 957, 1747].includes(n)) kind = "syntax";
  else if (n === 1017 || n === 1005 || n === 28000) kind = "authentication";
  else if ([1031, 1045, 1950, 942 + 100000].includes(n)) kind = "permission";
  else if ([1, 1400, 2290, 2291, 2292, 1407].includes(n)) kind = "constraint";
  else if (n === 1013 || /DPI-1067|call timeout|NJS-018|NJS-040/.test(msg) && /cancel/i.test(msg)) kind = "cancelled";
  else if ([12541, 12514, 12170, 12154, 12545, 3113, 3114, 3135, 12537].includes(n) || /NJS-503|NJS-500|DPY-6005|DPI-1080/.test(msg)) kind = "connection";
  if (/DPI-1067|call timeout/i.test(msg) && !/cancel/i.test(msg)) return new DriverError("timeout", "Oracle did not answer in time (the call timed out). The data dictionary of this database may be very large; try again or narrow the schema.", opt);
  if (/NJS-138/.test(msg)) return new DriverError("connection", "This Oracle Database version is too old: RizomaDB connects without the Oracle Client (thin mode), which needs Oracle Database 12.1 or later.", opt);
  return new DriverError(kind, msg, opt);
}

/** Dictionary reads (schema, completion, explorer) share the one session with the user's statements, so a slow one would queue everything behind it: bound each. */
const INTROSPECTION_TIMEOUT_MS = 30_000, BANNER_TIMEOUT_MS = 10_000;

const WRITE_RE = /\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|begin|declare|call|exec|execute|lock|commit|rollback|savepoint|rename|comment|purge|flashback|audit)\b/i;
export function isReadOnlySafe(sql: string): boolean {
  const s = withoutBlockComments(sql.replace(/--[^\n]*/g, " ")).replace(/'(?:[^']|'')*'/g, "''");
  return /^\s*(select|with|explain)\b/i.test(s) && !WRITE_RE.test(s) && !/\bfor\s+update\b/i.test(s);
}

/**
 * Where the code of a statement starts, past leading spaces and comments: a scan, not a regular expression, because a
 * pattern of repeated optional comments backtracks exponentially on text such as many comments before an UPDATE.
 * -1 when a block comment is left open, or (with lineEnd) a line comment has no line break after it.
 */
export function codeStart(sql: string, lineEnd = true): number {
  let i = 0;
  for (;;) {
    while (i < sql.length && /\s/.test(sql[i]!)) i++;
    if (sql.startsWith("/*", i)) { const e = sql.indexOf("*/", i + 2); if (e < 0) return -1; i = e + 2; }
    else if (sql.startsWith("--", i)) { const e = sql.indexOf("\n", i + 2); if (e < 0) return lineEnd ? -1 : sql.length; i = e + 1; }
    else return i;
  }
}
/** The text with every closed block comment replaced by a space, in one pass (an open one is left as written). */
export function withoutBlockComments(sql: string): string {
  let out = "", i = 0;
  for (;;) {
    const b = sql.indexOf("/*", i);
    const e = b < 0 ? -1 : sql.indexOf("*/", b + 2);
    if (e < 0) return out + sql.slice(i);
    out += `${sql.slice(i, b)} `; i = e + 2;
  }
}

export const isQuery = (sql: string) => { const i = codeStart(sql); return i >= 0 && /^(select|with)\b/i.test(sql.slice(i)); };

/** NUMBER arrives as text so 64-bit and decimal values never pass through a JS double. */
// NUMBER as text keeps every digit. LOBs come as their content, not as stream objects the grid cannot show or edit.
const fetchTypeHandler = (m: { dbType?: unknown }) =>
  m.dbType === oracledb.DB_TYPE_NUMBER || m.dbType === oracledb.DB_TYPE_CLOB || m.dbType === oracledb.DB_TYPE_NCLOB ? { type: oracledb.STRING }
    : m.dbType === oracledb.DB_TYPE_BLOB ? { type: oracledb.BUFFER } : undefined;

export function normalize(v: unknown, dbTypeName: string): Value {
  if (v === null || v === undefined) return null;
  if (dbTypeName === "NUMBER" && typeof v === "string") {
    if (/^-?\d+$/.test(v)) { const b = BigInt(v); return b > SAFE_MAX || b < SAFE_MIN ? b : Number(b); }
    return v.startsWith(".") ? `0${v}` : v.startsWith("-.") ? `-0${v.slice(1)}` : v;
  }
  if (Buffer.isBuffer(v)) return new Uint8Array(v);
  if (typeof v === "object" && !(v instanceof Date)) return v as Value;
  return v as Value;
}

export function kindOf(t: string): ColumnInfo["kind"] {
  if (t === "NUMBER") return "decimal";
  if (/FLOAT|DOUBLE/.test(t)) return "float";
  if (/CHAR|CLOB|LONG$/.test(t)) return "text";
  if (/DATE|TIMESTAMP/.test(t)) return "datetime";
  if (/RAW|BLOB/.test(t)) return "binary";
  if (t === "JSON") return "json";
  if (t === "BOOLEAN") return "boolean";
  return "other";
}

/** The column type as the dictionary writes it (VARCHAR2(10), NUMBER(12,2), TIMESTAMP(6)), from the statement's own metadata. */
export function typeLabel(m: { name?: string; byteSize?: number | undefined; precision?: number | undefined; scale?: number | undefined }, base: string): string {
  if (/^(N?VARCHAR2?|N?CHAR|RAW)$/.test(base) && m.byteSize) return `${base}(${m.byteSize})`;
  if (base === "NUMBER" && m.precision) return `NUMBER(${m.precision}${m.scale && m.scale > 0 ? `,${m.scale}` : ""})`;
  if (/^TIMESTAMP/.test(base) && m.precision !== undefined && m.precision !== 6) return base.replace(/^TIMESTAMP/, `TIMESTAMP(${m.precision})`);
  return base;
}

/** Turns DBMS_OUTPUT on for the session (unlimited buffer; NULL is accepted since 10g). */
export const OUTPUT_ENABLE = "begin dbms_output.enable(null); end;";
/** Most characters of DBMS_OUTPUT kept per statement; the rest is drained so it does not show up after the next one. */
export const OUTPUT_MAX_CHARS = 200_000;
/** Reads every pending DBMS_OUTPUT line in one round trip: the text into :o (a CLOB), the number of lines into :n. */
export const OUTPUT_READ = `declare l varchar2(32767); s integer; b clob; n pls_integer := 0; c pls_integer := 0; k pls_integer;
begin
  dbms_lob.createtemporary(b, true);
  loop
    dbms_output.get_line(l, s);
    exit when s <> 0;
    n := n + 1; k := nvl(length(l), 0) + 1;
    if c + k <= ${OUTPUT_MAX_CHARS} then dbms_lob.writeappend(b, k, l || chr(10)); c := c + k; end if;
  end loop;
  :o := b; :n := n;
end;`;
/** The DBMS_OUTPUT text read by OUTPUT_READ, with a note when lines were left out. */
export function outputText(text: string | null | undefined, lines: number): string {
  const body = (text ?? "").replace(/\n$/, "");
  const shown = body ? body.split("\n").length : 0;
  return lines > shown ? `${body}\n… ${lines - shown} more line(s) of server output were not kept.` : body;
}

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z][\w$#]*)`;
const UNIT_RE = new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:(?:non)?editionable\s+)?(procedure|function|package\s+body|package|trigger|type\s+body|type)\s+(${IDENT})(?:\s*\.\s*(${IDENT}))?`, "i");
const identOf = (s: string) => (s.startsWith('"') ? s.slice(1, -1) : s.toUpperCase());
/** The stored unit a CREATE statement compiles, if it is one (procedure, function, package, trigger, type). */
export function compiledUnit(sql: string): { schema?: string; name: string; type: string } | undefined {
  const i = codeStart(sql, false);
  if (i < 0) return undefined;
  const s = sql.slice(i);
  const m = UNIT_RE.exec(s);
  if (!m) return undefined;
  const type = m[1]!.toUpperCase().replace(/\s+/g, " ");
  return m[3] ? { schema: identOf(m[2]!), name: identOf(m[3]), type } : { name: identOf(m[2]!), type };
}
/** Oracle creates a unit that does not compile and only warns: read its errors so they are not missed. */
export async function compileErrors(query: RowsFn, unit: { schema?: string; name: string; type: string }): Promise<{ text: string; level: "info" | "warning" } | undefined> {
  const rows = await query(
    `select line, position, text from all_errors where owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) and name = :n and type = :t order by sequence`,
    { s: unit.schema ?? null, n: unit.name, t: unit.type });
  if (!rows.length) return undefined;
  const errors = rows.some((r) => !/^PLW-/.test(String(r.TEXT ?? "")));
  const head = `${unit.type} ${unit.name} was created with compilation ${errors ? "errors" : "warnings"}:`;
  return { text: [head, ...rows.map((r) => `Line ${String(r.LINE)}, column ${String(r.POSITION)}: ${String(r.TEXT ?? "").trim()}`)].join("\n"), level: errors ? "warning" : "info" };
}

/** What a statement leaves to report besides its result: compilation errors of the unit it created, then its DBMS_OUTPUT. */
export async function afterStatement(sql: string, output: () => Promise<string>, query: RowsFn): Promise<ResultEvent[]> {
  const out: ResultEvent[] = [];
  const unit = compiledUnit(sql);
  if (unit) { const e = await compileErrors(query, unit).catch(() => undefined); if (e) out.push({ type: "message", text: e.text, level: e.level }); }
  const text = await output();
  if (text) out.push({ type: "message", text });
  return out;
}

async function thinOutput(conn: oracledb.Connection): Promise<string> {
  try {
    const r = await conn.execute(OUTPUT_READ, { o: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: OUTPUT_MAX_CHARS * 4 + 64 }, n: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } });
    const b = r.outBinds as { o?: string | null; n?: number | null };
    return outputText(b.o, Number(b.n ?? 0));
  } catch { return ""; }
}
const thinRows = async (conn: oracledb.Connection, sql: string, binds: Record<string, unknown> = {}) =>
  ((await conn.execute(sql, binds as oracledb.BindParameters, { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows ?? []) as Record<string, unknown>[];

const bindOf = (v: Value) => (v === null ? { val: null, type: oracledb.STRING } : typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v) : typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify((v as { json: unknown }).json) : v);

async function* run(conn: oracledb.Connection, state: { readOnly: boolean; inTx: boolean }, req: ExecuteRequest, signal: AbortSignal): AsyncGenerator<ResultEvent> {
  if (signal.aborted) throw new DriverError("cancelled", "Query cancelled");
  if (state.readOnly && !isReadOnlySafe(req.sql)) throw new DriverError("permission", "Connection is read-only: statement rejected");
  const t0 = performance.now();
  const sql = req.sql.replace(/;\s*$/, (m) => (/\bend\s*;?\s*$/i.test(req.sql) ? m : ""));
  const binds = (req.params ?? []).map(bindOf) as oracledb.BindParameters;
  // A break still in flight when this statement ends would cancel whatever runs next on the connection, so it is awaited below.
  let pending: Promise<void> | undefined, finished = false, busy = true;   // busy: the server is working for this statement (false while the consumer holds a yielded batch)
  const onAbort = () => { if (!finished && busy) pending = conn.break().catch(() => {}); };
  signal.addEventListener("abort", onAbort, { once: true });
  const batch = req.batchSize ?? 500, max = req.maxRows ?? Infinity;
  try {
    if (!isQuery(sql)) {
      const r = await conn.execute(sql, binds, { autoCommit: !state.inTx });
      // PL/SQL blocks, calls and DML (through triggers) are what write DBMS_OUTPUT; plain queries are not read for it, to keep them one round trip.
      const notes = await afterStatement(sql, () => thinOutput(conn), (q, b) => thinRows(conn, q, b));
      busy = false;
      for (const m of notes) yield m;
      yield { type: "done", rowCount: 0, affectedRows: r.rowsAffected ?? 0, durationMs: performance.now() - t0 }; busy = true;
      return;
    }
    const stream = conn.queryStream(sql, binds, { fetchArraySize: Math.min(batch, 1000), outFormat: oracledb.OUT_FORMAT_ARRAY, fetchTypeHandler });
    let names: string[] = [];
    let cols: ColumnInfo[] | undefined;
    stream.on("metadata", (m: oracledb.Metadata<unknown>[]) => {
      names = m.map((x) => x.dbType?.columnTypeName ?? "");
      cols = m.map((x, i) => ({ name: x.name, nativeType: typeLabel(x, names[i]!), kind: kindOf(names[i]!) }));
    });
    let buf: Value[][] = [], n = 0, sent = false;
    for await (const row of stream as AsyncIterable<unknown[]>) {
      if (!sent && cols) { sent = true; busy = false; yield { type: "columns", columns: cols }; busy = true; }
      buf.push(row.map((v, i) => normalize(v, names[i] ?? "")));
      n++;
      if (buf.length >= batch) { busy = false; yield { type: "rows", rows: buf }; busy = true; buf = []; }
      if (n >= max) { stream.destroy(); break; }
    }
    if (!sent && cols) { busy = false; yield { type: "columns", columns: cols }; busy = true; }
    if (buf.length) { busy = false; yield { type: "rows", rows: buf }; busy = true; }
    busy = false; yield { type: "done", rowCount: n, durationMs: performance.now() - t0 }; busy = true;
  } catch (e) {
    if (signal.aborted) throw new DriverError("cancelled", "Query cancelled", { cause: e });
    // What a failing block printed before it raised is often the clue to why it failed.
    const text = await thinOutput(conn);
    if (text) { busy = false; yield { type: "message", text }; }
    throw mapError(e);
  } finally {
    finished = true;
    signal.removeEventListener("abort", onAbort);
    if (pending) await Promise.race([pending, new Promise<void>((res) => setTimeout(res, 1500).unref())]);
  }
}

/** Dictionary reads shared by both ways of connecting (node-oracledb Thin, and the JDBC bridge for old servers). */
export type RowsFn = (sql: string, binds?: Record<string, unknown>) => Promise<Record<string, unknown>[]>;
const LEGACY_SYSTEM_USERS = ["SYS", "SYSTEM", "OUTLN", "DBSNMP", "APPQOSSYS", "ANONYMOUS", "CTXSYS", "DIP", "EXFSYS", "MDDATA", "MDSYS", "MGMT_VIEW", "OLAPSYS",
  "ORACLE_OCM", "ORDDATA", "ORDPLUGINS", "ORDSYS", "OWBSYS", "OWBSYS_AUDIT", "SI_INFORMTN_SCHEMA", "SPATIAL_CSW_ADMIN_USR", "SPATIAL_WFS_ADMIN_USR", "SYSMAN",
  "WMSYS", "XDB", "XS$NULL", "APEX_PUBLIC_USER", "FLOWS_FILES", "SCOTT", "HR", "OE", "PM", "SH", "IX", "BI", "TSMSYS", "LBACSYS", "DVSYS", "DVF", "AUDSYS", "GSMADMIN_INTERNAL", "OJVMSYS"];
export function introspection(query: RowsFn, legacy = false): IntrospectionApi {
    return {
      describeSchema: async (schema) => {
        const rows = await query(
          `select c.table_name t, case when v.view_name is null then 'table' else 'view' end k, c.column_name n,
                  c.data_type || case when c.data_type in ('VARCHAR2','CHAR','NVARCHAR2') then '(' || c.char_length || ')' when c.data_type = 'RAW' then '(' || c.data_length || ')' when c.data_type = 'NUMBER' and c.data_precision is not null then '(' || c.data_precision || case when c.data_scale is not null and c.data_scale <> 0 then ',' || c.data_scale else '' end || ')' else '' end ty, c.nullable nl, c.data_default d,
                  case when pk.column_name is null then 0 else 1 end pk
           from all_tab_columns c left join all_views v on v.owner = c.owner and v.view_name = c.table_name
           left join (select cc.table_name, cc.column_name from all_cons_columns cc join all_constraints k on k.owner = cc.owner and k.constraint_name = cc.constraint_name
                       where k.constraint_type = 'P' and cc.owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA'))) pk on pk.table_name = c.table_name and pk.column_name = c.column_name
           where c.owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) order by c.table_name, c.column_id`, { s: schema ?? null });
        const out = new Map<string, TableInfo>();
        for (const r of rows) {
          const t = out.get(String(r.T)) ?? { ...(schema ? { schema } : {}), name: String(r.T), kind: r.K === "view" ? "view" as const : "table" as const, columns: [] };
          t.columns!.push({ name: String(r.N), nativeType: String(r.TY), nullable: r.NL === "Y", ...(r.D ? { default: String(r.D).trim() } : {}), primaryKey: Number(r.PK) > 0 });
          out.set(String(r.T), t);
        }
        return [...out.values()];
      },
      foreignKeys: async (schema) => {
        const rows = await query(
          `select a.constraint_name n, a.owner fo, a.table_name ft, ac.column_name fc, r.owner ro, r.table_name rt, rc.column_name rcn, ac.position p
           from all_constraints a join all_cons_columns ac on ac.owner = a.owner and ac.constraint_name = a.constraint_name
           join all_constraints r on r.owner = a.r_owner and r.constraint_name = a.r_constraint_name
           join all_cons_columns rc on rc.owner = r.owner and rc.constraint_name = r.constraint_name and rc.position = ac.position
           where a.constraint_type = 'R' and a.owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) order by a.constraint_name, ac.position`, { s: schema ?? null });
        const out = new Map<string, ForeignKey>();
        for (const r of rows) {
          const k = `${r.FT}.${r.N}`;
          const fk = out.get(k) ?? { name: String(r.N), from: { schema: String(r.FO), table: String(r.FT), columns: [] }, to: { schema: String(r.RO), table: String(r.RT), columns: [] } };
          fk.from.columns.push(String(r.FC)); fk.to.columns.push(String(r.RCN)); out.set(k, fk);
        }
        return [...out.values()];
      },
      indexes: async (schema) => {
        const rows = await query(
          `select i.index_name n, i.table_name t, c.column_name col, i.uniqueness u, c.column_position o,
                  (select count(*) from all_constraints k where k.constraint_type = 'P' and k.owner = i.table_owner and k.index_name = i.index_name) pk
           from all_indexes i join all_ind_columns c on c.index_owner = i.owner and c.index_name = i.index_name
           where i.table_owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) order by i.table_name, i.index_name, c.column_position`, { s: schema ?? null });
        const out = new Map<string, IndexInfo>();
        for (const r of rows) {
          const k = `${r.T}.${r.N}`;
          const i = out.get(k) ?? { name: String(r.N), ...(schema ? { schema } : {}), table: String(r.T), columns: [], unique: r.U === "UNIQUE", primary: Number(r.PK) > 0 };
          i.columns.push(String(r.COL)); out.set(k, i);
        }
        return [...out.values()];
      },
      synonyms: async (schema) => (await query(
        `select owner, synonym_name n, table_owner t_owner, table_name t_name from all_synonyms
         where db_link is null and table_owner is not null and (owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA'))
           or (owner = 'PUBLIC' and (:s is null or :s = sys_context('USERENV','CURRENT_SCHEMA'))
               and table_owner in (${legacy ? `select username from all_users where username not in (${LEGACY_SYSTEM_USERS.map((u) => `'${u}'`).join(",")})` : "select username from all_users where oracle_maintained = 'N'"})))
         order by 2`, { s: schema ?? null }))
        .map((r): SynonymInfo => ({ schema: String(r.OWNER), name: String(r.N), target: { schema: String(r.T_OWNER), name: String(r.T_NAME) } })),
      estimateRows: async (ref) => {
        const r = await query(`select num_rows n from all_tables where owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) and table_name = :t`, { s: ref.schema ?? null, t: ref.name });
        return r[0]?.N == null ? undefined : Number(r[0].N);
      },
      routines: async (schema) => {
        const rows = await query(
          `select object_name n, object_type t, status st from all_objects where owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA'))
           and object_type in ('PROCEDURE','FUNCTION','PACKAGE','PACKAGE BODY') order by 1, 2`, { s: schema ?? null });
        const out = new Map<string, RoutineInfo>();
        for (const r of rows) {
          const type = String(r.T) === "PACKAGE BODY" ? "package" : String(r.T).toLowerCase() as RoutineInfo["type"], key = `${type}:${String(r.N)}`;
          const prev = out.get(key);
          // A package is shown once; it is valid only when its specification and its body both are.
          out.set(key, { ...(schema ? { schema } : {}), name: String(r.N), type, valid: (prev?.valid ?? true) && r.ST === "VALID" });
        }
        return [...out.values()];
      },
      routineSource: async (ref) => {
        const parts: string[] = [];
        for (const type of ref.type === "package" ? ["PACKAGE", "PACKAGE BODY"] : [ref.type.toUpperCase()]) {
          const rows = await query(
            `select text from all_source where owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) and name = :n and type = :t order by line`,
            { s: ref.schema ?? null, n: ref.name, t: type });
          if (!rows.length) continue;
          let text = rows.map((r) => String(r.TEXT ?? "")).join("").replace(/\s+$/, "");
          // ALL_SOURCE keeps the name as it was written; qualify it so running the script recreates the unit in its own schema.
          if (ref.schema) text = text.replace(/^(\s*(?:procedure|function|package\s+body|package)\s+)((?:"[^"]+"|[A-Za-z][\w$#]*))(?!\s*\.)/i, (_m, head: string, name: string) => `${head}${quoteIdent(ref.schema!)}.${name}`);
          parts.push(`CREATE OR REPLACE ${text}\n/`);
        }
        if (!parts.length) throw new DriverError("unknown", `Source not found: ${ref.name}`);
        return `${parts.join("\n\n")}\n`;
      },
      listSchemas: async () => (await query(legacy
        // Oracle 11g has no ORACLE_MAINTAINED column: leave out the accounts the database creates for itself.
        ? `select username from all_users where username not in (${LEGACY_SYSTEM_USERS.map((u) => `'${u}'`).join(",")}) and username not like 'APEX\\_%' escape '\\' and username not like 'FLOWS\\_%' escape '\\' order by 1`
        : "select username from all_users where oracle_maintained = 'N' order by 1")).map((r) => String(r.USERNAME)),
      listTables: async (schema) => (await query(
        `select owner, table_name n, 'table' k from all_tables where owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA'))
         union all select owner, view_name, 'view' from all_views where owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) order by 2`, { s: schema ?? null }))
        .map((r): TableInfo => ({ schema: String(r.OWNER), name: String(r.N), kind: r.K === "view" ? "view" : "table" })),
      describeTable: async (ref) => {
        const rows = await query(
          `select c.column_name n, c.data_type || case when c.data_type in ('VARCHAR2','CHAR','NVARCHAR2') then '(' || c.char_length || ')' when c.data_type = 'RAW' then '(' || c.data_length || ')' when c.data_type = 'NUMBER' and c.data_precision is not null then '(' || c.data_precision || case when c.data_scale is not null and c.data_scale <> 0 then ',' || c.data_scale else '' end || ')' else '' end t,
                  c.nullable nl, c.data_default d,
                  case when pk.column_name is null then 0 else 1 end pk
           from all_tab_columns c
           left join (select cc.column_name from all_cons_columns cc join all_constraints k on k.owner = cc.owner and k.constraint_name = cc.constraint_name
                       where k.constraint_type = 'P' and k.owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) and k.table_name = :t
                         and cc.owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) and cc.table_name = :t) pk on pk.column_name = c.column_name
           where c.owner = coalesce(:s, sys_context('USERENV','CURRENT_SCHEMA')) and c.table_name = :t order by c.column_id`, { s: ref.schema ?? null, t: ref.name });
        if (rows.length === 0) throw new DriverError("unknown", `Table not found: ${ref.name}`);
        return {
          name: ref.name, ...(ref.schema ? { schema: ref.schema } : {}), kind: "table",
          columns: rows.map((r) => ({ name: String(r.N), nativeType: String(r.T), nullable: r.NL === "Y", ...(r.D ? { default: String(r.D).trim() } : {}), primaryKey: Number(r.PK) > 0 })),
        };
      },
    };
}

class OracleConnection implements Connection {
  private state: { readOnly: boolean; inTx: boolean };
  constructor(private conn: oracledb.Connection, readonly serverInfo: Connection["serverInfo"], readOnly: boolean) { this.state = { readOnly, inTx: false }; }
  execute(req: ExecuteRequest, signal: AbortSignal) { return run(this.conn, this.state, req, signal); }
  quoteIdent = quoteIdent;
  private async rows(sql: string, binds: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
    const previous = this.conn.callTimeout;
    this.conn.callTimeout = INTROSPECTION_TIMEOUT_MS;
    try { return (await this.conn.execute(sql, binds as oracledb.BindParameters, { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows as Record<string, unknown>[]; }
    catch (e) { throw mapError(e); }
    finally { this.conn.callTimeout = previous; }
  }
  introspect(): IntrospectionApi { return introspection((sql, binds) => this.rows(sql, binds)); }
  async begin(): Promise<Transaction> {
    this.state.inTx = true;
    const end = () => { this.state.inTx = false; };
    return {
      execute: (req, signal) => run(this.conn, this.state, req, signal),
      commit: async () => { try { await this.conn.commit(); } finally { end(); } },
      rollback: async () => { try { await this.conn.rollback(); } finally { end(); } },
    };
  }
  async ping() { try { await this.conn.ping(); } catch (e) { throw mapError(e); } }
  async close() { await this.conn.close().catch(() => {}); }
}

const SAFE = /^[A-Za-z0-9_.$#-]+$/;
/** host:port/service, or a DESCRIPTION for a SID (the easy-connect form has no SID syntax). Values go into a descriptor, so only plain name characters are accepted. */
export function connectString(cfg: Record<string, unknown>): string {
  const host = String(cfg.host ?? ""), port = Number(cfg.port ?? 1521), service = cfg.service ? String(cfg.service) : "", sid = cfg.sid ? String(cfg.sid) : "";
  if (!service && !sid) throw new DriverError("syntax", "Oracle needs a service name or a SID.");
  if (service) return `${host}:${port}/${service}`;
  if (!SAFE.test(host) || !SAFE.test(sid)) throw new DriverError("syntax", "The host and SID may only contain letters, digits and . _ $ # -");
  return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=${port}))(CONNECT_DATA=(SID=${sid})))`;
}

export const oracleDriver: DriverPlugin = {
  ...meta,
  async connect(cfg) {
    // Older servers (before 12.1) and old password verifiers are out of reach of the Thin mode: the JDBC bridge reaches them.
    if (cfg.jdbc === true || process.env.RIZOMADB_ORACLE_FORCE_JDBC === "1") return connectJdbc(cfg);
    try { return await connectThin(cfg); }
    catch (e) {
      const legacy = e instanceof DriverError && /NJS-138|NJS-116/.test(String((e.cause as Error | undefined)?.message ?? e.message));
      if (legacy && jdbcAvailable()) return connectJdbc(cfg);
      throw e;
    }
  },
};

async function connectThin(cfg: Record<string, unknown>): Promise<Connection> {
    try {
      // Thin mode (pure JS): no Oracle Client installation required.
      const conn = await oracledb.getConnection({
        user: cfg.user as string, password: (cfg.password as string | undefined) ?? "",
        // expireTime: a probe every 2 minutes keeps an idle session from being dropped by a firewall or the listener.
        connectString: connectString(cfg), transportConnectTimeout: 20, expireTime: 2,
      });
      conn.callTimeout = BANNER_TIMEOUT_MS;
      await conn.execute(OUTPUT_ENABLE).catch(() => {});
      const v = await conn.execute("select banner_full b from v$version fetch first 1 rows only").catch(() => undefined);
      conn.callTimeout = 0;
      const banner = String((v?.rows as unknown[][] | undefined)?.[0]?.[0] ?? conn.oracleServerVersionString ?? "");
      return new OracleConnection(conn, { product: "Oracle Database", version: conn.oracleServerVersionString ?? banner }, !!cfg.readOnly);
    } catch (e) { throw mapError(e); }
}

export { quoteIdent };
