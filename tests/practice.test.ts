import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { analyzeSession } from "../src/analyze.ts";
import { coachRuns, liftCue, rhythm } from "../src/coach.ts";
import { parseGpx } from "../src/parse.ts";
import { practice } from "../src/practice.ts";

const session = parseGpx(readFileSync("public/fixtures/sample-day.gpx", "utf8"));
const analysis = analyzeSession(session);
const runs = coachRuns(analysis);
const lift = analysis.segments.filter((s) => s.kind === "lift")[1];
const onLift = session.geo.filter((p) => p.t <= lift.startT + 60000);

function sequence(seconds: number[], angles?: number[]) {
  let t = runs[0].run.startT;
  const turns = seconds.map((s, i) => {
    const startT = t;
    t += s * 1000;
    return {
      ...runs[0].turns[i],
      direction: i % 2 === 0 ? ("right" as const) : ("left" as const),
      startT,
      endT: t,
      headingChangeDeg: (angles?.[i] ?? 90) * (i % 2 === 0 ? 1 : -1),
    };
  });
  return { run: runs[0].run, turns, rhythm: rhythm(turns) };
}

it("compares the same focus on the last similar run, skipping steep or very short runs", () => {
  const even = sequence(Array(8).fill(5));
  const mixed = sequence([5, 5, 5, 5, 5, 5, 3, 7]);
  const steep = { ...mixed, run: { ...mixed.run, verticalM: 900 } };
  const short = { ...mixed, run: { ...mixed.run, distanceM: 500, verticalM: 90 } };
  const result = practice([even, steep, short, mixed], 3, "rhythm");
  expect(result).toMatchObject({
    percent: 75,
    target: 75,
    verdict: "met",
    previous: { index: 0, percent: 100, delta: -25 },
  });
  expect(result.drill).not.toEqual(practice([mixed], 0, "rhythm").drill);
  expect(practice([short, steep, mixed], 2, "rhythm").previous).toBeNull();
  expect(practice([mixed, even], 0).previous).toBeNull();
});

it("counts independent left/right pairs and omits a pair broken by a missing turn", () => {
  const uneven = sequence([4, 6, 4, 6, 4, 6, 5, 5]);
  expect(practice([uneven], 0)).toMatchObject({ focus: "timing", percent: 25, verdict: "practice" });
  uneven.turns[1].startT += 1000;
  expect(practice([uneven], 0, "timing")).toMatchObject({
    verdict: "insufficient",
    percent: null,
    target: null,
  });
});

it("compares absolute changes of heading and rejects unsupported arcs", () => {
  const uneven = sequence(Array(8).fill(5), [40, 50, 90, 90, 90, 90, 90, 130]);
  expect(practice([uneven], 0)).toMatchObject({ focus: "shape", percent: 63, verdict: "practice" });
  uneven.turns[0].headingChangeDeg = 280;
  expect(practice([uneven], 0, "shape").percent).toBeNull();
  expect(practice([uneven], 0).focus).toBe("rhythm");
});

it("withholds feedback for short runs and avoids a target on high effort days", () => {
  expect(practice([sequence([5, 5, 5])], 0)).toMatchObject({
    verdict: "insufficient",
    percent: null,
    previous: null,
  });
  const rest = practice(runs, 1, "auto", 8);
  expect(rest).toMatchObject({ verdict: "rest", target: null });
  expect(rest.drill).toMatch(/rest/i);
});

it("uses only matching pulse readings and leaves coaching unchanged", () => {
  const { startT, endT } = runs[1].run;
  const pulse = [
    { t: startT - 1, bpm: 90 },
    { t: startT, bpm: 100 },
    { t: endT, bpm: 140 },
    { t: endT + 1, bpm: 150 },
  ];
  const result = practice(runs, 1, "rhythm", null, pulse);
  expect(result.heart).toEqual({ avg: 120, max: 140, count: 2 });
  expect({ ...result, heart: null }).toEqual(practice(runs, 1, "rhythm"));
  expect(practice(runs, 0, "rhythm", null, pulse).heart).toBeNull();
});

it("coaches the first descent on a sustained climb, then clears a cue as the skier descends", () => {
  const first = onLift.filter((p) => p.t >= runs[0].run.startT);
  expect(liftCue(first, "timing")).toMatchObject({ focus: "timing" });
  const top = onLift.at(-1)!;
  const tail = Array.from({ length: 5 }, (_, i) => ({
    ...top,
    t: top.t + (i + 1) * 1000,
    lat: top.lat - (i + 1) * 0.0001,
    altitudeM: top.altitudeM! - 3 * (i + 1),
  }));
  expect(liftCue([...onLift, ...tail])).toBeNull();
});

it("does not reuse the same descent for two separate lifts", () => {
  const top = onLift.at(-1)!;
  const idle = Array.from({ length: 600 }, (_, i) => ({ ...top, t: top.t + (i + 1) * 1000 }));
  const next = session.geo
    .filter((p) => p.t > top.t && p.t <= top.t + 60000)
    .map((p) => ({ ...p, t: p.t + 600000 }));
  expect(liftCue([...onLift, ...idle, ...next])).toBeNull();
});

it("forgets the previous run after a manual pause, even when the GPS timestamps look continuous", () => {
  const paused = onLift.map((p) => ({ ...p, breakBefore: p.t === lift.startT + 10000 }));
  expect(liftCue(onLift)).not.toBeNull();
  expect(liftCue(paused)).toBeNull();
});
