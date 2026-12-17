import { describe, expect, it } from "vitest";
import { matchesColumnFilter as m, parseColumnFilter as p } from "./columnFilter.js";

describe("column filter in the grid", () => {
  it("reads operators, ranges and empty", () => {
    expect(p("  ")).toBeUndefined();
    expect(p("abc")).toEqual({ op: "contains", value: "abc" });
    expect(p(">= 5")).toEqual({ op: ">=", value: "5" });
    expect(p("<>x")).toEqual({ op: "!=", value: "x" });
    expect(p("1..9")).toEqual({ op: "between", from: "1", to: "9" });
    expect(p("NULL")).toEqual({ op: "empty" });
    expect(p("!vacio")).toEqual({ op: "notEmpty" });
  });
  it("compares loaded cells like the database does", () => {
    expect(m("10", p(">9")!)).toBe(true);          // as numbers, not "10" < "9"
    expect(m("1.50", p("=1.5")!)).toBe(true);
    expect(m("Ana", p("=ana")!)).toBe(false);       // equality is exact for text
    expect(m("Ana", p("an")!)).toBe(true);          // contains ignores case
    expect(m("2024-03-01", p("2024-01-01..2024-12-31")!)).toBe(true);
    expect(m(null, p("null")!)).toBe(true);
    expect(m("", p("empty")!)).toBe(true);
    expect(m(null, p(">1")!)).toBe(false);
    expect(m("x", p("!null")!)).toBe(true);
  });
  it("reads lists, patterns and negation", () => {
    expect(p("=a|b | c")).toEqual({ op: "in", values: ["a", "b", "c"] });
    expect(p("!=1|2")).toEqual({ op: "notIn", values: ["1", "2"] });
    expect(p("=a|")).toEqual({ op: "in", values: ["a"] });
    expect(p("ab%")).toEqual({ op: "like", value: "ab%" });
    expect(p("!abc")).toEqual({ op: "notContains", value: "abc" });
    expect(p("!%x")).toEqual({ op: "notLike", value: "%x" });
    expect(p("!")).toEqual({ op: "contains", value: "!" });
    expect(p("!null")).toEqual({ op: "notEmpty" });
  });
  it("matches lists, patterns and negation on loaded cells", () => {
    expect(m("B", p("=a|B")!)).toBe(true);
    expect(m("2.0", p("=1|2")!)).toBe(true);
    expect(m(null, p("=a|b")!)).toBe(false);
    expect(m("c", p("!=a|b")!)).toBe(true);
    expect(m("Abc.txt", p("ab%")!)).toBe(true);
    expect(m("xabc", p("ab%")!)).toBe(false);
    expect(m("a.c", p("a%c")!)).toBe(true);
    expect(m("a(c", p("%(%")!)).toBe(true);
    expect(m("hello", p("!ell")!)).toBe(false);
    expect(m(null, p("!ell")!)).toBe(true);
    expect(m("report", p("!%.txt")!)).toBe(true);
  });
});
