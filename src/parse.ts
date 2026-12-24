import { validateSlopes } from "./slopes.ts";
import { SaxesParser } from "saxes";
import type {
  AltitudeSource,
  GeoSample,
  HeartSample,
  MotionSample,
  RecoveryContext,
  SessionInput,
} from "./domain.ts";

function asNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Expected a number for ${label}`);
  }
  return value;
}

function timestamp(value: unknown, label: string): number {
  const t = asNumber(value, label);
  if (!Number.isFinite(new Date(t).getTime())) throw new Error(`Invalid time in ${label}`);
  return t;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected a string for ${label}`);
  }
  return value;
}

function parseAltitudeSource(value: unknown): AltitudeSource {
  if (value === "barometer" || value === "gps" || value === "none") return value;
  return "none";
}

function parseGeoSample(value: unknown, index: number): GeoSample {
  if (!value || typeof value !== "object") {
    throw new Error(`GPS sample ${index} is not an object`);
  }
  const row = value as Record<string, unknown>;
  const lat = asNumber(row.lat, `geo[${index}].lat`);
  const lon = asNumber(row.lon, `geo[${index}].lon`);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error(`GPS sample ${index} has invalid coordinates`);
  }
  return {
    t: timestamp(row.t, `geo[${index}].t`),
    ...(row.breakBefore === true ? { breakBefore: true } : {}),
    lat,
    lon,
    altitudeM:
      row.altitudeM === null || row.altitudeM === undefined
        ? null
        : asNumber(row.altitudeM, `geo[${index}].altitudeM`),
    altitudeSource: parseAltitudeSource(row.altitudeSource),
    speedMps:
      row.speedMps === null || row.speedMps === undefined
        ? null
        : asNumber(row.speedMps, `geo[${index}].speedMps`),
  };
}

function parseMotionSample(value: unknown, index: number): MotionSample {
  if (!value || typeof value !== "object") {
    throw new Error(`Motion sample ${index} is not an object`);
  }
  const row = value as Record<string, unknown>;
  return {
    t: timestamp(row.t, `motion[${index}].t`),
    ax: asNumber(row.ax, `motion[${index}].ax`),
    ay: asNumber(row.ay, `motion[${index}].ay`),
    az: asNumber(row.az, `motion[${index}].az`),
    gx: asNumber(row.gx, `motion[${index}].gx`),
    gy: asNumber(row.gy, `motion[${index}].gy`),
    gz: asNumber(row.gz, `motion[${index}].gz`),
  };
}

function parseHeartSample(value: unknown, index: number): HeartSample {
  if (!value || typeof value !== "object") {
    throw new Error(`Heart sample ${index} is not an object`);
  }
  const row = value as Record<string, unknown>;
  const bpm = asNumber(row.bpm, `heart[${index}].bpm`);
  if (bpm <= 0) throw new Error(`Heart sample ${index} has an invalid bpm`);
  return { t: timestamp(row.t, `heart[${index}].t`), bpm };
}

function optionalScore(value: unknown, label: string): number | null {
  if (value == null) return null;
  const score = asNumber(value, label);
  if (score < 0 || score > 100) throw new Error(`${label} must be between 0 and 100`);
  return score;
}

function parseRecovery(value: unknown): RecoveryContext | null {
  if (value === null || value === undefined) return null;
  if (!value || typeof value !== "object") {
    throw new Error("Recovery context is not an object");
  }
  const row = value as Record<string, unknown>;
  if (row.source !== "oura") {
    throw new Error("Recovery context must come from Oura");
  }
  return {
    source: "oura",
    readiness: optionalScore(row.readiness, "recovery.readiness"),
    sleepScore: optionalScore(row.sleepScore, "recovery.sleepScore"),
    hrvMs: row.hrvMs === null || row.hrvMs === undefined ? null : asNumber(row.hrvMs, "recovery.hrvMs"),
  };
}

function orderedGeo(geo: GeoSample[]): GeoSample[] {
  geo.sort((a, b) => a.t - b.t);
  return geo.filter((point, i) => {
    const previous = geo[i - 1];
    if (!previous || previous.t !== point.t) return true;
    if (
      previous.lat !== point.lat ||
      previous.lon !== point.lon ||
      previous.altitudeM !== point.altitudeM
    ) {
      throw new Error("Conflicting GPS samples share a timestamp. Export a single session.");
    }
    return false;
  });
}

export function parseSessionInput(value: unknown): SessionInput {
  if (!value || typeof value !== "object") {
    throw new Error("Session file is not an object");
  }
  const row = value as Record<string, unknown>;
  const geo = Array.isArray(row.geo) ? orderedGeo(row.geo.map(parseGeoSample)) : [];
  if (geo.length < 2) {
    throw new Error("Session needs at least two GPS samples");
  }
  return {
    ...(row.slopes !== undefined ? { slopes: validateSlopes(row.slopes, geo) } : {}),
    id: asString(row.id, "id"),
    name: asString(row.name, "name"),
    startedAt: timestamp(row.startedAt, "startedAt"),
    geo,
    motion: Array.isArray(row.motion) ? row.motion.map(parseMotionSample) : [],
    heart: Array.isArray(row.heart) ? row.heart.map(parseHeartSample) : [],
    recovery: parseRecovery(row.recovery),
    watchTrack: Array.isArray(row.watchTrack) ? row.watchTrack.map(parseGeoSample) : [],
  };
}

