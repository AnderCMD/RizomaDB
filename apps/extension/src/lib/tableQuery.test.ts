import { describe, it, expect } from "vitest";
import { asSource, buildTableQuery, columnCondition, filterKindOf, FilterError, singleTableOf, wrappable } from "./tableQuery.js";

const q = (driver: string, extra: Partial<Parameters<typeof buildTableQuery>[0]> = {}) => buildTableQuery({ driver, quoted: '"t"', name: "t", where: "", order: "", limit: 100, ...extra });

describe("table query builder", () => {
  it("knows which engines take a filter", () => {
    expect([filterKindOf("postgres"), filterKindOf("mongodb"), filterKindOf("elasticsearch"), filterKindOf("neo4j"), filterKindOf("redis"), filterKindOf("hydradb")]).toEqual(["sql", "mongo", "es", "cypher", undefined, undefined]);
  });
  it("places WHERE, ORDER BY and the limit the way each SQL dialect wants", () => {
    expect(q("postgres", { where: "age > 30", order: "name DESC" })).toBe('SELECT * FROM "t" WHERE age > 30 ORDER BY name DESC LIMIT 100');
    expect(q("mysql")).toBe('SELECT * FROM "t" LIMIT 100');
    expect(q("mssql", { where: "a = 1" })).toBe('SELECT TOP 100 * FROM "t" WHERE a = 1');
    expect(q("oracle", { order: "id" })).toBe('SELECT * FROM "t" ORDER BY id FETCH FIRST 100 ROWS ONLY');
  });
  it("refuses fragments that could end the statement or hide the rest", () => {
    expect(() => q("postgres", { where: "1=1; DROP TABLE t" })).toThrow(FilterError);
    expect(() => q("postgres", { where: "1=1 -- x" })).toThrow(FilterError);
    expect(() => q("postgres", { order: "a /* c */" })).toThrow(FilterError);
    expect(q("postgres", { where: "note = 'a;b -- c'" })).toBe('SELECT * FROM "t" WHERE note = \'a;b -- c\' LIMIT 100');
  });
  it("builds a Mongo find with filter and sort, and keeps brackets paired", () => {
    expect(q("mongodb", { schema: "shop", name: "orders", where: '{ "status": "A" }', order: '{ "total": -1 }' })).toBe('db.getSiblingDB("shop").getCollection("orders").find({ "status": "A" }).sort({ "total": -1 }).limit(100)');
    expect(q("mongodb", { name: "x" })).toBe('db.getCollection("x").find({}).limit(100)');
    expect(() => q("mongodb", { where: "{}).drop(" })).toThrow(FilterError);
    expect(q("mongodb", { name: "x", where: '{ "a": "}" }' })).toContain('{ "a": "}" }');
  });
  it("builds an Elasticsearch search from a query string and a sort", () => {
    const r = q("elasticsearch", { name: "logs-*", where: "level:error", order: "ts:desc" });
    expect(r.startsWith("GET /logs-*/_search\n")).toBe(true);
    expect(JSON.parse(r.split("\n").slice(1).join("\n"))).toEqual({ size: 100, query: { query_string: { query: "level:error" } }, sort: [{ ts: { order: "desc" } }] });
    expect(() => q("elasticsearch", { name: "a/b" })).toThrow(FilterError);
    expect(() => q("elasticsearch", { name: "a", order: "x; y" })).toThrow(FilterError);
  });
  it("builds a Cypher match for Neo4j", () => {
    expect(q("neo4j", { quoted: "`Person`", where: "n.age > 30", order: "n.name" })).toBe("MATCH (n:`Person`) WHERE n.age > 30 RETURN n ORDER BY n.name LIMIT 100");
    expect(() => q("neo4j", { where: "n.a = 1; MATCH (m) DETACH DELETE m" })).toThrow(FilterError);
  });
  it("throws for engines without a filter", () => { expect(() => q("redis")).toThrow(FilterError); });
});

