import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { analyzeSession } from "../src/analyze.ts";
import { coachRuns } from "../src/coach.ts";
import { entryFor } from "../src/logbook.ts";
import { parseSessionInput } from "../src/parse.ts";
import { trackSvg } from "../src/replay.ts";
import { readSlopes, slopesFiles } from "../src/slopes.ts";
import { writeStoredZip } from "../src/zip.ts";

const epoch = Date.parse("2020-01-10T12:00:00Z") / 1000;
function action(type: string, start: string, end: string) {
  return `<Action type="${type}" start="2020-01-10 13:${start} +0100" end="2020-01-10 13:${end} +0100" distance="220" vertical="55" topSpeed="8" avgSpeed="5"/>`;
}
const xml = `<Activity start="2020-01-10 13:00:00 +0100" end="2020-01-10 13:01:46 +0100" locationName="Test &amp; Hill" runCount="2" distance="453" vertical="115" topSpeed="8">
 ${action("Run", "00:00", "00:45")}
 ${action("Lift", "00:48", "01:00")}
 ${action("Run", "01:06", "01:45")}
</Activity>`;

const fixes = Array.from({ length: 36 }, (_, i) => i * 3)
  .filter((t) => t < 12 || t >= 36)
  .map((t) => `${epoch + t},${2 + t * 0.00002},1,${900 - t},0,${t === 9 ? 10 : 4}`);
function backup(metadata = xml, rows = fixes) {
  const encoder = new TextEncoder();
  return new Uint8Array(
    writeStoredZip([
      { name: "Metadata.xml", data: encoder.encode(metadata) },
      { name: "GPS.csv", data: encoder.encode(rows.join("\r\n")) },
    ]),
  );
}
const journal = { effort: null, note: "" };
describe("Slopes backups", () => {
  it("keeps activity totals, time zones and run identities across gaps and JSON exports", async () => {
    const input = await readSlopes(
      new Blob([
        backup(xml, [`${epoch - 120},2,1,910,0,0`, fixes[0], ...fixes, `${epoch + 180},2,1,860,0,0`]),
      ]),
    );
    expect(input.geo).toHaveLength(fixes.length);
    expect(input.name).toBe("Test & Hill");
    const a = analyzeSession(input);
    expect(a.day).toMatchObject({
      runCount: 2,
      liftCount: 1,
      verticalM: 115,
      distanceM: 453,
      topSpeedMps: 8,
    });
    expect(a.segments.map((s) => s.startT)).toEqual([0, 48, 66].map((s) => (epoch + s) * 1000));
    expect(a.segments[0].durationS).toBe(45);
    expect(a.day.durationS).toBe(106);
    expect(a.points.find((p) => p.t === (epoch + 63) * 1000)?.kind).toBe("idle");
    expect(a.points.find((p) => p.t === (epoch + 9) * 1000)?.speedUnavailable).toBe(true);
    expect(trackSvg(a.points, [], 0).match(/class="halo"/g)).toHaveLength(2);
    expect(trackSvg(a.points, [], 1).match(/class="halo"/g)).toHaveLength(1);
    expect(a.score.ready).toBe(false);
    const restored = parseSessionInput(JSON.parse(JSON.stringify(input)));
    expect(analyzeSession(restored).segments).toEqual(a.segments);
    const key = entryFor(input, a, journal, false).summary.key;
    expect(entryFor({ ...restored, name: "Retitled" }, a, journal, false).summary.key).toEqual(key);
  });

  it("keeps a short sample out of day scores and trends even with enough turns", () => {
    const input = parseSessionInput(
      JSON.parse(readFileSync(new URL("../public/fixtures/sample-day.json", import.meta.url), "utf8")),
    );
    const demo = analyzeSession(input);
    const geo = input.geo;
    const startT = geo[0].t,
      endT = geo.at(-1)!.t + 3600_000;
    const source = {
      ...demo.day,
      startT,
      endT,
      segments: [
        {
          ...demo.segments.find((s) => s.kind === "run")!,
          startT,
          endT,
          durationS: (endT - startT) / 1000,
        },
      ],
    };
    const session = { ...input, slopes: source };
    const a = analyzeSession(session);
    const [run] = coachRuns(a);
    expect(run.rhythm).not.toBeNull();
    expect(run.coverage).toBeLessThan(0.5);
    expect(a.score.value).toBeNull();
    expect(entryFor(session, a, journal, false).summary.rhythm).toBeNull();
  });

  it("loads native files from folders in ZIPs and isolates individual errors", async () => {
    const outer = new Uint8Array(
      writeStoredZip([
        { name: "__MACOSX/._day.slopes", data: backup() },
        { name: "day/info.txt", data: new Uint8Array() },
        { name: "day/test.SLOPES", data: backup() },
      ]),
    );
    const files = [
      new File(["invalid"], "bad.zip"),
      new File([outer], "archive.zip"),
      new File([backup()], "next.slopes"),
    ];
    const rows = [];
    for await (const item of slopesFiles(files)) rows.push(item);
    expect(rows.map((x) => x.name)).toEqual(["bad.zip", "test.SLOPES", "next.slopes"]);
    await expect(rows[0].load()).rejects.toThrow();
    for (const item of rows.slice(1))
      expect((await readSlopes(await item.load())).geo).toHaveLength(fixes.length);
  });

  it("rejects conflicting fixes, corrupt actions and missing runs", async () => {
    const read = (metadata: string, rows = fixes) => readSlopes(new Blob([backup(metadata, rows)]));
    await expect(read(xml, [fixes[1], ...fixes])).rejects.toThrow(/order/);
    await expect(read(xml, ["NaN,0,1,0", ...fixes])).rejects.toThrow(/GPS/);
    await expect(read(xml.replace("00:48", "00:42"))).rejects.toThrow(/overlapping/);
    await expect(read(xml.replace("13:00:00", "invalid"))).rejects.toThrow(/time/);
    await expect(read(xml.replace('runCount="2"', 'runCount="3"'))).rejects.toThrow(/run list/);
    await expect(read(xml.replace('distance="453"', 'distance="-1"'))).rejects.toThrow(/measurement/);
    const short = await read(xml, fixes.slice(0, 6));
    expect(() => analyzeSession(short)).toThrow(/few GPS/);
  });
});
