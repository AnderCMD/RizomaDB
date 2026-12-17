import { describe, it, expect } from "vitest";
import { complete } from "@rizomadb/sql";
import { SchemaCache } from "./schemaCache.js";

/** An Oracle-like server with 60 schemas: only a few are read at first. */
const SCHEMAS = ["APP", ...Array.from({ length: 59 }, (_, i) => `S${String(i).padStart(2, "0")}`)];
const mgr = (reads: string[]) => ({
  isBusy: () => false,
  connect: async () => ({ introspect: () => ({
    listSchemas: async () => SCHEMAS,
    listTables: async (s: string) => { reads.push(s); return [{ name: `${s}_T`, kind: "table" as const }]; },
    describeSchema: async (s: string) => [{ name: `${s}_T`, kind: "table" as const, columns: [{ name: "ID", nativeType: "NUMBER", nullable: false, primaryKey: true }] }],
    foreignKeys: async () => [],
    synonyms: async (s: string) => s === "APP"
      ? [{ schema: "APP", name: "ALIAS_T", target: { schema: "APP", name: "APP_T" } }, { schema: "PUBLIC", name: "PUB_T", target: { schema: "S50", name: "S50_T" } }]
      : [],
  }) }),
  loadDriver: async () => ({ capabilities: { schemas: true } }),
  get: () => ({ id: "c", driver: "oracle", options: { user: "app" } }),
}) as never;

describe("schema cache: schemas read on demand and synonyms", () => {
  it("reads a schema the first time it is typed as a qualifier, once", async () => {
    const reads: string[] = [];
    const cache = new SchemaCache(mgr(reads));
    const first = await cache.get("c");
    expect(reads).not.toContain("S42");
    expect(first.covers("S42")).toBe(false);
    expect(first.schemas()).toContain("S42");
    const sql = "SELECT * FROM S42.";
    const idx = await cache.ensure("c", ["s42"]);
    expect(idx.covers("S42")).toBe(true);
    expect(complete(sql, sql.length, idx, "oracle").items.map((i) => i.label)).toContain("S42_T");
    await cache.ensure("c", ["S42"]);
    expect(reads.filter((r) => r === "S42")).toHaveLength(1);
    expect(await cache.ensure("c", ["NOT_A_SCHEMA"])).toBe(idx);
  });
  it("completes synonyms like their tables, public ones by bare name", async () => {
    const cache = new SchemaCache(mgr([]));
    const idx = await cache.get("c");
    expect(idx.find("ALIAS_T", "APP")?.columns.map((c) => c.name)).toEqual(["ID"]);
    expect(idx.find("PUB_T")).toMatchObject({ name: "PUB_T", columns: [] });
    expect(idx.find("PUB_T")?.schema).toBeUndefined();
  });
  it("forgets what was added when invalidated", async () => {
    const reads: string[] = [];
    const cache = new SchemaCache(mgr(reads));
    await cache.ensure("c", ["S42"]);
    cache.invalidate("c");
    expect((await cache.get("c")).covers("S42")).toBe(false);
  });
});