describe("queries read as one table", () => {
  it("finds the table of SELECT * FROM a single table", () => {
    expect(singleTableOf("oracle", "SELECT * FROM PROFAPOVOL.TTAFOAVOL_CONCILIACION WHERE id IN (1, 2) ORDER BY id")).toEqual({ schema: "PROFAPOVOL", name: "TTAFOAVOL_CONCILIACION" });
    expect(singleTableOf("oracle", "select * from profapovol.ttafoavol_conciliacion t where t.a = 'x, y';")).toEqual({ schema: "PROFAPOVOL", name: "TTAFOAVOL_CONCILIACION" });
    expect(singleTableOf("postgres", 'SELECT * FROM "Mixed"."Case" FETCH FIRST 10 ROWS ONLY')).toEqual({ schema: "Mixed", name: "Case" });
    expect(singleTableOf("postgres", "select * from People")).toEqual({ name: "people" });
    expect(singleTableOf("mssql", "SELECT * FROM [dbo].[t] AS x")).toEqual({ schema: "dbo", name: "t" });
  });
  it("leaves out joins, chosen columns, grouping and locking", () => {
    for (const q of ["SELECT a FROM t", "SELECT * FROM a JOIN b ON a.id = b.id", "SELECT * FROM a, b", "SELECT * FROM t GROUP BY a", "SELECT * FROM t FOR UPDATE",
      "SELECT * FROM a UNION SELECT * FROM b", "SELECT * FROM (SELECT * FROM t) x", "UPDATE t SET a = 1"]) expect(singleTableOf("postgres", q), q).toBeUndefined();
  });
});

describe("filtering a query in the database", () => {
  it("wraps one SELECT, never several statements", () => {
    expect(wrappable("oracle", "SELECT * FROM t;")).toBe(true);
    expect(wrappable("postgres", "WITH x AS (SELECT 1) SELECT * FROM x")).toBe(true);
    expect(wrappable("mssql", "WITH x AS (SELECT 1) SELECT * FROM x")).toBe(false);
    expect(wrappable("postgres", "SELECT 1; DROP TABLE t")).toBe(false);
    expect(wrappable("postgres", "SELECT ';' AS x")).toBe(true);
    expect(wrappable("mongodb", "db.t.find()")).toBe(false);
    expect(q("oracle", { quoted: asSource("SELECT * FROM t;"), where: "a = 1" })).toBe("SELECT * FROM (SELECT * FROM t) rz_q WHERE a = 1 FETCH FIRST 100 ROWS ONLY");
  });
  it("writes a contains condition per engine, with quotes escaped", () => {
    expect(columnCondition("oracle", '"NAME"', "VARCHAR2(10)", "o'neil")).toBe(`UPPER(TO_CHAR("NAME")) LIKE UPPER('%o''neil%')`);
    expect(columnCondition("oracle", '"D"', "DATE", "2024-01")).toBe(`TO_CHAR("D", 'YYYY-MM-DD HH24:MI:SS') LIKE '%2024-01%'`);
    expect(columnCondition("oracle", '"C"', "CLOB", "x")).toBe(`DBMS_LOB.INSTR("C", 'x') > 0`);
    expect(columnCondition("postgres", '"n"', "integer", "NULL")).toBe('"n" IS NULL');
    expect(columnCondition("mysql", "`n`", "varchar", "a\\b")).toBe("CAST(`n` AS CHAR) LIKE '%a\\\\\\\\b%' ESCAPE '\\\\'");
    // _ and % typed in a contains filter are literal, not wildcards.
    expect(columnCondition("postgres", '"n"', "text", "a_b")).toBe(`CAST("n" AS TEXT) ILIKE '%a\\_b%' ESCAPE '\\'`);
    expect(columnCondition("postgres", '"n"', "text", "a_b%")).toBe(`CAST("n" AS TEXT) ILIKE 'a\\_b%' ESCAPE '\\'`);
    expect(columnCondition("mssql", "[n]", "nvarchar", "x")).toBe("CAST([n] AS NVARCHAR(MAX)) LIKE N'%x%'");
    // In SQL Server [ starts a character range in LIKE: typed text keeps it literal.
    expect(columnCondition("mssql", "[n]", "nvarchar", "a[1]")).toBe("CAST([n] AS NVARCHAR(MAX)) LIKE N'%a\\[1]%' ESCAPE N'\\'");
    expect(columnCondition("postgres", '"n"', "text", "a[1]")).toBe(`CAST("n" AS TEXT) ILIKE '%a[1]%'`);
    expect(() => columnCondition("mongodb", "n", "", "x")).toThrow(FilterError);
  });
});

