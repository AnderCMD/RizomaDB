import { SchemaIndex } from "@rizomadb/sql";
import type { ForeignKey, IntrospectionApi, SynonymInfo, TableInfo } from "@rizomadb/driver-api";
import type { ConnectionManager } from "./connections.js";

/** Above this many tables in a schema, completion uses table names only. */
const BIG_SCHEMA_TABLES = 1500;
const MAX_NAMES_ONLY = 5000;
/** Reading the schema is a convenience (completion, diagnostics): it gets this long, and after a failure it is not retried for a while, so a slow dictionary is not re-queried on every keystroke. */
export const LOAD_TIMEOUT_MS = 60_000, RETRY_AFTER_FAILURE_MS = 120_000;
const IDLE_POLL_MS = 50;

type Step = <T>(work: () => Promise<T>) => Promise<T>;
interface Parts { all: string[] | undefined; tables: TableInfo[]; fks: ForeignKey[]; synonyms: SynonymInfo[]; loaded: Set<string>; truncated: Set<string>; partial: boolean }

/** Lazily loaded, invalidatable schema snapshots per connection (feeds completion and diagnostics). */
export class SchemaCache {
  private cache = new Map<string, Promise<SchemaIndex>>();
  private ready = new Map<string, SchemaIndex>();
  private failedAt = new Map<string, number>();
  /** What was read per connection, so a schema can be added later without reading the others again. */
  private parts = new Map<string, Parts>();
  private extra = new Map<string, Promise<void>>();
  constructor(private mgr: ConnectionManager, private maxSchemas = 25) {}

  /** Synchronous peek for latency-sensitive callers (diagnostics): never triggers I/O. */
  peek(id: string): SchemaIndex | undefined { return this.ready.get(id); }

  get(id: string): Promise<SchemaIndex> {
    let p = this.cache.get(id);
    if (!p) {
      const failed = this.failedAt.get(id);
      if (failed !== undefined && Date.now() - failed < RETRY_AFTER_FAILURE_MS) return Promise.reject(new Error("The schema could not be read recently; not trying again yet."));
      p = this.load(id).then((idx) => { this.failedAt.delete(id); this.ready.set(id, idx); return idx; }, (e) => { this.cache.delete(id); this.parts.delete(id); this.failedAt.set(id, Date.now()); throw e; });
      this.cache.set(id, p);
    }
    return p;
  }

  /**
   * The index with these schemas read too. Only some schemas are read up front on a big server, so typing `OTHER.`
   * reads OTHER then (once): completion and diagnostics then know its tables like the others'.
   */
  async ensure(id: string, wanted: readonly string[]): Promise<SchemaIndex> {
    let idx = await this.get(id);
    const parts = this.parts.get(id);
    if (!parts?.all) return idx;
    const byLc = new Map(parts.all.map((s) => [s.toLowerCase(), s]));
    for (const w of wanted) {
      const name = byLc.get(w.toLowerCase());
      if (!name || parts.loaded.has(name) || parts.truncated.has(name)) continue;
      const key = `${id}\u0000${name}`;
      let job = this.extra.get(key);
      if (!job) {
        job = (async () => {
          const { step } = this.budget(id);
          const conn = await this.mgr.connect(id);
          await this.readSchema(parts, conn.introspect(), name, step);
          if (this.parts.get(id) !== parts) return;   // invalidated meanwhile
          const fresh = this.build(parts);
          this.ready.set(id, fresh); this.cache.set(id, Promise.resolve(fresh));
        })().finally(() => this.extra.delete(key));
        this.extra.set(key, job);
      }
      await job;
      idx = this.ready.get(id) ?? idx;
    }
    return idx;
  }

  invalidate(id?: string) {
    if (id) { this.cache.delete(id); this.ready.delete(id); this.failedAt.delete(id); this.parts.delete(id); } else { this.cache.clear(); this.ready.clear(); this.failedAt.clear(); this.parts.clear(); }
  }

  /** Which schemas feed completion. A server with hundreds of them (Oracle) would load for minutes, so only the user's own plus a few. */
  private pick(all: string[], profile: { options: Record<string, unknown> } | undefined): string[] {
    const mine = String(profile?.options["user"] ?? profile?.options["database"] ?? "").toLowerCase();
    const first = all.filter((s) => s.toLowerCase() === mine);
    const rest = all.filter((s) => s.toLowerCase() !== mine);
    return [...first, ...rest].slice(0, all.length > 50 ? Math.min(5, this.maxSchemas) : this.maxSchemas);
  }

