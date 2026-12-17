import { describe, expect, it } from "vitest";
import oracledb from "oracledb";
import { randomBytes } from "node:crypto";
import { collect } from "@rizomadb/driver-api";
import { engineUp, runConformance } from "@rizomadb/driver-api/conformance";
import { connectString, oracleDriver } from "./index.js";

const base = { host: "127.0.0.1", port: Number(process.env.RZ_ORACLE_PORT ?? 15219), service: "FREEPDB1", password: "rizoma_test" };

/** Each run gets a fresh user (= schema) so tests are independent. */
async function freshUser() {
  const user = `RZ_${randomBytes(4).toString("hex").toUpperCase()}`;
  const admin = await oracledb.getConnection({ user: "system", password: base.password, connectString: `${base.host}:${base.port}/${base.service}` });
  await admin.execute(`CREATE USER ${user} IDENTIFIED BY "rizoma_test" QUOTA UNLIMITED ON USERS`);
  await admin.execute(`GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW TO ${user}`);
  await admin.close();
  return { ...base, user };
}

const enabled = await engineUp("127.0.0.1", Number(process.env.RZ_ORACLE_PORT ?? 15219));

runConformance({
  enabled,
  plugin: oracleDriver, config: freshUser,
  // DBMS_SESSION.SLEEP is not interruptible by break(); a CPU-bound query is (documented limitation).
  manyRowsSql: "SELECT LEVEL FROM dual CONNECT BY LEVEL <= 200000", slowSql: "SELECT COUNT(*) FROM dual CONNECT BY LEVEL <= 2000000000", paramSql: "SELECT :1 AS a, :2 AS b FROM dual",
  bigintSql: "SELECT 9223372036854775807 AS big FROM dual",
  createTableSql: "CREATE TABLE conf_t (id NUMBER PRIMARY KEY, name VARCHAR2(100) NOT NULL)",
  badConfig: () => ({ ...base, user: "system", password: "wrong" }),
});

describe("connecting by SID", () => {
  it("builds the descriptor and refuses unsafe names", () => {
    expect(connectString({ host: "h", port: 1521, service: "svc" })).toBe("h:1521/svc");
    expect(connectString({ host: "db.example.com", sid: "XE" })).toBe("(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db.example.com)(PORT=1521))(CONNECT_DATA=(SID=XE)))");
    expect(() => connectString({ host: "h" })).toThrow(/service name or a SID/);
    expect(() => connectString({ host: "h", sid: "X)(EVIL=1" })).toThrow(/may only contain/);
    expect(() => connectString({ host: "h)(ADDRESS=x", sid: "XE" })).toThrow(/may only contain/);
  });
  it.skipIf(!enabled)("connects to a real server by SID (the CDB root, SID FREE)", async () => {
    const c = await oracleDriver.connect({ host: base.host, port: base.port, sid: "FREE", user: "system", password: base.password }, { log() {} });
    try { expect(c.serverInfo.product).toBe("Oracle Database"); await c.ping(); } finally { await c.close(); }
  });
});

describe("large objects", () => {
  it.skipIf(!enabled)("returns CLOB as text and BLOB as bytes, not as stream objects", async () => {
    const c = await oracleDriver.connect(await freshUser(), { log() {} });
    const run = (sql: string) => collect(c.execute({ sql }, new AbortController().signal));
    try {
      await run("CREATE TABLE lobs (id NUMBER PRIMARY KEY, c CLOB, n NCLOB, b BLOB)");
      await run("INSERT INTO lobs VALUES (1, 'some text', N'ñandú', HEXTORAW('0A0B'))");
      const r = await run("SELECT c, n, b FROM lobs");
      expect(r.rows[0]!.slice(0, 2)).toEqual(["some text", "ñandú"]);
      expect([...(r.rows[0]![2] as Uint8Array)]).toEqual([10, 11]);
    } finally { await c.close(); }
  });
});
