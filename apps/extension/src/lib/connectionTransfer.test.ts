import { describe, it, expect } from "vitest";
import type { ConnectionProfile } from "@rizomadb/core";
import { countDuplicates, detectFormat, parsePlain, planImport, toPlain, TransferError, withoutSecretValues } from "./connectionTransfer.js";
import { seal } from "./encryptedCatalog.js";
import { loadCatalog } from "./catalog.js";

const prof = (id: string, name: string, host = "db.internal", extra: Partial<ConnectionProfile> = {}): ConnectionProfile =>
  ({ id, name, driver: "postgres", environment: "dev", readOnly: false, options: { host, port: 5432, user: "app" }, secretKeys: ["password"], tags: [], ...extra });
const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as TransferError).code; } return "none"; };
let n = 0;
const opts = { isShared: (id: string) => id === "shared", newId: () => `new-${++n}`, copyName: (s: string) => `${s} (copy)` };

describe("connection transfer", () => {
  it("round-trips a plain export, which is also a valid shared catalog", async () => {
    const list = [prof("a", "Orders"), prof("b", "Cache", "localhost")];
    const text = toPlain(list);
    expect(detectFormat(text)).toBe("plain");
    expect(parsePlain(text)).toEqual(list);
    const r = await loadCatalog([{ source: "project", path: "x" }], async () => text);
    expect(r.errors).toEqual([]); expect(r.connections.map((c) => c.id)).toEqual(["a", "b"]);
  });
  it("tells sealed, plain and foreign files apart", () => {
    expect(detectFormat(seal([prof("a", "Orders")], "correct horse"))).toBe("sealed");
    expect(detectFormat("{nope")).toBeUndefined();
    expect(detectFormat(JSON.stringify({ format: "rizomadb-settings", version: 1, settings: {} }))).toBeUndefined();
    expect(detectFormat("[]")).toBeUndefined();
    expect(code(() => parsePlain("{}"))).toBe("not-connections");
    expect(code(() => parsePlain(JSON.stringify({ version: 1, connections: [{ id: "x" }] })))).toBe("invalid");
  });
  it("never writes or imports a secret value held in plain text", () => {
    const leaky = prof("a", "Orders", "db", { options: { host: "db", password: "hunter2", url: "postgres://u:hunter2@db/x" }, secretKeys: [] });
    expect(toPlain([leaky])).not.toContain("hunter2");
    const clean = withoutSecretValues(leaky);
    expect(clean.options).toEqual({ host: "db" });
    expect(clean.secretKeys.sort()).toEqual(["password", "url"]);
    const plan = planImport([leaky], [], "skip", opts);
    expect(JSON.stringify(plan)).not.toContain("hunter2"); expect(plan.secretsDropped).toBe(1);
  });
  it("adds new connections and skips duplicates by id or by name, engine and host", () => {
    const existing = [prof("a", "Orders"), prof("b", "Cache", "localhost")];
    const incoming = [prof("a", "Orders v2"), prof("z", "Cache", "localhost"), prof("c", "Reports"), prof("c", "Reports again")];
    expect(countDuplicates(incoming, existing)).toBe(2);
    const plan = planImport(incoming, existing, "skip", opts);
    expect(plan.add.map((p) => p.id)).toEqual(["c"]);
    expect(plan.skipped).toBe(3);
  });
  it("replaces in place under the saved id, but never a shared connection", () => {
    const existing = [prof("a", "Orders"), prof("shared", "Team DB")];
    const plan = planImport([prof("other-id", "Orders", "db.internal", { environment: "qa" }), prof("shared", "Team DB")], existing, "replace", opts);
    expect(plan.replace).toEqual([{ ...prof("other-id", "Orders", "db.internal", { environment: "qa" }), id: "a", sourceId: "other-id" }]);
    expect(plan.add).toEqual([]); expect(plan.skipped).toBe(1);
  });
  it("imports duplicates as copies with a fresh id and a free name", () => {
    const existing = [prof("a", "Orders"), prof("x", "Orders (copy)")];
    const plan = planImport([prof("a", "Orders")], existing, "copy", opts);
    expect(plan.add).toHaveLength(1);
    expect(plan.add[0]!.id).not.toBe("a");
    expect(plan.add[0]!.name).toBe("Orders (copy) 2");
    expect(plan.add[0]!.sourceId).toBe("a");
  });
});
