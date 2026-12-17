import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { collect, type DriverPlugin } from "@rizomadb/driver-api";
import { engineUp, runConformance } from "@rizomadb/driver-api/conformance";
import { oracleDriver } from "./index.js";
import { jdbcAvailable, jdbcUrl, legacyLimit } from "./jdbc.js";

describe("JDBC compatibility helpers", () => {
  it("writes the JDBC URL for a service name or a SID and refuses unsafe names", () => {
    expect(jdbcUrl({ host: "db", port: 1521, service: "ORCL" })).toBe("jdbc:oracle:thin:@//db:1521/ORCL");
    expect(jdbcUrl({ host: "db", sid: "XE" })).toBe("jdbc:oracle:thin:@db:1521:XE");
    expect(() => jdbcUrl({ host: "db" })).toThrow(/service name or a SID/);
    expect(() => jdbcUrl({ host: "db", sid: "X)(EVIL" })).toThrow(/may only contain/);
  });
  it("rewrites FETCH FIRST as ROWNUM for servers before 12c", () => {
    expect(legacyLimit('SELECT * FROM "T" WHERE a = 1 ORDER BY b FETCH FIRST 200 ROWS ONLY')).toBe('SELECT * FROM (SELECT * FROM "T" WHERE a = 1 ORDER BY b) WHERE ROWNUM <= 200');
    expect(legacyLimit("SELECT 1 FROM dual")).toBe("SELECT 1 FROM dual");
    expect(legacyLimit("SELECT * FROM t OFFSET 5 ROWS FETCH NEXT 10 ROWS ONLY")).toBe("SELECT * FROM t OFFSET 5 ROWS FETCH NEXT 10 ROWS ONLY");
  });
});

const viaJdbc: DriverPlugin = { ...oracleDriver, connect: (cfg, ctx) => oracleDriver.connect({ ...cfg, jdbc: true }, ctx) };
const conformance = (port: number, service: Record<string, string>, plugin: DriverPlugin, quota: string) => {
  const base = { host: "127.0.0.1", port, ...service, password: "rizoma_test" };
  return {
    base,
    freshUser: async () => {
      const user = `RZ_${randomBytes(4).toString("hex").toUpperCase()}`;
      const admin = await viaJdbc.connect({ ...base, user: "system" }, { log() {} });
      const run = (sql: string) => collect(admin.execute({ sql }, new AbortController().signal));
      await run(`CREATE USER ${user} IDENTIFIED BY "rizoma_test" ${quota}`);
      await run(`GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE SYNONYM TO ${user}`);
      await admin.close();
      return { ...base, user };
    },
    plugin,
  };
};
const SQL = {
  manyRowsSql: "SELECT LEVEL FROM dual CONNECT BY LEVEL <= 200000", slowSql: "SELECT COUNT(*) FROM dual CONNECT BY LEVEL <= 2000000000", paramSql: "SELECT :1 AS a, :2 AS b FROM dual",
  bigintSql: "SELECT 9223372036854775807 AS big FROM dual",
  createTableSql: "CREATE TABLE conf_t (id NUMBER PRIMARY KEY, name VARCHAR2(100) NOT NULL)",
};

// The same conformance kit as the Thin mode, through the bridge, on a current server…
const port23 = Number(process.env.RZ_ORACLE_PORT ?? 15219);
const up23 = jdbcAvailable() && await engineUp("127.0.0.1", port23, "oracle");
const c23 = conformance(port23, { service: "FREEPDB1" }, viaJdbc, "QUOTA UNLIMITED ON USERS");
describe("Oracle through JDBC (current server)", () => {
  runConformance({ enabled: up23, plugin: c23.plugin, config: c23.freshUser, ...SQL, badConfig: () => ({ ...c23.base, user: "system", password: "wrong", jdbc: true }) });
});

