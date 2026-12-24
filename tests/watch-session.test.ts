import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeSession } from "../src/analyze.ts";
import { listAppleWorkouts } from "../src/apple-health.ts";
import { parseGpx, parseSessionInput, parseWatchImport, parseWatchSession } from "../src/parse.ts";
import { writeStoredZip } from "../src/zip.ts";

const start = Date.parse("2026-01-15T16:00:00Z");
const encode = (name: string, text: string) => ({ name, data: new TextEncoder().encode(text) });
const day = (day: number, second: number) => `2026-01-${day}T16:00:0${second}Z`;
const route = (dayNumber: number) =>
  `<gpx><trk><trkseg>${[0, 1, 2, 3].map((i) => `<trkpt lat="41" lon="-110.0${i}"><time>${day(dayNumber, i)}</time><ele>${2900 - i}</ele></trkpt>`).join("")}</trkseg></trk></gpx>`;
function workout(dayNumber: number, name: string, activity = "DownhillSkiing") {
  return `<Workout workoutActivityType="HKWorkoutActivityType${activity}" startDate="${day(dayNumber, 0)}" endDate="${day(dayNumber, 3)}">
      <WorkoutRoute><FileReference path="/workout-routes/${name}.gpx"/></WorkoutRoute>
    </Workout>`;
}
function archive(body: string) {
  return writeStoredZip([
    encode("apple_health_export/export.xml", `<HealthData>${body}</HealthData>`),
    encode("apple_health_export/workout-routes/new.gpx", route(15)),
    encode("apple_health_export/workout-routes/old.gpx", route(14)),
    encode("apple_health_export/workout-routes/broken.gpx", "broken"),
  ]);
}

describe("Start from Apple Health", () => {
  it("uses a linked route without an active session", async () => {
    const zip = new Blob([readFileSync("public/fixtures/sample-apple-health.zip")]);
    const workouts = await listAppleWorkouts(zip);
    expect(workouts).toHaveLength(1);
    expect(workouts[0]).toMatchObject({ start, name: "route_sample.gpx" });
    const session = await workouts[0].load();
    expect(session.geo).toHaveLength(855);
    expect(session.heart).toHaveLength(29);
    expect(analyzeSession(session)).toMatchObject({
      day: { runCount: 2, liftCount: 2 },
      watchTrackPresent: true,
    });
  });

  it("keeps routes independent, including after selecting a broken workout", async () => {
    const pulse = (time: string, bpm: number) =>
      `<Record type="HKQuantityTypeIdentifierHeartRate" startDate="${time}" value="${bpm}"/>`;
    const workouts = await listAppleWorkouts(
      archive(
        pulse(day(14, 2), 105) +
          pulse(day(15, 3), 120) +
          pulse("2026-01-15 09:00:00 -0700", 118) +
          pulse(day(15, 4), 130) +
          workout(14, "old", "Walking") +
          workout(15, "new") +
          workout(16, "broken") +
          workout(17, "missing"),
      ),
    );
    expect(workouts.map((w) => w.name)).toEqual(["broken.gpx", "new.gpx", "old.gpx"]);
    await expect(workouts[0].load()).rejects.toThrow();
    expect(workouts[1]).toMatchObject({ start, end: start + 3000, activity: "Downhill skiing" });
    const selected = await workouts[1].load();
    expect(selected.geo.map((p) => p.t)).toEqual([start, start + 1000, start + 2000, start + 3000]);
    expect(selected.heart).toEqual([
      { t: start, bpm: 118 },
      { t: start + 3000, bpm: 120 },
    ]);
    const earlier = await workouts[2].load();
    expect(earlier.heart.map((p) => p.bpm)).toEqual([105]);
    expect(earlier.id).not.toBe(selected.id);
  });

  it("rejects XML without route files and ignores unlinked GPX files", async () => {
    await expect(
      listAppleWorkouts(readFileSync("public/fixtures/sample-apple-health.xml")),
    ).rejects.toThrow(/ZIP/);
    await expect(listAppleWorkouts(archive(workout(15, "missing")))).rejects.toThrow(/route/i);
  });

  it("resolves a nested export with one matching route but rejects ambiguous copies", async () => {
    const xml = encode("export.xml", `<HealthData>${workout(15, "new")}</HealthData>`);
    const track = encode("backup/workout-routes/new.gpx", route(15));
    const nested = writeStoredZip([xml, track]);
    expect(await listAppleWorkouts(nested)).toHaveLength(1);
    const copies = writeStoredZip([xml, track, encode("other/workout-routes/new.gpx", route(14))]);
    await expect(listAppleWorkouts(copies)).rejects.toThrow();
  });

  it("uses route timestamps when the export omits workout dates", async () => {
    const [choice] = await listAppleWorkouts(
      archive('<WorkoutRoute><FileReference path="/workout-routes/new.gpx"/></WorkoutRoute>'),
    );
    expect(choice.start).toBeNull();
    const session = await choice.load();
    expect(session.startedAt).toBe(start);
    expect(session.heart).toEqual([]);
  });

  it("does not open a mismatched route as a different day's workout", async () => {
    const [choice] = await listAppleWorkouts(archive(workout(14, "new")));
    await expect(choice.load()).rejects.toThrow();
  });
});

describe("Start from Watch JSON", () => {
  const point = { lat: 40, lon: -110, t: start, altitudeM: 2700 };
  const next = { ...point, t: start + 2000, altitudeM: 2698 };

  it("orders timed fixes and clips heart rate to the actual track", () => {
    const session = parseWatchSession({
      track: [next, point, point],
      heart: [
        { t: start - 1, bpm: 100 },
        { t: start + 1000, bpm: 115 },
      ],
    });
    expect(session.geo.map((p) => p.t)).toEqual([start, start + 2000]);
    expect(session.heart).toEqual([{ t: start + 1000, bpm: 115 }]);
    expect(session.watchTrack).toEqual(session.geo);
  });

  it("requires timed elevation data only for standalone sessions", () => {
    const pulse = { heart: [{ t: start, bpm: 90 }] };
    expect(parseWatchImport(pulse).heart).toHaveLength(1);
    expect(() => parseWatchSession(pulse)).toThrow();
    expect(() => parseWatchSession({ track: [point, point] })).toThrow();
    expect(() => parseWatchSession({ track: [point, { ...next, t: null }] })).toThrow();
    expect(() => parseWatchSession({ track: [point, { ...next, altitudeM: null }] })).toThrow();
  });
});

it("keeps segment breaks after sorting, duplicate endpoints and JSON backup", () => {
  const point = (n: number) =>
    `<trkpt lat="40" lon="1"><time>${day(15, n)}</time><ele>${2600 - n}</ele></trkpt>`;
  const first = `<trkseg>${point(0)}${point(1)}</trkseg>`;
  const second = `<trkseg>${point(1)}${point(2)}${point(3)}</trkseg>`;
  const session = parseGpx(`<gpx><trk>${first}${second}</trk></gpx>`, "GPX", true);
  const backup = parseSessionInput(JSON.parse(JSON.stringify(session)));
  expect(backup.geo).toHaveLength(4);
  expect(backup.geo[2]).toMatchObject({ breakBefore: true });
  expect(backup.geo.filter((p) => "breakBefore" in p)).toHaveLength(1);
  const reversed = parseGpx(
    `<gpx><trk><trkseg>${point(3)}${point(2)}</trkseg>${first}</trk></gpx>`,
    "GPX",
    true,
  );
  expect(reversed.geo[2]).toMatchObject({ breakBefore: true });
});
