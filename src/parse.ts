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
      row.hrvMs === null || row.hrvMs === undefined
        ? null
        : asNumber(row.hrvMs, "recovery.hrvMs"),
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
    watchTrack: Array.isArray(row.watchTrack)
      ? row.watchTrack.map(parseGeoSample)
      : [],
  };
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}="([^"]+)"`));
  return match ? match[1] : null;
}

function inner(block: string, tag: string): string | null {
  const match = block.match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`));
  return match ? match[1].trim() : null;
}

export function parseGpx(xml: string, name = "Imported GPX"): SessionInput {
  const blocks = xml.match(/<trkpt\b[\s\S]*?<\/trkpt>/g) ?? [];
  if (blocks.length < 2) {
    throw new Error("GPX file needs at least two track points");
  }
  const geo: GeoSample[] = blocks.map((block, index) => {
    const latText = attr(block, "lat");
    const lonText = attr(block, "lon");
    if (!latText || !lonText) {
      throw new Error(`GPX point ${index} is missing lat or lon`);
    }
    const lat = Number(latText);
    const lon = Number(lonText);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error(`GPX point ${index} has invalid coordinates`);
    }
    const eleText = inner(block, "ele");
    const timeText = inner(block, "time");
    const altitudeM = eleText === null ? null : Number(eleText);
    const t = timeText ? Date.parse(timeText) : index * 1000;
    if (!Number.isFinite(t)) {
      throw new Error(`GPX point ${index} has an invalid time`);
    }
    return {
      t,
      lat,
      lon,
      altitudeM: altitudeM !== null && Number.isFinite(altitudeM) ? altitudeM : null,
      altitudeSource: altitudeM !== null && Number.isFinite(altitudeM) ? "gps" : "none",
      speedMps: null,
    };
  });
  geo.sort((a, b) => a.t - b.t);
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
