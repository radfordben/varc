import { SaxesParser } from "saxes";
import type { GeoSample, HeartSample, SessionInput } from "./domain.ts";
import { parseGpx } from "./parse.ts";
import { isZip, zipMembers, type ArchiveMember } from "./zip.ts";

export interface AppleHealthImport {
  heart: HeartSample[];
  track: GeoSample[];
  xmlFiles: string[];
  routeFiles: string[];
  unread: string[];
}

interface SessionWindow {
  start: number;
  end: number;
}

interface WorkoutInfo {
  start: number | null;
  end: number | null;
  activity: string;
}

export interface AppleWorkout extends WorkoutInfo {
  name: string;
  load(): Promise<SessionInput>;
}

function healthTime(value: string | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(
    value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/, "$1T$2$3:$4"),
  );
  return Number.isFinite(time) ? time : null;
}

function activityLabel(type?: string) {
  const label = type
    ?.replace(/^HKWorkoutActivityType/, "")
    .replace(/([a-z])([A-Z])/g, (_, a, b) => a + " " + b.toLowerCase());
  return label || "Workout";
}

interface Scan {
  window?: SessionWindow;
  heart?: HeartSample[];
  routes?: Map<string, WorkoutInfo>;
}

async function readHealth(file: ArchiveMember, { window, heart, routes }: Scan): Promise<boolean> {
  const parser = new SaxesParser();
  let healthData = false;
  let workout: WorkoutInfo | undefined;
  let route: WorkoutInfo | undefined;
  let root = true;
  parser.on("opentag", ({ name, attributes }) => {
    if (root) {
      healthData = name === "HealthData";
      root = false;
    }
    if (!healthData) return;
    if (heart && name === "Record" && attributes.type === "HKQuantityTypeIdentifierHeartRate") {
      const t = healthTime(attributes.startDate);
      if (t === null || (window && (t < window.start || t > window.end))) return;
      const bpm = Number(attributes.value);
      if (Number.isFinite(bpm) && bpm > 0) heart.push({ t, bpm });
    }
    if (!routes) return;
    if (name === "Workout") {
      workout = {
        activity: activityLabel(attributes.workoutActivityType),
        start: healthTime(attributes.startDate),
        end: healthTime(attributes.endDate),
      };
    } else if (name === "WorkoutRoute") {
      const start = healthTime(attributes.startDate) ?? workout?.start ?? null;
      const end = healthTime(attributes.endDate) ?? workout?.end ?? null;
      if (window && ((end !== null && end < window.start) || (start !== null && start > window.end)))
        return;
      route = { start, end, activity: workout?.activity ?? "Workout" };
    } else if (route && name === "FileReference" && attributes.path) {
      routes.set(attributes.path.replace(/^\.?\/+/, ""), route);
    }
  });
  parser.on("closetag", (tag) => {
    if (tag.name === "WorkoutRoute") route = undefined;
    if (tag.name === "Workout") workout = undefined;
  });

  const decoder = new TextDecoder();
  const reader = (await file.stream()).getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parser.write(decoder.decode(chunk.value, { stream: true }));
      if (!root && !healthData) return false;
    }
    parser.write(decoder.decode()).close();
    return healthData;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function healthFiles(input: Uint8Array | Blob, filename?: string) {
  const blob = input instanceof Blob ? input : new Blob([new Uint8Array(input)]);
  const zip = isZip(new Uint8Array(await blob.slice(0, 4).arrayBuffer()));
  if (!zip) {
    if (!filename) throw new Error("Choose the original Apple Health ZIP. The XML has no GPS files.");
    return {
      documents: [{ name: filename, stream: async () => blob.stream() }],
      routes: new Map<string, ArchiveMember>(),
    };
  }
  const files = await zipMembers(blob);
  const documents = files.filter((file) => /(^|\/)export\.xml$/i.test(file.name));
  const routes = new Map(files.filter((f) => /\.gpx$/i.test(f.name)).map((f) => [f.name, f]));
  return {
    documents: documents.length ? documents : files.filter((f) => /\.xml$/i.test(f.name)),
    routes,
  };
}

function routeFile(files: Map<string, ArchiveMember>, xml: string, path: string) {
  const local = files.get(xml.slice(0, xml.lastIndexOf("/") + 1) + path) ?? files.get(path);
  if (local) return local;
  let nested: ArchiveMember | undefined;
  for (const file of files.values()) {
    if (!file.name.endsWith(`/${path}`)) continue;
    if (nested) return;
    nested = file;
  }
  return nested;
}

async function loadGpx(file: ArchiveMember) {
  return parseGpx(await new Response(await file.stream()).text(), file.name, true);
}

export async function listAppleWorkouts(input: Blob | Uint8Array): Promise<AppleWorkout[]> {
  const files = await healthFiles(input);
  const choices: AppleWorkout[] = [];
  for (const document of files.documents) {
    const routes = new Map<string, WorkoutInfo>();
    if (!(await readHealth(document, { routes }))) continue;
    for (const [path, info] of routes) {
      const file = routeFile(files.routes, document.name, path);
      if (!file) continue;
      choices.push({
        ...info,
        name: path.split("/").at(-1)!,
        async load() {
          const session = await loadGpx(file);
          session.geo = session.geo.filter(
            (p) => (info.start === null || p.t >= info.start) && (info.end === null || p.t <= info.end),
          );
          if (session.geo.length < 2)
            throw new Error("This GPS file has no usable track within the workout time.");
          const start = session.geo[0].t;
          const end = session.geo.at(-1)!.t;
          await readHealth(document, { window: { start, end }, heart: session.heart });
          session.heart.sort((a, b) => a.t - b.t);
          session.id = `watch-${start}-${path}`;
          session.startedAt = start;
          session.watchTrack = session.geo;
          session.name =
            info.activity === "Workout" ? "Apple Watch workout" : `Apple Watch · ${info.activity}`;
          return session;
        },
      });
    }
  }
  if (!choices.length)
    throw new Error(
      "No GPS routes found. Choose a Health ZIP with linked workout routes or import a Slopes GPX.",
    );
  return choices.sort(
    (a, b) => (b.start ?? Number.MIN_SAFE_INTEGER) - (a.start ?? Number.MIN_SAFE_INTEGER),
  );
}

export async function parseAppleHealthExport(
  input: Uint8Array | Blob,
  filename: string,
  window: SessionWindow = { start: -Infinity, end: Infinity },
): Promise<AppleHealthImport> {
  const xmlFiles: string[] = [];
  const routeFiles: string[] = [];
  const track: GeoSample[] = [];
  const heart: HeartSample[] = [];
  const unread: string[] = [];
  const files = await healthFiles(input, filename);
  for (const document of files.documents) {
    const routes = new Map<string, WorkoutInfo>();
    if (!(await readHealth(document, { window, heart, routes }))) continue;
    xmlFiles.push(document.name);
    for (const path of routes.keys()) {
      const file = routeFile(files.routes, document.name, path);
      if (!file) {
        unread.push(`Workout route file ${path} was named in the export and was not in the archive.`);
        continue;
      }
      try {
        const parsed = await loadGpx(file);
        for (const point of parsed.geo) {
          if (point.t >= window.start && point.t <= window.end) track.push(point);
        }
        routeFiles.push(file.name);
      } catch {
        unread.push(`Could not read the workout route in ${path}.`);
      }
    }
  }
  if (xmlFiles.length === 0) throw new Error("Select Apple Health export.xml or its original ZIP.");
  heart.sort((a, b) => a.t - b.t);
  track.sort((a, b) => a.t - b.t);
  return { heart, track, xmlFiles, routeFiles, unread };
}
