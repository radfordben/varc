import { SaxesParser } from "saxes";
import type { GeoSample, HeartSample } from "./domain.ts";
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

function healthTime(value: string | undefined): number {
  if (!value) return NaN;
  return Date.parse(
    value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/, "$1T$2$3:$4"),
  );
}

async function readHealth(
  file: ArchiveMember,
  window: SessionWindow,
  heart: HeartSample[],
  routes: Set<string>,
): Promise<boolean> {
  const parser = new SaxesParser();
  let healthData = false;
  let route = false;
  let root = true;
  parser.on("opentag", ({ name, attributes }) => {
    if (root) {
      healthData = name === "HealthData";
      root = false;
    }
    if (!healthData) return;
    if (name === "Record" && attributes.type === "HKQuantityTypeIdentifierHeartRate") {
      const t = healthTime(attributes.startDate);
      if (!(t >= window.start && t <= window.end)) return;
      const bpm = Number(attributes.value);
      if (Number.isFinite(bpm) && bpm > 0) heart.push({ t, bpm });
    } else if (name === "WorkoutRoute") {
      const start = healthTime(attributes.startDate);
      const end = healthTime(attributes.endDate);
      route = !(end < window.start || start > window.end);
    } else if (route && name === "FileReference" && attributes.path) {
      routes.add(attributes.path.replace(/^\/+/, ""));
    }
  });
  parser.on("closetag", (tag) => {
    if (tag.name === "WorkoutRoute") route = false;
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
  const routes = new Set<string>();
  const blob = input instanceof Blob ? input : new Blob([new Uint8Array(input)]);
  const zip = isZip(new Uint8Array(await blob.slice(0, 4).arrayBuffer()));
  const files = zip
    ? await zipMembers(blob)
    : [{ name: filename, stream: async () => blob.stream() }];
  const documents = files.filter((file) => /(^|\/)export\.xml$/i.test(file.name));
  const candidates = documents.length
    ? documents
    : files.filter((file) => !zip || /\.xml$/i.test(file.name));
  for (const file of candidates) {
    if (await readHealth(file, window, heart, routes)) xmlFiles.push(file.name);
  }
  if (xmlFiles.length === 0) throw new Error("Select Apple Health export.xml or its original ZIP.");

  const filesByPath = new Map(files.map((file) => [file.name, file]));
  for (const path of routes) {
    const file = filesByPath.get(path) ?? files.find((entry) => entry.name.endsWith(`/${path}`));
    if (!file) {
      unread.push(`Workout route file ${path} was named in the export and was not in the archive.`);
      continue;
    }
    try {
      const text = await new Response(await file.stream()).text();
      const parsed = parseGpx(text, file.name, true);
      for (const point of parsed.geo) {
        if (point.t >= window.start && point.t <= window.end) track.push(point);
      }
      routeFiles.push(file.name);
    } catch {
      unread.push(`Could not read the workout route in ${path}.`);
    }
  }
  heart.sort((a, b) => a.t - b.t);
  track.sort((a, b) => a.t - b.t);
  return { heart, track, xmlFiles, routeFiles, unread };
}
