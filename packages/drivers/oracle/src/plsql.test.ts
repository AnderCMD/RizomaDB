import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { collect, type Connection, type ResultEvent } from "@rizomadb/driver-api";
import { engineUp } from "@rizomadb/driver-api/conformance";
import { codeStart, compiledUnit, isQuery, isReadOnlySafe, oracleDriver, outputText, withoutBlockComments } from "./index.js";
import { jdbcAvailable } from "./jdbc.js";

describe("PL/SQL helpers", () => {
  it("finds the unit a CREATE statement compiles", () => {
    expect(compiledUnit("create or replace procedure p as begin null; end;")).toEqual({ name: "P", type: "PROCEDURE" });
    expect(compiledUnit("-- note\nCREATE OR REPLACE EDITIONABLE PACKAGE BODY app.\"Pkg\" AS END;")).toEqual({ schema: "APP", name: "Pkg", type: "PACKAGE BODY" });
    expect(compiledUnit("create type t as object (a number)")).toEqual({ name: "T", type: "TYPE" });
    expect(compiledUnit("create table t (a number)")).toBeUndefined();
    expect(compiledUnit("select 1 from dual")).toBeUndefined();
  });
  it("reads past leading comments in linear time", () => {
    expect(isQuery("/* a */ -- b\n  select 1 from dual")).toBe(true);
    expect(isQuery("with x as (select 1 a from dual) select * from x")).toBe(true);
    expect(isQuery("/* open select 1 from dual")).toBe(false);
    expect(isQuery("-- no line break select")).toBe(false);
    expect(isQuery("update t set a = 1")).toBe(false);
    expect(codeStart("-- only a comment", false)).toBe(17);
    expect(compiledUnit("/* header */\n-- note\ncreate procedure p as begin null; end;")).toEqual({ name: "P", type: "PROCEDURE" });
    expect(compiledUnit("/* open create procedure p")).toBeUndefined();
    expect(withoutBlockComments("a/* x */b/* open")).toBe("a b/* open");
    expect(isReadOnlySafe("/* c */ select 1 from dual")).toBe(true);
    expect(isReadOnlySafe("select 1 from dual /* x */; delete from t")).toBe(false);
    // These took seconds to minutes with the previous regular expressions (exponential backtracking).
    const t0 = performance.now();
    expect(isQuery(`${"/* note */\n".repeat(5000)}update t set a = 1`)).toBe(false);
    expect(isQuery(`/*${"*//*".repeat(5000)}x`)).toBe(false);
    expect(compiledUnit(`/*${" /*".repeat(20000)}`)).toBeUndefined();
    expect(isReadOnlySafe(`select 1 ${"/*/*".repeat(20000)}`)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
  it("says how many lines of output were left out", () => {
    expect(outputText("a\nb\n", 2)).toBe("a\nb");
    expect(outputText("a\n", 5)).toBe("a\n… 4 more line(s) of server output were not kept.");
    expect(outputText(null, 0)).toBe("");
  });
});

const targets = [
  { name: "Thin, current server", port: Number(process.env.RZ_ORACLE_PORT ?? 15219), engine: "oracle", service: { service: "FREEPDB1" }, extra: {}, quota: "QUOTA UNLIMITED ON USERS", needsJdbc: false },
  { name: "JDBC, current server", port: Number(process.env.RZ_ORACLE_PORT ?? 15219), engine: "oracle", service: { service: "FREEPDB1" }, extra: { jdbc: true }, quota: "QUOTA UNLIMITED ON USERS", needsJdbc: true },
  { name: "Oracle 11g (JDBC)", port: Number(process.env.RZ_ORACLE11_PORT ?? 15211), engine: "oracle11", service: { sid: "XE" }, extra: {}, quota: "DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS", needsJdbc: true },
];

for (const tg of targets) {
  const up = (!tg.needsJdbc || jdbcAvailable()) && await engineUp("127.0.0.1", tg.port, tg.engine);
  describe(`PL/SQL on ${tg.name}`, () => {
    const open = async (): Promise<Connection> => {
      const base = { host: "127.0.0.1", port: tg.port, ...tg.service, password: "rizoma_test", ...tg.extra };
      const user = `RZ_${randomBytes(4).toString("hex").toUpperCase()}`;
      const admin = await oracleDriver.connect({ ...base, user: "system" }, { log() {} });
      const sys = (sql: string) => collect(admin.execute({ sql }, new AbortController().signal));
      await sys(`CREATE USER ${user} IDENTIFIED BY "rizoma_test" ${tg.quota}`);
      await sys(`GRANT CREATE SESSION, CREATE TABLE, CREATE PROCEDURE TO ${user}`);
      await admin.close();
      return oracleDriver.connect({ ...base, user }, { log() {} });
    };
    const runner = (c: Connection) => (sql: string) => collect(c.execute({ sql }, new AbortController().signal));

    it.skipIf(!up)("shows DBMS_OUTPUT, also from a block that fails", async () => {
      const c = await open(), run = runner(c);
      try {
        const r = await run("begin dbms_output.put_line('hola'); dbms_output.put_line(null); dbms_output.put_line('ñandú'); end;");
        expect(r.messages).toEqual([{ type: "message", text: "hola\n\nñandú" }]);
        // Nothing is left over for the next statement, and a plain query is not read for output.
        expect((await run("begin null; end;")).messages).toEqual([]);
        const events: ResultEvent[] = [];
        await expect((async () => { for await (const e of c.execute({ sql: "begin dbms_output.put_line('before'); raise_application_error(-20001, 'boom'); end;" }, new AbortController().signal)) events.push(e); })())
          .rejects.toMatchObject({ message: expect.stringMatching(/ORA-20001/) });
        expect(events).toEqual([{ type: "message", text: "before" }]);
      } finally { await c.close(); }
    });

    it.skipIf(!up)("reports compilation errors, lists stored code and gives back source that recreates it", async () => {
      const c = await open(), run = runner(c), api = c.introspect();
      try {
        const bad = await run("create or replace procedure rz_bad as begin no_such_thing; end;");
        expect(bad.messages).toHaveLength(1);
        expect(bad.messages[0]).toMatchObject({ level: "warning", text: expect.stringMatching(/^PROCEDURE RZ_BAD was created with compilation errors:\nLine 1, column \d+: PLS-/) });
        expect((await run("create or replace function rz_f(x number) return number as begin return x * 2; end;")).messages).toEqual([]);
        await run("create or replace package rz_pkg as procedure hi; end;");
        await run("create or replace package body rz_pkg as procedure hi as begin dbms_output.put_line('hi from pkg'); end; end;");
        const list = await api.routines!();
        expect(list.map((r) => [r.name, r.type, r.valid]).sort()).toEqual([["RZ_BAD", "procedure", false], ["RZ_F", "function", true], ["RZ_PKG", "package", true]]);
        const src = await api.routineSource!({ name: "RZ_PKG", type: "package" });
        expect(src).toMatch(/^CREATE OR REPLACE package rz_pkg as[\s\S]*\n\/\n\nCREATE OR REPLACE package body rz_pkg as[\s\S]*\n\/\n$/);
        expect((await run("begin rz_pkg.hi; end;")).messages).toEqual([{ type: "message", text: "hi from pkg" }]);
        // The source of another schema's unit is qualified with that schema.
        const owner = (await run("select user from dual")).rows[0]![0] as string;
        expect(await api.routineSource!({ schema: owner, name: "RZ_F", type: "function" })).toMatch(new RegExp(`^CREATE OR REPLACE function "${owner}"\\.rz_f\\(x number\\)`));
      } finally { await c.close(); }
    });

    it.skipIf(!up)("estimates rows from the optimizer statistics", async () => {
      const c = await open(), run = runner(c), api = c.introspect();
      try {
        await run("create table est (id number)");
        expect(await api.estimateRows!({ name: "EST" })).toBeUndefined();
        await run("insert into est select level from dual connect by level <= 42");
        await run("begin dbms_stats.gather_table_stats(user, 'EST'); end;");
        expect(await api.estimateRows!({ name: "EST" })).toBe(42);
      } finally { await c.close(); }
    });
  });
}
