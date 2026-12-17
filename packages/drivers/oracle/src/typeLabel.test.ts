import { describe, expect, it } from "vitest";
import { typeLabel } from "./index.js";

describe("typeLabel", () => {
  it("writes lengths, precision and scale as the dictionary does", () => {
    expect(typeLabel({ byteSize: 10 }, "VARCHAR2")).toBe("VARCHAR2(10)");
    expect(typeLabel({ byteSize: 1 }, "CHAR")).toBe("CHAR(1)");
    expect(typeLabel({ precision: 12, scale: 2 }, "NUMBER")).toBe("NUMBER(12,2)");
    expect(typeLabel({ precision: 10, scale: 0 }, "NUMBER")).toBe("NUMBER(10)");
    expect(typeLabel({ precision: 0, scale: -127 }, "NUMBER")).toBe("NUMBER");
    expect(typeLabel({ precision: 3 }, "TIMESTAMP WITH TIME ZONE")).toBe("TIMESTAMP(3) WITH TIME ZONE");
    expect(typeLabel({ precision: 6 }, "TIMESTAMP")).toBe("TIMESTAMP");
    expect(typeLabel({}, "DATE")).toBe("DATE");
  });
});
