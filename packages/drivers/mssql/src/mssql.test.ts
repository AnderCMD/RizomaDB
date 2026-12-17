import { Connection, Request } from "tedious";
import { randomBytes } from "node:crypto";
import { engineUp, runConformance } from "@rizomadb/driver-api/conformance";
import { describe, expect, it } from "vitest";
import { collect } from "@rizomadb/driver-api";
import { mssqlDriver } from "./index.js";

const base = { host: "127.0.0.1", port: Number(process.env.RZ_MSSQL_PORT ?? 14339), user: "sa", password: "Rizoma_test1", ssl: true, sslVerify: false };

async function freshDb() {
  const name = `rz_${randomBytes(6).toString("hex")}`;
  await new Promise<void>((res, rej) => {
    const c = new Connection({ server: base.host, authentication: { type: "default", options: { userName: base.user, password: base.password } }, options: { port: base.port, encrypt: true, trustServerCertificate: true } });
    c.connect((e) => { if (e) return rej(e); c.execSql(new Request(`CREATE DATABASE ${name}`, (e2) => { c.close(); if (e2) rej(e2); else res(); })); });
  });
  return { ...base, database: name };
}

const enabled = await engineUp("127.0.0.1", Number(process.env.RZ_MSSQL_PORT ?? 14339));

runConformance({
  enabled,
  plugin: mssqlDriver, config: freshDb, manyRowsSql: "SELECT TOP 200000 1 AS x FROM sys.all_columns a CROSS JOIN sys.all_columns b", slowSql: "WAITFOR DELAY '00:00:10'", bigintSql: "SELECT CAST(9223372036854775807 AS BIGINT) AS big", paramSql: "SELECT @p1 AS a, @p2 AS b",
  badConfig: () => ({ ...base, password: "wrong" }),
});

describe("row estimate", () => {
  it.skipIf(!enabled)("reads the row count kept in sys.partitions", async () => {
    const c = await mssqlDriver.connect(await freshDb(), { log() {} });
    const run = (sql: string) => collect(c.execute({ sql }, new AbortController().signal));
    try {
      await run("CREATE TABLE est (id int primary key)");
      await run("INSERT INTO est VALUES (1), (2), (3)");
      expect(await c.introspect().estimateRows!({ name: "est" })).toBe(3);
      expect(await c.introspect().estimateRows!({ schema: "dbo", name: "nope" })).toBeUndefined();
    } finally { await c.close(); }
  });
});