/** Browser and MCP analysis request measured times and elevations. */
export function parseGpx(xml: string, name = "Imported GPX", requireMeasurements = false): SessionInput {
  let geo: GeoSample[] = [];
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  let point: GeoSample | undefined;
  let text = "";
  let gpxNamespace = "";
  let untimed = 0;
  let segment = 0;
  const segmentIds = new Map<GeoSample, number>();
  const invalid = () => {
    throw new Error("Expected a well-formed GPX track");
  };
  parser.on("error", invalid);
  parser.on("doctype", invalid);
  parser.on("opentag", (tag) => {
    if (!path.length) {
      if (tag.local !== "gpx") invalid();
      gpxNamespace = tag.uri;
    }
    path.push(tag.uri === gpxNamespace ? tag.local : "");
    if (path.length > 64) invalid();
    if (path.length === 4 && path.join("/") === "gpx/trk/trkseg/trkpt") {
      const latText = tag.attributes.lat?.value.trim();
      const lonText = tag.attributes.lon?.value.trim();
      const lat = Number(latText);
      const lon = Number(lonText);
      if (
        !latText ||
        !lonText ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
      ) {
        throw new Error(`GPX point ${geo.length} has invalid coordinates`);
      }
      point = { lat, lon, t: NaN, altitudeM: null, altitudeSource: "none", speedMps: null };
    }
    text = "";
  });
  const append = (value: string) => {
    if (point && path.length === 5) text += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    const field = path.pop();
    if (field === "trkseg" && path.length === 2) segment++;
    if (!point) return;
    if (path.length === 4 && field === "time") {
      const time = text.trim();
      point.t = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/i.test(time) ? Date.parse(time) : NaN;
      if (!Number.isFinite(point.t)) throw new Error(`GPX point ${geo.length} has an invalid time`);
    }
    if (path.length === 4 && field === "ele" && text.trim() && Number.isFinite(Number(text))) {
      point.altitudeM = Number(text);
      point.altitudeSource = "gps";
    }
    if (path.length === 3 && field === "trkpt") {
      if (requireMeasurements && (!Number.isFinite(point.t) || point.altitudeM === null)) {
        throw new Error("Use a GPX export with a time and elevation on every track point");
      }
      if (!Number.isFinite(point.t)) {
        untimed++;
        point.t = geo.length * 1000;
      }
      if (segment) segmentIds.set(point, segment);
      geo.push(point);
      point = undefined;
    }
  });
  parser.write(xml).close();
  if (untimed > 0 && untimed < geo.length) throw new Error("GPX has missing timestamps");
  geo = orderedGeo(geo);
  if (segmentIds.size) {
    geo = geo.map((p, i) =>
      i && segmentIds.get(p) !== segmentIds.get(geo[i - 1]) ? { ...p, breakBefore: true } : p,
    );
  }
  if (geo.length < 2) throw new Error("GPX file needs at least two track points");
  return {
    id: `gpx-${geo[0].t}`,
    name,
    startedAt: geo[0].t,
    geo,
    motion: [],
    heart: [],
    recovery: null,
    watchTrack: [],
  };
}

export function parseWatchImport(value: unknown): {
  heart: HeartSample[];
  track: GeoSample[];
} {
  if (!value || typeof value !== "object") {
    throw new Error("Watch file is not an object");
  }
  const row = value as Record<string, unknown>;
  const heart = Array.isArray(row.heart) ? row.heart.map(parseHeartSample) : [];
  const track = Array.isArray(row.track) ? row.track.map(parseGeoSample) : [];
  if (!heart.length && !track.length) throw new Error("Watch file has no heart or track samples");
  return { heart, track };
}

export function parseWatchSession(value: unknown, name = "Apple Watch workout"): SessionInput {
  const { track, heart } = parseWatchImport(value);
  const geo = orderedGeo(track);
  if (geo.length < 2 || geo.some((p) => p.altitudeM === null)) {
    throw new Error(
      "Choose a Watch track with at least two timed GPS points and elevation. For heart rate alone, add it to a ski day.",
    );
  }
  const startedAt = geo[0].t;
  const end = geo.at(-1)!.t;
  return {
    id: `watch-${startedAt}`,
    name,
    startedAt,
    geo,
    watchTrack: geo,
    heart: heart.filter((p) => p.t >= startedAt && p.t <= end).sort((a, b) => a.t - b.t),
    recovery: null,
    motion: [],
  };
}

export function parseOuraImport(value: unknown): RecoveryContext {
  const recovery = parseRecovery(value);
  if (!recovery) throw new Error("Oura file is empty");
  return recovery;
}
