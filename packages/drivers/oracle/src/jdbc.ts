import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DriverError, type ColumnInfo, type Connection, type ExecuteRequest, type IntrospectionApi, type ResultEvent, type Transaction, type Value } from "@rizomadb/driver-api";
import { quoteIdent } from "./meta.js";
import { OUTPUT_ENABLE, OUTPUT_READ, afterStatement, introspection, isReadOnlySafe, kindOf, mapError, normalize, outputText, typeLabel } from "./index.js";

/**
 * Compatibility mode for Oracle servers older than 12.1 (which node-oracledb's Thin mode refuses): a small Java process
 * runs Oracle's own JDBC Thin driver, shipped with the extension, so nothing else has to be installed except a Java
 * runtime (8 or later). One process per connection, spoken to in newline-delimited JSON.
 */

const INTROSPECTION_TIMEOUT_MS = 30_000, CONNECT_TIMEOUT_MS = 45_000;

/** Where the bridge and the driver jars are: set by the extension's worker, else next to this package's build. */
export function jdbcDir(): string {
  if (process.env.RIZOMADB_ORACLE_JDBC_DIR) return process.env.RIZOMADB_ORACLE_JDBC_DIR;
  try { return fileURLToPath(new URL("../dist/jdbc/", import.meta.url)); } catch { return ""; }
}
export const jdbcAvailable = () => { const d = jdbcDir(); return !!d && existsSync(join(d, "ojdbc8.jar")) && existsSync(join(d, "rizoma-oracle-bridge.jar")); };

/** The Java runtime to use: the one the user chose, JAVA_HOME, the macOS default, else `java` on the PATH. */
export function findJava(env: Record<string, string | undefined> = process.env): string {
  const exe = process.platform === "win32" ? "java.exe" : "java";
  if (env.RIZOMADB_JAVA) return env.RIZOMADB_JAVA;
  if (env.JAVA_HOME && existsSync(join(env.JAVA_HOME, "bin", exe))) return join(env.JAVA_HOME, "bin", exe);
  if (process.platform === "darwin") {
    const r = spawnSync("/usr/libexec/java_home", [], { encoding: "utf8", timeout: 5000 });
    const home = r.status === 0 ? r.stdout.trim() : "";
    if (home && existsSync(join(home, "bin", "java"))) return join(home, "bin", "java");
  }
  return exe;
}

/** The JDBC URL for the same settings the Thin mode uses (service name or SID). */
export function jdbcUrl(cfg: Record<string, unknown>): string {
  const host = String(cfg.host ?? ""), port = Number(cfg.port ?? 1521), service = cfg.service ? String(cfg.service) : "", sid = cfg.sid ? String(cfg.sid) : "";
  if (!service && !sid) throw new DriverError("syntax", "Oracle needs a service name or a SID.");
  if (!/^[A-Za-z0-9_.$#:[\]-]+$/.test(host) || !/^[A-Za-z0-9_.$#-]+$/.test(service || sid)) throw new DriverError("syntax", "The host and SID may only contain letters, digits and . _ $ # -");
  return service ? `jdbc:oracle:thin:@//${host}:${port}/${service}` : `jdbc:oracle:thin:@${host}:${port}:${sid}`;
}

/** Oracle before 12c has no FETCH FIRST: the statements RizomaDB writes use it last, so they are rewritten with ROWNUM. */
export function legacyLimit(sql: string): string {
  const m = /^([\s\S]*?)\s+fetch\s+(?:first|next)\s+(\d+)\s+rows?\s+only\s*;?\s*$/i.exec(sql);
  if (!m || /\boffset\b/i.test(m[1]!.slice(-40))) return sql;
  return `SELECT * FROM (${m[1]}) WHERE ROWNUM <= ${m[2]}`;
}

type Reply = Record<string, unknown> & { error?: { code: number; message: string } };
type Wire = string | number | boolean | null | { $d: number } | { $b: string } | { $n: string };

class Bridge {
  private proc: ChildProcessWithoutNullStreams;
  private next = 1;
  private waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();
  private buf = "";
  private stderr = "";
  private dead: Error | undefined;

  constructor(java: string) {
    const dir = jdbcDir();
    const cp = [join(dir, "rizoma-oracle-bridge.jar"), join(dir, "ojdbc8.jar")].join(delimiter);
    this.proc = spawn(java, ["-Xss2m", "-Dfile.encoding=UTF-8", "-cp", cp, "RizomaOracleBridge"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (d: string) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        let r: Reply; try { r = JSON.parse(line) as Reply; } catch { continue; }
        const w = this.waiting.get(Number(r.id)); if (!w) continue;
        this.waiting.delete(Number(r.id));
        if (r.error) w.reject(mapError({ errorNum: r.error.code || undefined, message: r.error.message }));
        else w.resolve(r);
      }
    });
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (d: string) => { this.stderr = (this.stderr + d).slice(-2000); });
    const fail = (e: Error) => { this.dead = e; for (const w of this.waiting.values()) w.reject(e); this.waiting.clear(); };
    this.proc.on("error", (e: NodeJS.ErrnoException) => fail(e.code === "ENOENT"
      ? new DriverError("connection", "This Oracle Database is older than 12.1, so RizomaDB connects through Java (JDBC), and no Java runtime was found. Install Java 8 or later, or set rizomadb.oracle.javaPath.")
      : new DriverError("connection", e.message)));
    this.proc.on("exit", (code) => fail(new DriverError("connection", `The Oracle compatibility process ended (exit ${code ?? "?"})${this.stderr ? `: ${this.stderr.trim().split("\n").pop()}` : ""}`)));
  }

  request(msg: Record<string, unknown>, timeoutMs = 0): Promise<Reply> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.next++;
    return new Promise<Reply>((resolve, reject) => {
      let t: NodeJS.Timeout | undefined;
      const done = <T>(f: (x: T) => void) => (x: T) => { if (t) clearTimeout(t); f(x); };
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      if (timeoutMs > 0) { t = setTimeout(() => { this.cancel(); }, timeoutMs); t.unref?.(); }
      this.proc.stdin.write(`${JSON.stringify({ ...msg, id })}\n`);
    });
  }
  cancel() { if (!this.dead) this.proc.stdin.write(`${JSON.stringify({ op: "cancel" })}\n`); }
  kill() { try { this.proc.stdin.end(); } catch { /* already gone */ } setTimeout(() => this.proc.kill(), 2000).unref?.(); }
}

