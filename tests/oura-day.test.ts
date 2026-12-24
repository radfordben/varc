import { expect, it } from "vitest";
import { parseOuraExport } from "../src/oura.ts";

it("matches readiness to the ski day across CSV and API records", () => {
  const csv = "day,score\n2026-01-01,50\n2026-01-15,78";
  const json = JSON.stringify({
    data: [
      { day: "2026-01-01", score: 50 },
      { day: "2026-01-15", score: 78 },
    ],
  });
  for (const text of [csv, json]) {
    expect(parseOuraExport(text, "", "2026-01-15").recovery?.readiness).toBe(78);
    expect(() => parseOuraExport(text, "", "2026-01-16")).toThrow(/No Oura readiness/);
  }
});