  /**
   * The schema is read over the same connection as the user's statements, which an engine runs one at a time. So each
   * dictionary query waits while a statement of the user runs, and the reading is split into small steps: a statement
   * started meanwhile queues behind one step at most, not behind the whole schema. The time limit counts the
   * dictionary's own work, never that wait.
   */
  private budget(id: string) {
    let budget = LOAD_TIMEOUT_MS;
    const step: Step = async (work) => {
      await this.idle(id);
      const t0 = Date.now();
      try { return await withTimeout(work(), budget, "Reading the schema took too long"); } finally { budget -= Date.now() - t0; }
    };
    return { step, left: () => budget };
  }

  private async load(id: string): Promise<SchemaIndex> {
    const { step } = this.budget(id);
    const conn = await this.mgr.connect(id);
    const api = conn.introspect();
    const driver = await this.mgr.loadDriver(this.mgr.get(id)!.driver);
    const all = driver.capabilities.schemas ? await step(() => api.listSchemas()) : undefined;
    // Oracle resolves a bare name through synonyms too, and public ones are read only in part: such a name is never reported as missing.
    const parts: Parts = { all, tables: [], fks: [], synonyms: [], loaded: new Set(), truncated: new Set(), partial: this.mgr.get(id)?.driver === "oracle" };
    this.parts.set(id, parts);
    const schemas = all ? this.pick(all, this.mgr.get(id)) : [undefined];
    if (all && schemas.length < all.length) parts.partial = true;
    for (const s of schemas) await this.readSchema(parts, api, s, step);
    return this.build(parts);
  }

  private async readSchema(parts: Parts, api: IntrospectionApi, s: string | undefined, step: Step) {
    // Names first: a schema with thousands of tables is not worth reading every column of (the answer alone can freeze the host), so completion gets table names only.
    const names = await step(() => api.listTables(s));
    const big = names.length > BIG_SCHEMA_TABLES;
    if (api.describeSchema && !big) {
      const t = await step(() => api.describeSchema!(s));
      parts.tables.push(...t.map((x) => ({ ...x, ...(s ? { schema: s } : {}) })));
    } else {
      for (const t of names.slice(0, MAX_NAMES_ONLY)) parts.tables.push({ ...t, ...(s ? { schema: s } : {}) });
      if (names.length > MAX_NAMES_ONLY) { parts.partial = true; if (s) parts.truncated.add(s); }
    }
    const optional = <T>(work: () => Promise<T[]>) => step(work).catch((): T[] => []);
    if (api.foreignKeys && !big) parts.fks.push(...await optional(() => api.foreignKeys!(s)));
    if (api.synonyms) parts.synonyms.push(...await optional(() => api.synonyms!(s)));
    if (s) parts.loaded.add(s);
  }

  /** A synonym completes like the table it names: with its columns when that table was read. */
  private build(parts: Parts): SchemaIndex {
    const lc = (x?: string) => (x ?? "").toLowerCase();
    const byName = new Map(parts.tables.map((t) => [`${lc(t.schema)}.${lc(t.name)}`, t]));
    const seen = new Set<string>();
    const aliases: TableInfo[] = [];
    for (const y of parts.synonyms) {
      const key = `${lc(y.schema)}.${lc(y.name)}`;
      if (seen.has(key) || byName.has(key)) continue;
      seen.add(key);
      const target = byName.get(`${lc(y.target.schema)}.${lc(y.target.name)}`);
      // Public synonyms are reached by their bare name: no schema.
      aliases.push({ ...(y.schema && y.schema !== "PUBLIC" ? { schema: y.schema } : {}), name: y.name, kind: target?.kind ?? "table", ...(target?.columns ? { columns: target.columns } : {}) });
    }
    const loaded = [...parts.loaded].filter((s) => !parts.truncated.has(s));
    return new SchemaIndex([...parts.tables, ...aliases], parts.fks, { ...(parts.all ? { loadedSchemas: loaded, allSchemas: parts.all } : {}), partial: parts.partial });
  }

  private async idle(id: string) {
    while (this.mgr.isBusy?.(id)) await new Promise<void>((r) => { const t = setTimeout(r, IDLE_POLL_MS); t.unref?.(); });
  }
}

export const DIALECT_OF: Record<string, "postgres" | "mysql" | "sqlite" | "mssql" | "oracle"> = {
  postgres: "postgres", mysql: "mysql", sqlite: "sqlite", mssql: "mssql", oracle: "oracle",
};

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    work.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
