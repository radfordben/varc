import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { analyzeSession } from "../src/analyze.ts";
import type { SessionInput } from "../src/domain.ts";
import { offsetLatLon } from "../src/geo.ts";
import { parseSessionInput } from "../src/parse.ts";

function slope(
  step: number,
  east = (_t: number) => 0,
  north = (t: number) => 6 * t,
  height = (t: number) => 2400 - 2 * t,
  seconds = 140,
): SessionInput {
  const geo = Array.from({ length: Math.floor(seconds / step) + 1 }, (_, i) => {
    const t = i * step;
    return {
      t: t * 1000,
      ...offsetLatLon(40, -100, north(t), east(t)),
      altitudeM: height(t),
      altitudeSource: "gps" as const,
      speedMps: null,
    };
  });
  return {
    id: "hill",
    name: "Hill",
    startedAt: 0,
    geo,
    motion: [],
    heart: [],
    watchTrack: [],
    recovery: null,
  };
}

it("ignores altitude drift at rest even when GPS wanders within a few metres", () => {
  const arc = (t: number) => 3 * Math.cos(t);
  const north = (t: number) => 3 * Math.sin(t);
  for (const rate of [-1, 1]) {
    const { day } = analyzeSession(slope(1, arc, north, (t) => 2400 + rate * t, 30));
    expect(day.liftCount).toBe(0);
    expect(day.runCount).toBe(0);
  }
});

it("distinguishes a short burst of dense fixes from a sustained sparse descent", () => {
  expect(analyzeSession(slope(0.25, undefined, undefined, undefined, 4)).day.runCount).toBe(0);
  expect(analyzeSession(slope(5, undefined, undefined, undefined, 30)).day.runCount).toBe(1);
});

it("does not score alternating lateral GPS noise as linked turns", () => {
  const session = slope(1, (t) => (t % 2 ? 1.5 : -1.5));
  const result = analyzeSession(session);
  expect(result.day.runCount).toBe(1);
  expect(result.turns).toHaveLength(0);
  expect(result.score.ready).toBe(false);
});

it("excludes a single returning GPS jump from the speed and turn estimates", () => {
  const result = analyzeSession(slope(1, (t) => (t === 70 ? 24 : 0)));
  expect(result.day.topSpeedMps).toBeCloseTo(6);
  expect(result.turns).toHaveLength(0);
});

const wave = (t: number) => 20 * Math.sin((Math.PI * t) / 7);

it.each([0.1, 0.5, 1, 2])("tracks ten full cross-slope cycles sampled every %s seconds", (step) => {
  const result = analyzeSession(slope(step, wave));
  expect(result.day.runCount).toBe(1);
  expect(result.turns).toHaveLength(20);
  expect(result.turns.filter((t) => t.direction === "left")).toHaveLength(10);
  expect(
    result.turns.every((t) =>
      t.direction === "right" ? t.headingChangeDeg > 0 : t.headingChangeDeg < 0,
    ),
  ).toBe(true);
});

it("retains sparse downhill distance without guessing turns between distant fixes", () => {
  const result = analyzeSession(slope(5, wave));
  expect(result.day.distanceM).toBeGreaterThan(800);
  expect(result.turns).toHaveLength(0);
  expect(result.score.ready).toBe(false);
});

it("withholds force estimates for a frozen sensor or one sample every six seconds", () => {
  const input = parseSessionInput(JSON.parse(readFileSync("public/fixtures/sample-day.json", "utf8")));
  const reference = analyzeSession({ ...input, motion: [] });
  for (const motion of [
    input.motion.map((m) => ({ ...m, ax: 0, ay: 0, az: 9.81 })),
    input.motion.filter((_, i) => i % 60 === 0),
  ]) {
    const result = analyzeSession({ ...input, motion });
    expect(result.score.value).toBe(reference.score.value);
    expect(result.motionUsed).toBe(false);
    expect(result.metrics.find((m) => m.id === "gForce")?.value).toBeNull();
  }
});

it("never smooths across a pause even when two fixes are only a second apart", () => {
  const input = slope(1, wave);
  input.geo[70].breakBefore = true;
  const result = analyzeSession(input);
  expect(result.day.runCount).toBe(2);
  expect(result.points.filter((p) => p.breakBefore).map((p) => p.t)).toEqual([70000]);
  expect(result.turns.every((t) => t.endT < 70000 || t.startT >= 70000)).toBe(true);
});

it("marks both missing time and implausible jumps for replay", () => {
  const input = slope(1);
  for (const p of input.geo.slice(30)) p.t += 20000;
  input.geo[60].lat += 1;
  const result = analyzeSession(input);
  expect(result.points.filter((p) => p.breakBefore).map((p) => p.t)).toEqual([50000, 80000, 81000]);
});

it("does not treat repeated metre-scale scatter at 5 Hz as turns or double the distance", () => {
  const noise = (t: number) => 2 * Math.sin(t * 7.1);
  const result = analyzeSession(slope(0.2, noise, (t) => 6 * t + noise(t + 1)));
  expect(result.day.runCount).toBe(1);
  expect(result.turns).toHaveLength(0);
  expect(result.day.distanceM).toBeLessThan(900);
  expect(result.day.distanceM).toBeGreaterThan(800);
});

it("estimates depth and turn radius from a 30 metre semicircle", () => {
  const angle = (t: number) => ((t - 1) * Math.PI) / 12;
  const input = slope(
    1,
    (t) => 30 * Math.sin(angle(t)),
    (t) => -30 * Math.cos(angle(t)),
    undefined,
    13,
  );
  const { turns } = analyzeSession(input);
  expect(turns).toHaveLength(1);
  expect(turns[0].direction).toBe("left");
  expect(turns[0].corridorM).toBeCloseTo(30, 1);
  expect(turns[0].radiusM).toBeCloseTo(30, 1);
});
