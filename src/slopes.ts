import { SaxesParser } from "saxes";
import type { GeoSample, Segment, SessionInput, SlopesData, TrackPoint } from "./domain.ts";
import { zipMembers, type ArchiveMember } from "./zip.ts";

async function read(member: ArchiveMember, limit: number) {
  const reader = (await member.stream()).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error("Slopes file exceeds the import size limit.");
      chunks.push(new Uint8Array(value));
    }
    return new Blob(chunks);
  } finally {
    await reader.cancel();
  }
}

const MB = 1024 * 1024;
export async function* slopesFiles(files: File[]) {
  for (const file of files) {
    try {
      if (!/\.zip$/i.test(file.name)) {
        yield { name: file.name, load: async () => file };
        continue;
      }
      const members = await zipMembers(file);
      const recordings = members.filter(
        (m) => /\.slopes$/i.test(m.name) && !/(^|\/)(__MACOSX|[.])/.test(m.name),
      );
      if (!recordings.length) throw new Error("Choose a ZIP containing .slopes files.");
      for (const recording of recordings) {
        yield {
          name: recording.name.split("/").at(-1)!,
          load: () => read(recording, 32 * MB),
        };
      }
    } catch (error) {
      yield {
        name: file.name,
        load: async (): Promise<Blob> => {
          throw error;
        },
      };
    }
  }
}

function nonnegative(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error("Invalid Slopes measurement.");
  return value;
}

function stamp(s: string) {
  const t = Date.parse(
    s?.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/, "$1T$2$3:$4"),
  );
  if (!Number.isFinite(t)) throw new Error("Missing or invalid Slopes action time.");
  return t;
}

function stats(fields: Record<string, string>) {
  return {
    verticalM: nonnegative(Number(fields.vertical || NaN)),
    distanceM: nonnegative(Number(fields.distance || NaN)),
    topSpeedMps: nonnegative(Number(fields.topSpeed || NaN)),
  };
}

function metadata(xml: string) {
  const parser = new SaxesParser();
  const actions: Segment[] = [];
  let root: Record<string, string> | undefined;
  parser.on("doctype", () => {
    throw new Error("Unsupported Slopes XML.");
  });
  parser.on("opentag", ({ name, attributes }) => {
    if (!root) {
      if (name !== "Activity") throw new Error("Expected Slopes activity metadata.");
      root = attributes;
    } else if (name === "Action") {
      const kind = attributes.type?.toLowerCase();
      if (kind !== "run" && kind !== "lift") return;
      const startT = stamp(attributes.start),
        endT = stamp(attributes.end);
      actions.push({
        kind,
        startT,
        endT,
        ...stats(attributes),
        durationS: (endT - startT) / 1000,
        avgSpeedMps: Number(attributes.avgSpeed),
      });
    }
  });
  parser.write(xml).close();
  if (!root || !actions.length) throw new Error("This recording has no run or lift markers.");
  if (actions.filter((a) => a.kind === "run").length !== Number(root.runCount))
    throw new Error("Incomplete Slopes run list.");
  return {
    name: root.locationName?.trim() || "Slopes recording",
    slopes: { ...stats(root), startT: stamp(root.start), endT: stamp(root.end), segments: actions },
  };
}

export function validateSlopes(value: unknown, geo: GeoSample[]): SlopesData {
  const v = value as SlopesData;
  const totals = (row: SlopesData | Segment) => ({
    verticalM: nonnegative(row.verticalM),
    distanceM: nonnegative(row.distanceM),
    topSpeedMps: nonnegative(row.topSpeedMps),
  });
  if (!Array.isArray(v?.segments) || !v.segments.length || v.segments.length > geo.length)
    throw new Error("Incomplete Slopes activity.");
  if (
    !Number.isFinite(v.startT) ||
    !Number.isFinite(v.endT) ||
    v.endT <= v.startT ||
    v.startT > geo[0].t ||
    v.endT < geo[geo.length - 1].t
  )
    throw new Error("Invalid Slopes activity times.");
  let previous = -Infinity;
  const segments = v.segments.map((row) => {
    const { kind, startT, endT } = row;
    if (
      !["run", "lift"].includes(kind) ||
      !Number.isFinite(startT) ||
      !Number.isFinite(endT) ||
      startT < v.startT ||
      endT > v.endT ||
      startT <= previous ||
      endT <= startT
    )
      throw new Error("Invalid or overlapping Slopes actions.");
    previous = endT;
    return {
      kind,
      startT,
      endT,
      ...totals(row),
      durationS: (endT - startT) / 1000,
      avgSpeedMps: nonnegative(row.avgSpeedMps),
    };
  });
  return { ...totals(v), startT: v.startT, endT: v.endT, segments };
}

export async function readSlopes(file: Blob): Promise<SessionInput> {
  const members = await zipMembers(file);
  const get = (name: string) => {
    const found = members.filter((m) => m.name.split("/").at(-1) === name);
    if (found.length !== 1) throw new Error("Expected a Slopes backup with GPS.csv and Metadata.xml.");
    return found[0];
  };
  const activity = metadata(await (await read(get("Metadata.xml"), 2 * MB)).text());
  const csv = await (await read(get("GPS.csv"), 32 * MB)).text();
  const { startT, endT } = activity.slopes;
  const geo: GeoSample[] = [];
  for (const line of csv.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.split(",");
    const [seconds, lat, lon, altitudeM, , speed] = fields.map((n) => (n.trim() ? Number(n) : NaN));
    const t = Math.round(seconds * 1000);
    if (
      !Number.isFinite(new Date(t).getTime()) ||
      !Number.isFinite(altitudeM) ||
      !(Math.abs(lat) <= 90) ||
      !(Math.abs(lon) <= 180)
    )
      throw new Error("Invalid Slopes GPS fix.");
    // Some files include GPS fixes recorded outside the saved activity.
    if (t < startT || t > endT) continue;
    const last = geo.at(-1);
    if (last && last.t === t && lat === last.lat && lon === last.lon && altitudeM === last.altitudeM)
      continue;
    if (last && last.t >= t) throw new Error("Slopes GPS times are out of order or conflict.");
    geo.push({
      t,
      lat,
      lon,
      altitudeM,
      altitudeSource: "gps",
      speedMps: speed >= 0 && speed <= 45 ? speed : null,
    });
  }
  if (geo.length < 2) throw new Error("This recording needs at least two GPS fixes.");
  return {
    name: activity.name,
    id: "slopes-" + startT,
    startedAt: startT,
    geo,
    slopes: validateSlopes(activity.slopes, geo),
    motion: [],
    heart: [],
    recovery: null,
    watchTrack: [],
  };
}

export function applySlopes(points: TrackPoint[], segments: Segment[]) {
  let i = 0,
    run = -1;
  for (const point of points) point.kind = "idle";
  for (const segment of segments) {
    if (segment.kind === "run") run++;
    while (i < points.length && points[i].t < segment.startT) i++;
    const start = i;
    while (i < points.length && points[i].t <= segment.endT) {
      points[i].kind = segment.kind;
      if (segment.kind === "run") {
        points[i].runIndex = run;
        if (points[i].speedMps > segment.topSpeedMps) points[i].speedUnavailable = true;
      }
      i++;
    }
    if (segment.kind === "run" && i - start < 2)
      throw new Error("A Slopes run has too few GPS fixes to replay.");
  }
}
