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
  return {
    t: asNumber(row.t, `geo[${index}].t`),
    lat: asNumber(row.lat, `geo[${index}].lat`),
    lon: asNumber(row.lon, `geo[${index}].lon`),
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
    t: asNumber(row.t, `motion[${index}].t`),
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
  return {
    t: asNumber(row.t, `heart[${index}].t`),
    bpm: asNumber(row.bpm, `heart[${index}].bpm`),
  };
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
    readiness:
      row.readiness === null || row.readiness === undefined
        ? null
        : asNumber(row.readiness, "recovery.readiness"),
    sleepScore:
      row.sleepScore === null || row.sleepScore === undefined
        ? null
        : asNumber(row.sleepScore, "recovery.sleepScore"),
    hrvMs:
      row.hrvMs === null || row.hrvMs === undefined ? null : asNumber(row.hrvMs, "recovery.hrvMs"),
  };
}

export function parseSessionInput(value: unknown): SessionInput {
  if (!value || typeof value !== "object") {
    throw new Error("Session file is not an object");
  }
  const row = value as Record<string, unknown>;
  const geo = Array.isArray(row.geo) ? row.geo.map(parseGeoSample) : [];
  if (geo.length < 2) {
    throw new Error("Session needs at least two GPS samples");
  }
  return {
    id: asString(row.id, "id"),
    name: asString(row.name, "name"),
    startedAt: asNumber(row.startedAt, "startedAt"),
    geo,
    motion: Array.isArray(row.motion) ? row.motion.map(parseMotionSample) : [],
    heart: Array.isArray(row.heart) ? row.heart.map(parseHeartSample) : [],
    recovery: parseRecovery(row.recovery),
    watchTrack: Array.isArray(row.watchTrack) ? row.watchTrack.map(parseGeoSample) : [],
  };
}

/** The browser can display untimed tracks. MCP analysis requires measured
 * times and elevations to avoid reporting synthetic speeds or vertical. */
export function parseGpx(
  xml: string,
  name = "Imported GPX",
  requireMeasurements = false,
): SessionInput {
  const geo: GeoSample[] = [];
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  let point: GeoSample | undefined;
  let text = "";
  let gpxNamespace = "";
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
    if (!point) return;
    if (path.length === 4 && field === "time") {
      point.t = Date.parse(text.trim());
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
      if (!Number.isFinite(point.t)) point.t = geo.length * 1000;
      geo.push(point);
      point = undefined;
    }
  });
  parser.write(xml).close();
  if (geo.length < 2) throw new Error("GPX file needs at least two track points");
  geo.sort((a, b) => a.t - b.t);
  if (requireMeasurements && geo.some((p, i) => i > 0 && p.t === geo[i - 1].t)) {
    throw new Error("GPX has duplicate timestamps. Export a single session with distinct times");
  }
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
  return {
    heart: Array.isArray(row.heart) ? row.heart.map(parseHeartSample) : [],
    track: Array.isArray(row.track) ? row.track.map(parseGeoSample) : [],
  };
}

export function parseOuraImport(value: unknown): RecoveryContext {
  const recovery = parseRecovery(value);
  if (!recovery) throw new Error("Oura file is empty");
  return recovery;
}
