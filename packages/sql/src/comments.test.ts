import { describe, expect, it } from "vitest";
import { stripComments } from "./comments.js";

describe("stripComments", () => {
  it("keeps only the active SQL", () => {
    expect(stripComments("-- what it does\nSELECT a,\n  -- b,\n  c  -- note\nFROM t /* x */ WHERE d = 1\n\n\n-- AND e = 2\nORDER BY a", "oracle"))
      .toBe("SELECT a,\n  c\nFROM t WHERE d = 1\nORDER BY a");
  });
  it("never touches strings, quoted names, hints or dollar-quoted bodies", () => {
    expect(stripComments("SELECT '-- not a comment' AS \"/* x */\" FROM t", "oracle")).toBe("SELECT '-- not a comment' AS \"/* x */\" FROM t");
    expect(stripComments("SELECT /*+ INDEX(t i) */ * FROM t --+ hint", "oracle")).toBe("SELECT /*+ INDEX(t i) */ * FROM t --+ hint");
    expect(stripComments("SELECT /*!40101 1 */ FROM t", "mysql")).toBe("SELECT /*!40101 1 */ FROM t");
    expect(stripComments("SELECT $$ a -- b $$", "postgres")).toBe("SELECT $$ a -- b $$");
  });
  it("keeps block comments from joining words", () => {
    expect(stripComments("SELECT a/*x*/FROM t")).toBe("SELECT a FROM t");
  });
  it("keeps the comments inside stored code, only the ones above it go", () => {
    expect(stripComments("-- header\nCREATE OR REPLACE PROCEDURE p AS\nBEGIN\n  -- body note\n\n  NULL;\nEND;", "oracle"))
      .toBe("CREATE OR REPLACE PROCEDURE p AS\nBEGIN\n  -- body note\n\n  NULL;\nEND;");
  });
});
