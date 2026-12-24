import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAppleHealthExport } from "../src/apple-health.ts";
import { parseOuraExport } from "../src/oura.ts";
import { parseGpx, parseSessionInput, parseWatchImport } from "../src/parse.ts";
import { writeStoredZip } from "../src/zip.ts";

const start = Date.parse("2026-01-15T16:00:00Z");
const window = { start, end: start + 60000 };
const file = (name: string, text: string) => ({ name, data: new TextEncoder().encode(text) });

describe("Apple Health ski session", () => {
  it("accepts a file directly and keeps only samples inside the ski window", async () => {
    const archive = new Blob([readFileSync("public/fixtures/sample-apple-health.zip")]);
    const result = await parseAppleHealthExport(archive, "export.zip", window);
    expect(result.heart.map((row) => row.t)).toEqual([start, start + 30000, window.end]);
    expect(result.track).toHaveLength(61);
    expect(result.track[0].t).toBe(start);
    expect(result.track.at(-1)?.t).toBe(window.end);
  });

  it("ignores unrelated files and routes from earlier workouts", async () => {
    const xml = `<HealthData>
      <Record type="HKQuantityTypeIdentifierHeartRate" startDate="2026-01-15 09:00:01 -0700" value="119"/>
      <Record type="HKQuantityTypeIdentifierHeartRate" startDate="2026-01-15 09:00:05 -0700" value=""/>
      <Record type="HKQuantityTypeIdentifierHeartRate" startDate="2026-01-16 09:00:01 -0700" value="120"/>
      <FileReference path="not-a-workout.csv"/>
      <WorkoutRoute startDate="2024-02-14 06:00:00 +0000" endDate="2024-02-14 07:10:00 +0000">
        <FileReference path="/workout-routes/old.gpx"/>
      </WorkoutRoute>
    </HealthData>`;
    const archive = writeStoredZip([
      file("apple_health_export/export.xml", xml),
      file("apple_health_export/export_cda.xml", "unrelated clinical data"),
      file("apple_health_export/workout-routes/old.gpx", "bad track"),
    ]);
    const result = await parseAppleHealthExport(archive, "export.zip", window);
    expect(result.heart).toEqual([{ t: start + 1000, bpm: 119 }]);
    expect(result.unread).toEqual([]);
    expect(result.routeFiles).toEqual([]);
  });

  it("keeps heart rate and reports an unusable referenced GPX", async () => {
    const xml = readFileSync("public/fixtures/sample-apple-health.xml", "utf8");
    const archive = writeStoredZip([
      file("export.xml", xml),
      file("workout-routes/route_sample.gpx", "bad track"),
    ]);
    const result = await parseAppleHealthExport(archive, "export.zip", window);
    expect(result.heart).toHaveLength(3);
    expect(result.track).toEqual([]);
    expect(result.unread.join(" ")).toContain("route_sample.gpx");
  });

  it("streams a large heart-rate export without spreading readings onto the call stack", async () => {
    const row =
      '<Record type="HKQuantityTypeIdentifierHeartRate" startDate="2025-01-01 16:01:00 +0000" value="110"/>';
    const xml = `<HealthData>${row.repeat(130000)}${row.replace("2025-01-01", "2026-01-15")}</HealthData>`;
    const result = await parseAppleHealthExport(file("export.xml", xml).data, "export.xml", window);
    expect(result.heart).toEqual([{ t: window.end, bpm: 110 }]);
  }, 15000);

  it("does not accept unrelated XML documents as a health import", async () => {
    await expect(
      parseAppleHealthExport(file("doc.xml", "<Document/>").data, "doc.xml"),
    ).rejects.toThrow();
  });
});

describe("Oura exports", () => {
  it.each(["", "-1", "110"])("rejects a bad readiness score %s", (value) => {
    expect(() => parseOuraExport("day,score\n2026-01-15," + value, "r.csv")).toThrow();
  });
  it("does not treat a blank reading as zero bpm", () => {
    expect(() => parseOuraExport("timestamp,bpm\n2026-01-15T16:00:00Z,", "hr.csv")).toThrow();
  });
  it("reads a later valid API value after a missing readiness result", () => {
    const data = [
      { day: "2026-01-14", score: null },
      { day: "2026-01-15", score: 82 },
    ];
    expect(parseOuraExport(JSON.stringify({ data }), "", "2026-01-15").recovery?.readiness).toBe(
      82,
    );
  });
});

describe("Imported tracks", () => {
  const data = {
    id: "ski",
    name: "Ski",
    startedAt: start,
    geo: [
      { t: start + 1000, lat: 42, lon: 17 },
      { t: start, lat: 42, lon: 17 },
    ],
  };
  it("orders coordinates by recorded time before matching other data", () => {
    expect(parseSessionInput(data).geo.map((p) => p.t)).toEqual([start, start + 1000]);
  });
  it("rejects out-of-range coordinates and unusable Watch payloads", () => {
    expect(() =>
      parseSessionInput({ ...data, geo: [...data.geo, { t: start + 2000, lat: 95, lon: 17 }] }),
    ).toThrow();
    expect(() => parseWatchImport({})).toThrow();
    expect(() => parseWatchImport({ heart: [{ t: start, bpm: -5 }] })).toThrow();
  });
  it("never mixes synthetic timestamps with measured ones", () => {
    const xml = `<gpx><trk><trkseg><trkpt lat='1' lon='2'/><trkpt lat='1' lon='3'><time>2026-01-15T16:00:00Z</time></trkpt></trkseg></trk></gpx>`;
    expect(() => parseGpx(xml)).toThrow();
  });
});

it("drops duplicate segment endpoints but rejects different fixes at the same time", () => {
  const a = "<trkpt lat='42' lon='17'><ele>2128</ele><time>2026-01-15T16:00:00Z</time></trkpt>";
  const b = a.replace("16:00:00", "16:00:01");
  const xml = `<gpx><trk><trkseg>${a}</trkseg><trkseg>${a}${b}</trkseg></trk></gpx>`;
  expect(parseGpx(xml, "one", true).geo).toHaveLength(2);
  expect(() => parseGpx(xml.replace("lat='42'", "lat='43'"), "two", true)).toThrow();
  expect(() => parseGpx(xml.replace("2026-01-15T16:00:00Z", "0"), "three", true)).toThrow();
});

it("does not apply dated recovery from the wrong day", () => {
  const text = JSON.stringify({ source: "oura", readiness: 72, day: "2026-01-14" });
  expect(() => parseOuraExport(text, "", "2026-01-15")).toThrow();
});
