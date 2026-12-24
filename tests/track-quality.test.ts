import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { analyzeSession } from "../src/analyze.ts";
import type { GeoSample, SessionInput } from "../src/domain.ts";
import { parseSessionInput } from "../src/parse.ts";

function descent(): SessionInput {
  const geo = Array.from({ length: 80 }, (_, i): GeoSample => ({
    t: 1000 * i,
    lat: 0.00005 * i,
    lon: 0,
    altitudeM: 2500 - 2 * i,
    altitudeSource: "gps",
    speedMps: null,
  }));
  return {
    id: "slope",
    name: "Slope",
    startedAt: 0,
    geo,
    motion: [],
    heart: [],
    recovery: null,
    watchTrack: [],
  };
}

function sample(): SessionInput {
  return parseSessionInput(JSON.parse(readFileSync("public/fixtures/sample-day.json", "utf8")));
}

it("bridges short elevation dropouts without descending to sea level", () => {
  const input = descent();
  for (const point of input.geo.slice(25, 36)) point.altitudeM = null;
  const { day } = analyzeSession(input);
  expect(day.runCount).toBe(1);
  expect(day.verticalM).toBeGreaterThan(140);
  expect(day.verticalM).toBeLessThanOrEqual(158);
  expect(day.liftCount).toBe(0);
});

it("excludes travel across a suspended recording from both descents", () => {
  const input = descent();
  for (const point of input.geo.slice(40)) {
    point.t += 600000;
    point.lat += 0.02;
    point.altitudeM = (point.altitudeM ?? 0) - 600;
  }
  const { day, segments } = analyzeSession(input);
  expect(day.durationS).toBe(679);
  expect(day.runCount).toBe(2);
  expect(day.distanceM).toBeLessThan(445);
  expect(day.verticalM).toBeLessThan(158);
  expect(segments.filter((s) => s.kind === "run").every((s) => s.durationS < 40)).toBe(true);
});

it("ignores implausible jumps and derives speed for missing or invalid device readings", () => {
  const input = descent();
  for (const point of input.geo) point.speedMps = -1;
  input.geo[20].lat = 1.5;
  input.geo[35].speedMps = 9999;
  const { day } = analyzeSession(input);
  expect(day.distanceM).toBeGreaterThan(380);
  expect(day.distanceM).toBeLessThan(445);
  expect(day.topSpeedMps).toBeCloseTo(5.56, 2);
});

it("does not include lift vibrations in downhill motion or score", () => {
  const input = sample();
  const lift = input.startedAt + 480000;
  input.motion = input.motion.filter((s) => s.t >= lift && s.t < lift + 60000);
  const analysis = analyzeSession(input);
  expect(analysis.motionUsed).toBe(false);
  expect(analysis.score.value).toBe(analyzeSession({ ...input, motion: [] }).score.value);
  for (const id of ["terrain", "airCount", "airTime", "gForce"]) {
    expect(analysis.metrics.find((m) => m.id === id)?.value).toBeNull();
  }
});

it("withholds the previous run's advice when a final descent has no turns", () => {
  const input = sample();
  const final = descent().geo.map((p) => ({ ...p, t: p.t + input.startedAt + 1200000 }));
  input.geo.push(...final);
  const analysis = analyzeSession(input);
  expect(analysis.day.runCount).toBe(3);
  expect(analysis.chairliftTip).toBeNull();
});

it("does not reward a handful of motion samples as full-day turn coverage", () => {
  const input = sample();
  const gps = analyzeSession({ ...input, motion: [] });
  const start = gps.turns[0].startT;
  input.motion = input.motion.filter((p) => p.t >= start && p.t < start + 15000);
  const result = analyzeSession(input);
  expect(result.metrics.find((m) => m.id === "gForce")?.value).toBeGreaterThan(0);
  expect(result.score.value).toBe(gps.score.value);
});

it("leaves airtime unmeasured when the signal lacks a gravity reference", () => {
  const input = sample();
  const result = analyzeSession(input);
  for (const id of ["airCount", "airTime"]) {
    expect(result.metrics.find((m) => m.id === id)?.fidelity).toBe("unavailable");
  }
});

it("keeps top speed scoped to skiing even when the approach is faster", () => {
  const input = descent();
  input.geo.unshift(
    ...Array.from({ length: 30 }, (_, i) => ({
      ...input.geo[0],
      t: (i - 30) * 1000,
      lat: (i - 30) * 0.0003,
      speedMps: 33,
    })),
  );
  expect(analyzeSession(input).day.topSpeedMps).toBeCloseTo(5.56, 2);
});

it("does not smooth a large altitude glitch across adjacent fixes", () => {
  const input = descent();
  input.geo[40].altitudeM = 0;
  const { day } = analyzeSession(input);
  expect(day.verticalM).toBeLessThan(158);
  expect(day.verticalM).toBeGreaterThan(110);
  expect(day.liftCount).toBe(0);
});

it("keeps a lengthy gap in altitude coverage out of the descent", () => {
  const input = descent();
  for (const p of input.geo.slice(30, 50)) p.altitudeM = null;
  const { day } = analyzeSession(input);
  expect(day.runCount).toBe(2);
  expect(day.verticalM).toBeLessThan(120);
  expect(day.verticalM).toBeGreaterThan(90);
  expect(day.liftCount).toBe(0);
});

it("rejects a speed spike well above the measured displacement", () => {
  const input = descent();
  input.geo[35].speedMps = 40;
  expect(analyzeSession(input).day.topSpeedMps).toBeCloseTo(5.56, 2);
});

it("excludes a one-second 50 m GPS jump from peak speed", () => {
  const input = descent();
  input.geo[30].lon += 0.00045;
  expect(analyzeSession(input).day.topSpeedMps).toBeCloseTo(5.56, 2);
});

it("does not report measured zeroes when elevation is absent", () => {
  const input = descent();
  for (const p of input.geo) p.altitudeM = null;
  const result = analyzeSession(input);
  expect(result.altitudeSource).toBe("none");
  expect(result.skiingDetected).toBe(false);
  expect(result.score.ready).toBe(false);
  for (const id of ["distance", "vertical", "topSpeed"]) {
    const metric = result.metrics.find((m) => m.id === id);
    expect(metric?.value).toBeNull();
    expect(metric?.fidelity).toBe("unavailable");
  }
});
