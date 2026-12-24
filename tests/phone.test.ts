import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { analyzeSession } from "../src/analyze.ts";
import { parseSessionInput } from "../src/parse.ts";
import { readJournal, entryFor, summaryFor, withContext } from "../src/logbook.ts";
import { measurements, replaySlice, effortTip } from "../src/insights.ts";

const sample = parseSessionInput(JSON.parse(readFileSync("public/fixtures/sample-day.json", "utf8")));
const analysis = analyzeSession(sample);
describe("phone review", () => {
  it("keeps test days out of season totals and compares the same units", () => {
    const entry = entryFor(sample, analysis, { effort: 6, note: "Firm snow" }, false);
    const totals = summaryFor([entry.summary, { ...entry.summary, sample: true }]);
    expect(totals.runs).toBe(2);
    expect(totals.days).toBe(1);
    expect(measurements(true).height(1000)).toEqual("3,281 ft");
    expect(measurements(false).distance(1560)).toEqual("1.56 km");
  });
  it("doesn't discard a Watch track or import another year's pulse", () => {
    const heart = [
      { t: sample.geo[2].t, bpm: 120 },
      { t: 1, bpm: 151 },
    ];
    const result = withContext(sample, { heart, track: [] });
    expect(result.heart).toEqual([heart[0]]);
    expect(result.watchTrack).toEqual(sample.watchTrack);
    expect(() => withContext(sample, { heart: heart.slice(1) })).toThrow(/overlap/);
  });
  it("keeps lift points out of run playback", () => {
    const run = analysis.segments.find((s) => s.kind === "run")!;
    const pts = replaySlice(analysis.points, run);
    expect(pts[0].t).toBe(run.startT);
    expect(pts.at(-1)?.t).toBe(run.endT);
    expect(pts.every((p) => p.kind === "run")).toBe(true);
  });
  it("adapts the next drill to a hard day", () => {
    expect(effortTip(9, "rhythm")).toMatch(/rest/i);
    expect(effortTip(3, "rhythm")).toBe("rhythm");
  });
});

it("round trips effort and sample status while supporting older backups", () => {
  const journal = { effort: 9, sample: true, note: "Powder day" };
  expect(readJournal({ journal })).toEqual(journal);
  expect(readJournal(sample)).toEqual({ sample: false, note: "", effort: null });
  expect(readJournal({ journal: { effort: 12, note: 2 } })).toEqual({
    sample: false,
    note: "",
    effort: null,
  });
});
