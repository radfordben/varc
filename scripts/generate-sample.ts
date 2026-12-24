import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { headingDeg, offsetLatLon, toRad } from "../src/geo.ts";
import { writeStoredZip } from "../src/zip.ts";
import type {
  GeoSample,
  HeartSample,
  MotionSample,
  RecoveryContext,
  SessionInput,
} from "../src/domain.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = join(root, "public", "fixtures");

const START = Date.parse("2026-01-15T16:00:00.000Z");
const BASE_LAT = 40.651;
const BASE_LON = -111.508;
const BASE_ALT = 2100;

type Phase =
  | { kind: "idle"; seconds: number }
  | { kind: "lift"; seconds: number; climbM: number; northM: number; eastM: number }
  | {
      kind: "run";
      seconds: number;
      dropM: number;
      northM: number;
      eastM: number;
      turns: number;
      amplitudeM: number;
      tempoSwings: number;
    };

const PHASES: Phase[] = [
  { kind: "idle", seconds: 20 },
  { kind: "lift", seconds: 180, climbM: 360, northM: 900, eastM: 80 },
  { kind: "idle", seconds: 15 },
  {
    kind: "run",
    seconds: 220,
    dropM: 360,
    northM: -820,
    eastM: 40,
    turns: 16,
    amplitudeM: 28,
    tempoSwings: 5,
  },
  { kind: "idle", seconds: 18 },
  { kind: "lift", seconds: 170, climbM: 330, northM: 860, eastM: -60 },
  { kind: "idle", seconds: 12 },
  {
    kind: "run",
    seconds: 200,
    dropM: 330,
    northM: -780,
    eastM: -30,
    turns: 14,
    amplitudeM: 24,
    tempoSwings: 3,
  },
  { kind: "idle", seconds: 20 },
];

function iso(t: number): string {
  return new Date(t).toISOString();
}

