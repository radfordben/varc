import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeSession } from "../src/analyze.ts";
import { parseAppleHealthExport } from "../src/apple-health.ts";
import { parseCrewSnapshot } from "../src/crew.ts";
import { parseOuraExport } from "../src/oura.ts";
import { parseGpx, parseOuraImport, parseSessionInput, parseWatchImport } from "../src/parse.ts";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "fixtures");

function loadSample() {
  return parseSessionInput(JSON.parse(readFileSync(join(fixtures, "sample-day.json"), "utf8")));
}

describe("sample ski day", () => {
  it("splits two runs and two lifts and reports day stats", () => {
    const analysis = analyzeSession(loadSample());
    expect(analysis.skiingDetected).toBe(true);
    expect(analysis.day.runCount).toBe(2);
    expect(analysis.day.liftCount).toBe(2);
    expect(analysis.day.distanceM).toBeGreaterThan(1000);
    expect(analysis.day.verticalM).toBeGreaterThan(500);
    expect(analysis.day.topSpeedMps).toBeGreaterThan(5);
    expect(analysis.points.length).toBeGreaterThan(100);
  });

  it("approximates turns and labels the phone score as not Ski:IQ", () => {
    const analysis = analyzeSession(loadSample());
    expect(analysis.turns.length).toBeGreaterThanOrEqual(8);
    expect(analysis.score.ready).toBe(true);
    expect(analysis.score.name).toBe("Varc run score");
    expect(analysis.score.disclaimer).toBe("Custom approximation, not Ski:IQ");
    expect(analysis.score.value).toBeGreaterThan(0);
    expect(analysis.chairliftTip).toBeTruthy();
    expect(analysis.story).toContain("Custom approximation, not Ski:IQ");
  });

  it("does not emit edge angle or ski similarity metrics", () => {
    const analysis = analyzeSession(loadSample());
    const ids = analysis.metrics.map((metric) => metric.id);
    const labels = analysis.metrics.map((metric) => metric.label.toLowerCase()).join(" ");
    expect(ids).not.toContain("edgeAngle");
    expect(ids).not.toContain("edgingSimilarity");
    expect(labels).not.toContain("edge angle");
    expect(labels).not.toContain("similarity");
    expect(analysis.metrics.find((metric) => metric.id === "gForce")?.fidelity).toBe(
      "approximate",
    );
  });

  it("keeps Watch heart rate and Oura recovery as context", () => {
    const analysis = analyzeSession(loadSample());
    expect(analysis.heartAvgBpm).toBeGreaterThan(90);
    expect(analysis.recovery?.source).toBe("oura");
    expect(analysis.watchTrackPresent).toBe(true);
  });
});

describe("Slopes-style GPX import", () => {
  it("splits runs and lifts from GPS and leaves G-force unavailable", () => {
    const gpx = parseGpx(readFileSync(join(fixtures, "sample-day.gpx"), "utf8"));
    const analysis = analyzeSession(gpx);
    expect(analysis.day.runCount).toBe(2);
    expect(analysis.day.liftCount).toBe(2);
    expect(analysis.motionUsed).toBe(false);
    expect(analysis.metrics.find((metric) => metric.id === "gForce")?.value).toBeNull();
    expect(analysis.metrics.find((metric) => metric.id === "gForce")?.fidelity).toBe(
      "unavailable",
    );
  });

  it("rejects a GPX file with too few points", () => {
    expect(() => parseGpx("<gpx></gpx>")).toThrow(/two track points/);
  });
});

describe("friends on the mountain", () => {
  it("loads two sample friends with map coordinates", () => {
    const crew = parseCrewSnapshot(
      JSON.parse(readFileSync(join(fixtures, "sample-friends.json"), "utf8")),
    );
    expect(crew.friends).toHaveLength(2);
    expect(crew.friends[0]?.name).toBe("Alex");
    expect(crew.friends[1]?.name).toBe("Sam");
    expect(crew.friends.every((friend) => Number.isFinite(friend.lat))).toBe(true);
  });
});

describe("optional Watch and Oura files", () => {
  it("parses the sample Watch and Oura fixtures", () => {
    const watch = parseWatchImport(
      JSON.parse(readFileSync(join(fixtures, "sample-watch.json"), "utf8")),
    );
    const oura = parseOuraImport(
      JSON.parse(readFileSync(join(fixtures, "sample-oura.json"), "utf8")),
    );
    expect(watch.heart.length).toBeGreaterThan(10);
    expect(watch.track.length).toBeGreaterThan(10);
    expect(oura.readiness).toBe(78);
  });

  it("reads documented Oura CSV heart rate and readiness exports", () => {
    const heart = parseOuraExport(
      readFileSync(join(fixtures, "sample-oura-heartrate.csv"), "utf8"),
      "sample-oura-heartrate.csv",
    );
    const ready = parseOuraExport(
      readFileSync(join(fixtures, "sample-oura-readiness.csv"), "utf8"),
      "sample-oura-readiness.csv",
    );
    const api = parseOuraExport(
      readFileSync(join(fixtures, "sample-oura-heartrate-api.json"), "utf8"),
      "sample-oura-heartrate-api.json",
    );
    expect(heart.heart.length).toBeGreaterThan(5);
    expect(heart.heart[0]?.bpm).toBeGreaterThan(80);
    expect(ready.recovery?.readiness).toBe(78);
    expect(api.heart.length).toBe(heart.heart.length);
  });

  it("reads heart rate and the referenced workout route from the sample Apple Health export", async () => {
    const zip = new Uint8Array(readFileSync(join(fixtures, "sample-apple-health.zip")));
    const xml = new Uint8Array(readFileSync(join(fixtures, "sample-apple-health.xml")));
    const fromZip = await parseAppleHealthExport(zip, "sample-apple-health.zip");
    const fromXml = await parseAppleHealthExport(xml, "sample-apple-health.xml");
    expect(fromZip.xmlFiles.some((name) => name.endsWith("export.xml"))).toBe(true);
    expect(fromZip.routeFiles.some((name) => name.endsWith("route_sample.gpx"))).toBe(true);
    expect(fromZip.track.length).toBeGreaterThan(10);
    expect(fromZip.heart.length).toBeGreaterThan(5);
    expect(fromZip.heart[0]?.bpm).toBeGreaterThan(40);
    expect(fromXml.xmlFiles.length).toBe(1);
    expect(fromXml.heart.length).toBe(fromZip.heart.length);
    expect(fromXml.track).toEqual([]);
    expect(fromXml.unread.some((note) => note.includes("route_sample.gpx"))).toBe(true);
  });
});

it("keeps every estimated turn within one downhill segment", () => {
  const analysis = analyzeSession(loadSample());
  const runs = analysis.segments.filter(s => s.kind === "run");
  for (const turn of analysis.turns) {
    expect(runs.some(run => turn.startT >= run.startT && turn.endT <= run.endT)).toBe(true);
  }
});

it("keeps the same peak G when motion records arrive out of order", () => {
  const input = loadSample();
  const expected = analyzeSession(input).turns.map(turn => turn.peakG);
  input.motion.reverse();
  expect(analyzeSession(input).turns.map(turn => turn.peakG)).toEqual(expected);
});
