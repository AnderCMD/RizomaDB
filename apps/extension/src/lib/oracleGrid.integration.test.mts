import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { collect, type Connection } from "@rizomadb/driver-api";
import { engineUp } from "@rizomadb/driver-api/conformance";
import { oracleDriver } from "@rizomadb/driver-oracle";
import { buildTableQuery, columnCondition, countQuery, withRowid } from "./tableQuery.js";

/**
 * The statements the grid writes for Oracle (column filters with operators, ROWID for tables without a key, the row count),
 * run on a current server (Thin mode) and on Oracle 11g (the JDBC compatibility mode, where FETCH FIRST is rewritten).
 */
const servers = [
  { name: "Oracle 23 (Thin)", engine: "oracle", port: Number(process.env.RZ_ORACLE_PORT ?? 15219), at: { service: "FREEPDB1" } },
  { name: "Oracle 11g (JDBC)", engine: "oracle11", port: Number(process.env.RZ_ORACLE11_PORT ?? 15211), at: { sid: "XE" } },
];
const run = async (c: Connection, sql: string) => collect(c.execute({ sql }, new AbortController().signal));

for (const s of servers) {
  const up = await engineUp("127.0.0.1", s.port, s.engine);
  describe.skipIf(!up)(`grid statements on ${s.name}`, () => {
    it("filters with operators, edits by ROWID and counts rows", async () => {
      const base = { host: "127.0.0.1", port: s.port, ...s.at, password: "rizoma_test" };
      const admin = await oracleDriver.connect({ ...base, user: "system" }, { log() {} });
      const user = `RZ_${randomBytes(4).toString("hex").toUpperCase()}`;
      await run(admin, `CREATE USER ${user} IDENTIFIED BY "rizoma_test" DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS`);
      await run(admin, `GRANT CREATE SESSION, CREATE TABLE TO ${user}`);
      await admin.close();
      const c = await oracleDriver.connect({ ...base, user }, { log() {} });
      try {
        await run(c, "CREATE TABLE t (n NUMBER(10), s VARCHAR2(10), d DATE, big CLOB)");
        await run(c, "INSERT INTO t VALUES (5, 'abc', DATE '2024-01-15', 'hello world')");
        await run(c, "INSERT INTO t VALUES (15, 'xyz', DATE '2024-06-01', NULL)");
        await run(c, "INSERT INTO t VALUES (15, 'xyz', DATE '2024-06-01', NULL)");
        await run(c, "INSERT INTO t VALUES (NULL, NULL, NULL, NULL)");
        const where = (col: string, type: string, text: string) => columnCondition("oracle", `"${col}"`, type, text);
        const count = async (w: string) => Number((await run(c, `SELECT COUNT(*) FROM "T" WHERE ${w}`)).rows[0]![0]);
        expect(await count(where("N", "NUMBER(10)", ">= 10"))).toBe(2);
        expect(await count(where("N", "NUMBER(10)", "1..9"))).toBe(1);
        expect(await count(where("S", "VARCHAR2(10)", "=xyz"))).toBe(2);
        expect(await count(where("S", "VARCHAR2(10)", "BC"))).toBe(1);
        expect(await count(where("D", "DATE", ">2024-02-01"))).toBe(2);
        expect(await count(where("D", "DATE", "2024-01-01..2024-01-31 23:59"))).toBe(1);
        expect(await count(where("BIG", "CLOB", "world"))).toBe(1);
        expect(await count(where("N", "NUMBER(10)", "null"))).toBe(1);
        expect(await count(where("S", "VARCHAR2(10)", "!null"))).toBe(3);
        // A filtered table opened by ROWID, then a user's SELECT * with the address added.
        const opened = await run(c, buildTableQuery({ driver: "oracle", quoted: '"T"', name: "T", where: where("N", "NUMBER(10)", "=15"), order: '"N"', limit: 10, rowid: true }));
        expect(opened.columns.map((x) => x.name)).toEqual(["ROWID", "N", "S", "D", "BIG"]);
        expect(new Set(opened.rows.map((r) => r[0])).size).toBe(2);
        const typed = await run(c, withRowid('SELECT * FROM t x WHERE x.s IS NOT NULL ORDER BY x.n'));
        expect(typed.rows).toHaveLength(3);
        // The row count of a user's query reads it as a subquery.
        expect((await run(c, countQuery("oracle", { base: "SELECT * FROM t WHERE n > 1", where: "N < 10" }))).rows[0]![0]).toBe(1);
        expect((await run(c, countQuery("oracle", { quoted: "\"T\"", where: "" }))).rows[0]![0]).toBe(4);
      } finally { await c.close(); }
    });
  });
}
