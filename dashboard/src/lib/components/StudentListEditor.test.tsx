import { describe, it, expect } from "vitest";
import { parseNameList } from "./StudentListEditor";

describe("parseNameList", () => {
  it("splits, trims, drops blanks and keeps duplicates", () => {
    expect(parseNameList("Amira\r\n\n  Ben \nAmira\n")).toEqual([
      "Amira",
      "Ben",
      "Amira",
    ]);
  });
});