function build(): {
  session: SessionInput;
  gpx: string;
  watch: { heart: HeartSample[]; track: GeoSample[] };
  oura: RecoveryContext;
} {
  const geo: GeoSample[] = [];
  const motion: MotionSample[] = [];
  const heart: HeartSample[] = [];
  const watchTrack: GeoSample[] = [];

  let t = START;
  let lat = BASE_LAT;
  let lon = BASE_LON;
  let alt = BASE_ALT;
  let prevLat = lat;
  let prevLon = lon;

  for (const phase of PHASES) {
    const steps = phase.seconds;
    for (let i = 1; i <= steps; i += 1) {
      const frac = i / steps;
      const angle = phase.kind === "run"
        ? 2 * Math.PI * phase.turns * frac + 1.12 * Math.sin(2 * Math.PI * phase.tempoSwings * frac)
        : 0;
      let north = 0;
      let east = 0;
      let nextAlt = alt;
      if (phase.kind === "lift") {
        north = phase.northM * frac;
        east = phase.eastM * frac;
        nextAlt = alt + phase.climbM * frac;
      } else if (phase.kind === "run") {
        const along = frac;
        const wave = Math.sin(angle);
        north = phase.northM * along;
        east = phase.eastM * along + wave * phase.amplitudeM;
        nextAlt = alt - phase.dropM * along;
      }

      const originLat = lat;
      const originLon = lon;
      const next = offsetLatLon(originLat, originLon, north, east);
      const prev = geo.at(-1);
      const speed = prev
        ? Math.hypot(
            (next.lat - prev.lat) * 111_320,
            (next.lon - prev.lon) * 111_320 * Math.cos((next.lat * Math.PI) / 180),
          )
        : 0;
      const sample: GeoSample = {
        t,
        lat: next.lat,
        lon: next.lon,
        altitudeM: nextAlt,
        altitudeSource: "barometer",
        speedMps: speed,
      };
      geo.push(sample);
      watchTrack.push({
        ...sample,
        lat: next.lat + 0.00001,
        lon: next.lon - 0.00001,
        altitudeSource: "gps",
      });

      const heading = headingDeg(prevLat, prevLon, next.lat, next.lon);
      const yaw =
        phase.kind === "run"
          ? Math.cos(angle) * toRad(38)
          : 0;
      const turnG = phase.kind === "run" ? 0.35 + 0.25 * Math.abs(Math.sin(angle)) : 0.02;
      for (let m = 0; m < 10; m += 1) {
        const mt = t + m * 100;
        motion.push({
          t: mt,
          ax: turnG * 9.81 * Math.sin(toRad(heading)),
          ay: turnG * 9.81 * Math.cos(toRad(heading)),
          az: 0.05 * 9.81,
          gx: 0.01,
          gy: 0.01,
          gz: yaw,
        });
      }
      heart.push({
        t,
        bpm: phase.kind === "run" ? Math.round(134 + 20 * frac + 4 * Math.sin(frac * 15)) : phase.kind === "lift" ? 112 : 98,
      });

      prevLat = next.lat;
      prevLon = next.lon;
      t += 1000;
    }
    if (phase.kind === "lift") {
      const end = offsetLatLon(lat, lon, phase.northM, phase.eastM);
      lat = end.lat;
      lon = end.lon;
      alt += phase.climbM;
    } else if (phase.kind === "run") {
      const end = offsetLatLon(lat, lon, phase.northM, phase.eastM);
      lat = end.lat;
      lon = end.lon;
      alt -= phase.dropM;
    }
  }

  const session: SessionInput = {
    id: "sample-day",
    name: "Varc sample ski day",
    startedAt: START,
    geo,
    motion,
    heart,
    recovery: {
      source: "oura",
      readiness: 78,
      sleepScore: 81,
      hrvMs: 46,
    },
    watchTrack,
  };

  const gpxPoints = geo
    .map(
      (sample) =>
        `      <trkpt lat="${sample.lat.toFixed(7)}" lon="${sample.lon.toFixed(7)}"><ele>${sample.altitudeM?.toFixed(1)}</ele><time>${iso(sample.t)}</time></trkpt>`,
    )
    .join("\n");
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Varc sample, Slopes-style export" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>Varc sample ski day</name>
    <trkseg>
${gpxPoints}
    </trkseg>
  </trk>
</gpx>
`;

  return {
    session,
    gpx,
    watch: { heart, track: watchTrack },
    oura: session.recovery!,
  };
}

mkdirSync(fixtures, { recursive: true });
const built = build();
writeFileSync(join(fixtures, "sample-day.json"), `${JSON.stringify(built.session)}\n`);
writeFileSync(join(fixtures, "sample-day.gpx"), built.gpx);
writeFileSync(join(fixtures, "sample-watch.json"), `${JSON.stringify(built.watch)}\n`);
writeFileSync(join(fixtures, "sample-oura.json"), `${JSON.stringify(built.oura, null, 2)}\n`);
const ouraHeartRows = built.session.heart
  .filter((_, index) => index % 60 === 0)
  .map((sample) => `${new Date(sample.t).toISOString()},${sample.bpm},awake`);
writeFileSync(
  join(fixtures, "sample-oura-heartrate.csv"),
  `timestamp,bpm,source\n${ouraHeartRows.join("\n")}\n`,
);
writeFileSync(
  join(fixtures, "sample-oura-readiness.csv"),
  `day;score;timestamp\n2026-01-15;78;2026-01-15T08:00:00.000Z\n`,
);
writeFileSync(
  join(fixtures, "sample-oura-heartrate-api.json"),
  `${JSON.stringify({
    data: built.session.heart
      .filter((_, index) => index % 60 === 0)
      .map((sample) => ({
        timestamp: new Date(sample.t).toISOString(),
        bpm: sample.bpm,
        source: "awake",
      })),
  })}\n`,
);
const friendA = built.session.geo[220];
const friendB = built.session.geo[520];
writeFileSync(
  join(fixtures, "sample-friends.json"),
  `${JSON.stringify({
    friends: [
      { id: "alex", name: "Alex", lat: friendA.lat, lon: friendA.lon, t: friendA.t },
      { id: "sam", name: "Sam", lat: friendB.lat, lon: friendB.lon, t: friendB.t },
    ],
  })}\n`,
);
const encoder = new TextEncoder();
function appleDate(t: number): string {
  const date = new Date(t);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}
const heartRecords = built.session.heart
  .filter((_, index) => index % 30 === 0)
  .map(
    (sample) =>
      `  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Varc sample" sourceVersion="1.0" unit="count/min" creationDate="${appleDate(sample.t)}" startDate="${appleDate(sample.t)}" endDate="${appleDate(sample.t)}" value="${sample.bpm}">
   <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="1"/>
  </Record>`,
  )
  .join("\n");
const workoutStart = appleDate(built.session.geo[0]?.t ?? START);
const workoutEnd = appleDate(built.session.geo[built.session.geo.length - 1]?.t ?? START);
const appleXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 13 -->
<!ELEMENT WorkoutRoute ((MetadataEntry|FileReference)*)>
<!ATTLIST WorkoutRoute
  sourceName     CDATA #REQUIRED
  startDate      CDATA #REQUIRED
  endDate        CDATA #REQUIRED
>
<!ELEMENT FileReference EMPTY>
<!ATTLIST FileReference
  path           CDATA #REQUIRED
>
]>
<HealthData>
  <ExportDate value="${workoutEnd}"/>
${heartRecords}
  <Workout sourceName="Varc sample" startDate="${workoutStart}" endDate="${workoutEnd}">
    <WorkoutRoute sourceName="Varc sample" startDate="${workoutStart}" endDate="${workoutEnd}">
      <FileReference path="/workout-routes/route_sample.gpx"/>
    </WorkoutRoute>
  </Workout>
</HealthData>
`;
writeFileSync(join(fixtures, "sample-apple-health.xml"), appleXml);
writeFileSync(
  join(fixtures, "sample-apple-health.zip"),
  writeStoredZip([
    { name: "apple_health_export/export.xml", data: encoder.encode(appleXml) },
    { name: "apple_health_export/workout-routes/route_sample.gpx", data: encoder.encode(built.gpx) },
  ]),
);
const videoPath = join(fixtures, "sample-coach.webm");
if (!existsSync(videoPath)) {
  const ffmpeg = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1f4d3a:s=320x240:d=3",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=3",
      "-shortest",
      "-c:v",
      "libvpx",
      "-c:a",
      "libvorbis",
      videoPath,
    ],
    { encoding: "utf8" },
  );
  if (ffmpeg.status !== 0) {
    throw new Error(`ffmpeg failed to write sample coach video: ${ffmpeg.stderr}`);
  }
}
console.log(
  `Wrote sample day with ${built.session.geo.length} GPS points and ${built.session.motion.length} motion samples`,
);
