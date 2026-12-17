import mysql from "mysql2/promise";
import { randomBytes } from "node:crypto";
import { engineUp, runConformance } from "@rizomadb/driver-api/conformance";
import { describe, expect, it } from "vitest";
import { collect } from "@rizomadb/driver-api";
import { mysqlDriver } from "./index.js";

const port = Number(process.env.RZ_MYSQL_PORT ?? 33069);
const base = { host: "127.0.0.1", port, user: "root", password: "rizoma_test", ssl: false };

async function freshDb() {
  const name = `rz_${randomBytes(6).toString("hex")}`;
  const admin = await mysql.createConnection(base);
  await admin.query(`CREATE DATABASE ${name}`); await admin.end();
  return { ...base, database: name };
}

const enabled = await engineUp("127.0.0.1", Number(process.env.RZ_MYSQL_PORT ?? 33069));

runConformance({
  enabled,
  plugin: mysqlDriver, config: freshDb, manyRowsSql: "SELECT 1 FROM information_schema.columns a, information_schema.columns b LIMIT 200000", slowSql: "SELECT SLEEP(10)", paramSql: "SELECT ? AS a, ? AS b",
  badConfig: () => ({ ...base, password: "wrong" }),
});

describe("row estimate", () => {
  it.skipIf(!enabled)("reads information_schema.tables after ANALYZE", async () => {
    const c = await mysqlDriver.connect(await freshDb(), { log() {} });
    const run = (sql: string) => collect(c.execute({ sql }, new AbortController().signal));
    try {
      await run("CREATE TABLE est (id int primary key)");
      await run("INSERT INTO est VALUES (1), (2), (3)");
      await run("ANALYZE TABLE est");
      expect(await c.introspect().estimateRows!({ name: "est" })).toBe(3);
      expect(await c.introspect().estimateRows!({ name: "nope" })).toBeUndefined();
    } finally { await c.close(); }
  });
});