const toWire = (v: Value): Wire => {
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return { $n: v.toString() };
  if (v instanceof Date) return { $d: v.getTime() };
  if (v instanceof Uint8Array) return { $b: Buffer.from(v).toString("base64") };
  if (typeof v === "object" && "json" in (v as object)) return JSON.stringify((v as { json: unknown }).json);
  return String(v);
};
const fromWire = (v: unknown, type: string): Value => {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") {
    const o = v as { $d?: number; $b?: string };
    if (o.$d !== undefined) return new Date(o.$d);
    if (o.$b !== undefined) return new Uint8Array(Buffer.from(o.$b, "base64"));
  }
  return normalize(v, type === "NUMBER" || type === "INTEGER" ? "NUMBER" : type);
};

type JdbcCol = { name: string; type: string; precision: number; scale: number; size?: number };
const columnOf = (c: JdbcCol): ColumnInfo => {
  const t = c.type.toUpperCase();
  // JDBC reports a CHAR column's length as its precision, and a RAW column's as its display size.
  const byteSize = t === "RAW" ? c.size : /CHAR/.test(t) ? c.precision : undefined;
  const label = typeLabel({ ...(byteSize ? { byteSize } : {}), precision: c.precision, scale: c.scale }, t);
  return { name: c.name, nativeType: label, kind: kindOf(t) };
};

class JdbcConnection implements Connection {
  private state = { inTx: false };
  constructor(private b: Bridge, readonly serverInfo: Connection["serverInfo"], private readOnly: boolean, private legacy: boolean) {}
  quoteIdent = quoteIdent;

  execute(req: ExecuteRequest, signal: AbortSignal): AsyncIterable<ResultEvent> { return this.run(req, signal); }

