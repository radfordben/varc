import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { analyzeSession } from "../src/analyze.ts";
import { coachRuns, liftCue, rhythm } from "../src/coach.ts";
import { parseGpx } from "../src/parse.ts";

const session = parseGpx(readFileSync("public/fixtures/sample-day.gpx", "utf8"));
const analysis = analyzeSession(session);
const runs = coachRuns(analysis);

it("gives a separate rhythm drill for each run and skips short samples", () => {
  expect(runs).toHaveLength(2);
  for (const { run, turns, rhythm } of runs) {
    expect(turns.every((t) => t.startT >= run.startT && t.endT <= run.endT)).toBe(true);
    expect(rhythm?.drill).toBeTruthy();
  }
  expect(rhythm(runs[0].turns.slice(0, 7))).toBeNull();
});

it("measures the fraction within 20% of the median duration", () => {
  const turns = [3, 4, 5, 5, 5, 5, 6, 8].map((t) => ({
    ...runs[0].turns[0],
    startT: 0,
    endT: t * 1000,
  }));
  expect(rhythm(turns)).toMatchObject({ typical: 5, steady: 6, percent: 75 });
});

it("shows a cue only on a sustained lift after a completed run", () => {
  const [first, second] = analysis.segments.filter((s) => s.kind === "lift");
  const until = (time: number) => session.geo.filter((p) => p.t <= time);
  expect(liftCue(until(first.startT + 30000))).toBeNull();
  expect(liftCue(until(second.startT + 5000))).toBeNull();
  expect(liftCue(until(second.startT + 30000))?.drill).toBeTruthy();
  expect(liftCue(until(runs[1].run.startT + 30000))).toBeNull();
});
