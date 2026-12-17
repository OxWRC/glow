import { describe, expect, it } from "vitest";
import vectors from "./checkDigitVectors.json";
import {
  ALPHABET,
  checkChar,
  generateStudentIds,
  isValid,
  normaliseId,
} from "./studentIds";

describe("checkChar", () => {
  it("matches every shared vector", () => {
    for (const v of vectors.vectors) {
      expect(checkChar(v.payload)).toBe(v.check);
    }
  });
});

describe("isValid", () => {
  const good = "7K3Q9" + checkChar("7K3Q9");

  it("accepts a correct code, trimmed and lowercased", () => {
    expect(isValid(good)).toBe(true);
    expect(isValid(`  ${good.toLowerCase()} `)).toBe(true);
  });

  it("rejects every single substitution", () => {
    for (let i = 0; i < good.length; i++) {
      for (const c of ALPHABET) {
        if (c !== good[i]) {
          expect(isValid(good.slice(0, i) + c + good.slice(i + 1))).toBe(false);
        }
      }
    }
  });

  it("misses under 1% of adjacent transpositions", () => {
    let missed = 0;
    let total = 0;
    for (const v of vectors.vectors) {
      const code = v.payload + v.check;
      for (let i = 0; i < code.length - 1; i++) {
        if (code[i] === code[i + 1]) continue;
        const swapped =
          code.slice(0, i) + code[i + 1] + code[i] + code.slice(i + 2);
        total++;
        if (isValid(swapped)) missed++;
      }
    }
    expect(total).toBeGreaterThan(0);
    expect(missed / total).toBeLessThan(0.01);
  });

  it("rejects junk, short and non-ASCII input", () => {
    for (const bad of ["", "7", "7K-3Q9", "7K 3Q9", "ß" + good, "ﬀ" + good]) {
      expect(isValid(bad)).toBe(false);
    }
  });
});

describe("normaliseId", () => {
  it("trims and uppercases ASCII", () => {
    expect(normaliseId("  ab1 ")).toBe("AB1");
  });

  it("returns empty only for empty input and preserves junk", () => {
    expect(normaliseId("   ")).toBe("");
    expect(normaliseId(" ab-ß ")).toBe("AB-ß");
    expect(isValid(" ab-ß ")).toBe(false);
  });
});

describe("alphabet guard", () => {
  it("throws on characters outside 0-9A-Z", () => {
    expect(() => checkChar("a1")).toThrow(RangeError);
    expect(() => checkChar("é")).toThrow(RangeError);
    expect(() => generateStudentIds("a", 1)).toThrow(RangeError);
    expect(() => generateStudentIds("7-", 1)).toThrow(RangeError);
  });
});

describe("generateStudentIds", () => {
  it("gives distinct, valid 6-character IDs with the prefix", () => {
    const ids = generateStudentIds("7", 500);
    expect(new Set(ids).size).toBe(500);
    for (const id of ids) {
      expect(id).toHaveLength(6);
      expect(id.startsWith("7")).toBe(true);
      expect(isValid(id)).toBe(true);
    }
  });

  it("redraws colliding bodies", () => {
    // First 8 values (two bodies) identical, then distinct bodies.
    const queue = [1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 7, 8];
    const rand = (n: number) =>
      Uint32Array.from({ length: n }, () => queue.shift() ?? 9);
    const ids = generateStudentIds("A", 2, rand);
    expect(new Set(ids).size).toBe(2);
  });

  it("rejects values in the biased tail", () => {
    const limit = 36 * Math.floor(2 ** 32 / 36);
    const queue = [limit, 2 ** 32 - 1, 0, 1, 2, 3];
    const rand = (n: number) =>
      Uint32Array.from({ length: n }, () => queue.shift() ?? 0);
    expect(generateStudentIds("A", 1, rand)[0].slice(1, 5)).toBe("0123");
  });

  it("accepts the largest unbiased value", () => {
    const limit = 36 * Math.floor(2 ** 32 / 36);
    const rand = () => Uint32Array.of(limit - 1);
    // limit-1 is a multiple of 36 minus 1, i.e. index 35 -> "Z"
    expect(generateStudentIds("A", 1, rand)[0].slice(1, 5)).toBe("ZZZZ");
  });
});