  private async *run(req: ExecuteRequest, signal: AbortSignal): AsyncGenerator<ResultEvent> {
    if (signal.aborted) throw new DriverError("cancelled", "Query cancelled");
    if (this.readOnly && !isReadOnlySafe(req.sql)) throw new DriverError("permission", "Connection is read-only: statement rejected");
    const t0 = performance.now();
    let sql = req.sql.replace(/;\s*$/, (m) => (/\bend\s*;?\s*$/i.test(req.sql) ? m : ""));
    if (this.legacy) sql = legacyLimit(sql);
    const batch = Math.min(req.batchSize ?? 500, 1000), max = req.maxRows ?? Infinity;
    const onAbort = () => this.b.cancel();
    signal.addEventListener("abort", onAbort, { once: true });
    let open = false;
    try {
      const head = await this.b.request({ op: "exec", sql, params: (req.params ?? []).map(toWire), batch });
      if (head.done) {
        for (const m of await afterStatement(sql, () => this.output(), (q, b) => this.rows(q, b))) yield m;
        yield { type: "done", rowCount: 0, affectedRows: Number(head.affected ?? 0), durationMs: performance.now() - t0 };
        return;
      }
      open = true;
      const raw = head.columns as JdbcCol[];
      const types = raw.map((c) => c.type.toUpperCase());
      yield { type: "columns", columns: raw.map(columnOf) };
      let n = 0, more = true;
      while (more && n < max) {
        if (signal.aborted) throw new DriverError("cancelled", "Query cancelled");
        const r = await this.b.request({ op: "fetch", batch: Math.min(batch, max - n) });
        more = Boolean(r.more); if (!more) open = false;
        const rows = (r.rows as unknown[][]).map((row) => row.map((v, i) => fromWire(v, types[i] ?? "")));
        n += rows.length;
        if (rows.length) yield { type: "rows", rows };
      }
      yield { type: "done", rowCount: n, durationMs: performance.now() - t0 };
    } catch (e) {
      if (signal.aborted) throw new DriverError("cancelled", "Query cancelled", { cause: e });
      // What a failing block printed before it raised is often the clue to why it failed.
      if (!open) { const text = await this.output(); if (text) yield { type: "message", text }; }
      throw e;
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (open) await this.b.request({ op: "closeCursor" }).catch(() => {});
    }
  }

  /** Pending DBMS_OUTPUT of the session, read in one round trip. */
  private async output(): Promise<string> {
    try {
      const r = await this.b.request({ op: "call", sql: OUTPUT_READ, outs: ["clob", "number"] }, INTROSPECTION_TIMEOUT_MS);
      const [text, lines] = (r.values as unknown[] | undefined) ?? [];
      return outputText(text == null ? null : String(text), Number(lines ?? 0));
    } catch { return ""; }
  }

  private async rows(sql: string, binds: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
    const named = Object.fromEntries(Object.entries(binds).map(([k, v]) => [k, toWire((v ?? null) as Value)]));
    const head = await this.b.request({ op: "exec", sql, named, batch: 1000 }, INTROSPECTION_TIMEOUT_MS);
    if (head.done) return [];
    const cols = (head.columns as JdbcCol[]);
    const out: Record<string, unknown>[] = [];
    for (let more = true; more;) {
      const r = await this.b.request({ op: "fetch", batch: 1000 }, INTROSPECTION_TIMEOUT_MS);
      more = Boolean(r.more);
      for (const row of r.rows as unknown[][]) out.push(Object.fromEntries(cols.map((c, i) => [c.name.toUpperCase(), fromWire(row[i], c.type.toUpperCase())])));
    }
    return out;
  }
  introspect(): IntrospectionApi { return introspection((sql, binds) => this.rows(sql, binds), this.legacy); }

  async begin(): Promise<Transaction> {
    await this.b.request({ op: "autoCommit", value: false });
    this.state.inTx = true;
    const end = async () => { this.state.inTx = false; await this.b.request({ op: "autoCommit", value: true }).catch(() => {}); };
    return {
      execute: (req, signal) => this.run(req, signal),
      commit: async () => { try { await this.b.request({ op: "commit" }); } finally { await end(); } },
      rollback: async () => { try { await this.b.request({ op: "rollback" }); } finally { await end(); } },
    };
  }
  async ping() { await this.rows("select 1 x from dual"); }
  async close() { await this.b.request({ op: "close" }, 5000).catch(() => {}); this.b.kill(); }
}

/** Opens a connection through the JDBC bridge. */
export async function connectJdbc(cfg: Record<string, unknown>): Promise<Connection> {
  const b = new Bridge(findJava());
  try {
    const r = await new Promise<Reply>((resolve, reject) => {
      const t = setTimeout(() => reject(new DriverError("connection", "Oracle did not answer in time.")), CONNECT_TIMEOUT_MS); t.unref?.();
      b.request({ op: "connect", url: jdbcUrl(cfg), user: String(cfg.user ?? ""), password: String(cfg.password ?? "") }).then((x) => { clearTimeout(t); resolve(x); }, (e: unknown) => { clearTimeout(t); reject(e as Error); });
    });
    await b.request({ op: "exec", sql: OUTPUT_ENABLE }).catch(() => {});
    const major = Number(r.major ?? 0);
    const version = /\d+(\.\d+)+/.exec(String(r.version ?? ""))?.[0] ?? String(r.version ?? "");
    return new JdbcConnection(b, { product: "Oracle Database", version: `${version} (JDBC)` }, !!cfg.readOnly, major > 0 && major < 12);
  } catch (e) { b.kill(); throw e instanceof DriverError ? e : mapError(e); }
}