describe("ROWID for Oracle tables edited by row address", () => {
  it("adds the address to the table query and to a user's SELECT *", async () => {
    const { buildTableQuery, withRowid } = await import("./tableQuery.js");
    expect(buildTableQuery({ driver: "oracle", quoted: '"S"."T"', name: "T", where: "A = 1", order: "B", limit: 50, rowid: true }))
      .toBe('SELECT ROWIDTOCHAR(rz_t.ROWID) "ROWID", rz_t.* FROM "S"."T" rz_t WHERE A = 1 ORDER BY B FETCH FIRST 50 ROWS ONLY');
    expect(withRowid("SELECT * FROM profapovol.ttafoavol_conciliacion WHERE x = 1")).toBe('SELECT ROWIDTOCHAR(rz_t.ROWID) "ROWID", rz_t.* FROM profapovol.ttafoavol_conciliacion rz_t WHERE x = 1');
    expect(withRowid("select * from t c order by 1")).toBe('SELECT ROWIDTOCHAR(c.ROWID) "ROWID", c.* FROM t c order by 1');
    expect(withRowid("select * from t")).toBe('SELECT ROWIDTOCHAR(rz_t.ROWID) "ROWID", rz_t.* FROM t rz_t');
  });
});

describe("column filter operators", () => {
  it("compares numbers, dates and text the way each engine reads them", () => {
    expect(columnCondition("oracle", '"N"', "NUMBER(10)", ">= 100")).toBe('"N" >= 100');
    expect(columnCondition("oracle", '"N"', "NUMBER(10)", "10..20")).toBe('"N" BETWEEN 10 AND 20');
    expect(columnCondition("oracle", '"D"', "DATE", ">2024-01-31")).toBe(`"D" > TO_TIMESTAMP('2024-01-31 00:00:00', 'YYYY-MM-DD HH24:MI:SS')`);
    expect(columnCondition("oracle", '"C"', "VARCHAR2(10)", "=007")).toBe(`"C" = '007'`);
    expect(columnCondition("oracle", '"C"', "VARCHAR2(10)", "<>x")).toBe(`"C" <> 'x'`);
    expect(columnCondition("postgres", '"d"', "timestamp", "2024-01-01..2024-02-01 12:00")).toBe(`"d" BETWEEN '2024-01-01 00:00:00' AND '2024-02-01 12:00:00'`);
    expect(columnCondition("trino", "d", "date", "<2024-01-01")).toBe(`d < CAST('2024-01-01 00:00:00' AS TIMESTAMP)`);
    expect(columnCondition("mssql", "[n]", "nvarchar(5)", "=a'b")).toBe(`[n] = N'a''b'`);
    expect(columnCondition("oracle", '"N"', "NUMBER", "=1|2|3")).toBe('"N" IN (1, 2, 3)');
    expect(columnCondition("mssql", "[c]", "nvarchar(5)", "!=a|b")).toBe("[c] NOT IN (N'a', N'b')");
    expect(columnCondition("oracle", '"C"', "VARCHAR2(10)", "AB%")).toBe(`UPPER(TO_CHAR("C")) LIKE UPPER('AB%')`);
    expect(columnCondition("oracle", '"C"', "VARCHAR2(10)", "TT_%")).toBe(`UPPER(TO_CHAR("C")) LIKE UPPER('TT\\_%') ESCAPE '\\'`);
    expect(columnCondition("postgres", '"c"', "text", "!abc")).toBe(`("c" IS NULL OR NOT (CAST("c" AS TEXT) ILIKE '%abc%'))`);
    expect(columnCondition("clickhouse", "c", "String", "a%")).toBe("ilike(toString(c), 'a%')");
    // A number typed against a text column stays text: '10' is not 10 for a VARCHAR.
    expect(columnCondition("mysql", "`c`", "varchar(10)", ">10")).toBe("`c` > '10'");
  });
  it("keeps the empty rows, and refuses to compare a LOB", () => {
    expect(columnCondition("postgres", '"n"', "text", "empty")).toBe(`("n" IS NULL OR "n" = '')`);
    expect(columnCondition("postgres", '"n"', "integer", "!null")).toBe('"n" IS NOT NULL');
    expect(columnCondition("oracle", '"N"', "VARCHAR2(5)", "vacío")).toBe('"N" IS NULL');
    expect(() => columnCondition("oracle", '"C"', "CLOB", "=x")).toThrow(FilterError);
  });
});

describe("row count", () => {
  it("counts the table or the user's query, with the filter applied", async () => {
    const { countQuery } = await import("./tableQuery.js");
    expect(countQuery("oracle", { quoted: '"S"."T"', where: '"N" > 1' })).toBe('SELECT COUNT(*) FROM "S"."T" WHERE "N" > 1');
    expect(countQuery("postgres", { base: "select * from t where a = 1;", where: "" })).toBe("SELECT COUNT(*) FROM (select * from t where a = 1) rz_q");
    expect(() => countQuery("postgres", { quoted: "t", where: "1=1; drop table t" })).toThrow(FilterError);
    expect(() => countQuery("mongodb", { quoted: "t" })).toThrow(FilterError);
  });
});