// …and on Oracle 11g, which the Thin mode refuses: the plain driver must fall back to the bridge by itself.
const port11 = Number(process.env.RZ_ORACLE11_PORT ?? 15211);
const up11 = jdbcAvailable() && await engineUp("127.0.0.1", port11, "oracle11");
const c11 = conformance(port11, { sid: "XE" }, oracleDriver, "DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS");
describe("Oracle 11g (falls back to JDBC)", () => {
  runConformance({
    enabled: up11, plugin: c11.plugin, config: c11.freshUser, ...SQL,
    oneRowSql: "SELECT 1 AS a, 'x' AS b FROM dual", threeRowsSql: "SELECT 1 FROM dual UNION ALL SELECT 2 FROM dual UNION ALL SELECT 3 FROM dual",
    // XE 11g runs out of memory on a deep CONNECT BY before it can be cancelled: a cartesian count keeps the CPU busy instead.
    slowSql: "SELECT COUNT(*) FROM all_objects a, all_objects b, all_objects c",
    badConfig: () => ({ ...c11.base, user: "system", password: "wrong" }) });

  it.skipIf(!up11)("reads the dictionary, pages with ROWNUM and keeps types and dates", async () => {
    const cfg = await c11.freshUser();
    const c = await oracleDriver.connect(cfg, { log() {} });
    const run = (sql: string, params: never[] = []) => collect(c.execute({ sql, params }, new AbortController().signal));
    try {
      expect(c.serverInfo.version).toMatch(/^11\..*\(JDBC\)$/);
      await run("CREATE TABLE parent (id NUMBER(10) PRIMARY KEY, code VARCHAR2(10) NOT NULL, born DATE, note CLOB, bin RAW(4))");
      await run("CREATE TABLE child (id NUMBER PRIMARY KEY, parent_id NUMBER(10) REFERENCES parent(id))");
      await run("CREATE UNIQUE INDEX parent_code ON parent(code)");
      await run("INSERT INTO parent VALUES (1, 'abc', DATE '2024-02-03', 'long text', HEXTORAW('0A0B'))");
      await run("INSERT INTO parent VALUES (2, 'def', NULL, NULL, NULL)");
      const api = c.introspect();
      expect(await api.listSchemas()).toContain(cfg.user);
      expect((await api.listSchemas()).includes("SYS")).toBe(false);
      expect((await api.listTables()).map((t) => t.name).sort()).toEqual(["CHILD", "PARENT"]);
      const d = await api.describeTable({ name: "PARENT" });
      expect(d.columns.map((x) => [x.name, x.nativeType, x.primaryKey])).toEqual([["ID", "NUMBER(10)", true], ["CODE", "VARCHAR2(10)", false], ["BORN", "DATE", false], ["NOTE", "CLOB", false], ["BIN", "RAW(4)", false]]);
      expect((await api.foreignKeys!())[0]).toMatchObject({ from: { table: "CHILD", columns: ["PARENT_ID"] }, to: { table: "PARENT", columns: ["ID"] } });
      expect((await api.indexes!()).some((i) => i.name === "PARENT_CODE" && i.unique)).toBe(true);
      await run("CREATE SYNONYM fathers FOR parent");
      expect(await api.synonyms!()).toEqual([{ schema: cfg.user, name: "FATHERS", target: { schema: cfg.user, name: "PARENT" } }]);
      // Public synonyms of the database's own accounts (thousands on any server) are left out.
      expect((await api.synonyms!()).some((x) => x.schema === "PUBLIC" && x.target.schema === "SYS")).toBe(false);
      const r = await run('SELECT * FROM "PARENT" ORDER BY "ID" FETCH FIRST 1 ROWS ONLY');
      expect(r.columns.map((x) => x.nativeType)).toEqual(["NUMBER(10)", "VARCHAR2(10)", "DATE", "CLOB", "RAW(4)"]);
      expect(r.rows).toHaveLength(1);
      const [id, code, born, note, bin] = r.rows[0]!;
      expect([id, code, note]).toEqual([1, "abc", "long text"]);
      expect(born).toBeInstanceOf(Date);
      expect([...(bin as Uint8Array)]).toEqual([10, 11]);
      expect((await run("SELECT code FROM parent WHERE born = :1", [new Date(2024, 1, 3)] as never[])).rows).toEqual([["abc"]]);
    } finally { await c.close(); }
  });
});
