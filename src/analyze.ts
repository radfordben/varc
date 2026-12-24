import {
  MIN_TURNS_FOR_SCORE,
  SCORE_DISCLAIMER,
  SCORE_NAME,
  type AltitudeSource,
  type GeoSample,
  type Metric,
  type MotionSample,
  type Segment,
  type SegmentKind,
  type SessionAnalysis,
  type SessionInput,
  type TrackPoint,
  type Turn,
  type TurnDirection,
} from "./domain.ts";
import {
  clamp,
  haversineM,
  headingDeg,
  headingDeltaDeg,
  mean,
  stdev,
  toDeg,
} from "./geo.ts";

function altitudeOf(sample: GeoSample, fallback: number): number {
  return sample.altitudeM ?? fallback;
}

function smooth(values: number[], radius: number): number[] {
  return values.map((_, index) => {
    const start = Math.max(0, index - radius);
    const end = Math.min(values.length - 1, index + radius);
    let sum = 0;
    for (let i = start; i <= end; i += 1) sum += values[i];
    return sum / (end - start + 1);
  });
}

function classify(verticalSpeedMps: number, speedMps: number): SegmentKind {
  if (verticalSpeedMps > 0.35 && speedMps < 8) return "lift";
  if (verticalSpeedMps < -0.4 && speedMps > 2) return "run";
  return "idle";
}

function mergeShort(kinds: SegmentKind[], minLen: number): SegmentKind[] {
  const merged = [...kinds];
  let i = 0;
  while (i < merged.length) {
    let j = i + 1;
    while (j < merged.length && merged[j] === merged[i]) j += 1;
    if (j - i < minLen && i > 0) {
      const fill = merged[i - 1];
      for (let k = i; k < j; k += 1) merged[k] = fill;
    }
    i = j;
  }
  return merged;
}

function buildPoints(geo: GeoSample[]): TrackPoint[] {
  const altitudes = geo.map((sample, index) =>
    altitudeOf(sample, index === 0 ? 0 : altitudeOf(geo[index - 1], 0)),
  );
  const smoothAlt = smooth(altitudes, 3);
  const raw: TrackPoint[] = [];
  for (let i = 0; i < geo.length; i += 1) {
    const prev = geo[Math.max(0, i - 1)];
    const curr = geo[i];
    const dt = Math.max(0.001, (curr.t - prev.t) / 1000);
    const distance = i === 0 ? 0 : haversineM(prev.lat, prev.lon, curr.lat, curr.lon);
    const speed = curr.speedMps ?? distance / dt;
    const vertical = i === 0 ? 0 : (smoothAlt[i] - smoothAlt[i - 1]) / dt;
    raw.push({
      t: curr.t,
      lat: curr.lat,
      lon: curr.lon,
      altitudeM: smoothAlt[i],
      speedMps: speed,
      headingDeg: i === 0 ? 0 : headingDeg(prev.lat, prev.lon, curr.lat, curr.lon),
      verticalSpeedMps: vertical,
      kind: "idle",
    });
  }
  if (raw.length > 1) raw[0].headingDeg = raw[1].headingDeg;
  const kinds = mergeShort(
    raw.map((point) => classify(point.verticalSpeedMps, point.speedMps)),
    8,
  );
  return raw.map((point, index) => ({ ...point, kind: kinds[index] }));
}

function segmentStats(points: TrackPoint[], kind: SegmentKind): Segment[] {
  const segments: Segment[] = [];
  let i = 0;
  while (i < points.length) {
    if (points[i].kind !== kind) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < points.length && points[j].kind === kind) j += 1;
    const slice = points.slice(i, j);
    let distanceM = 0;
    let descentM = 0;
    let climbM = 0;
    let topSpeedMps = 0;
    for (let k = 1; k < slice.length; k += 1) {
      distanceM += haversineM(
        slice[k - 1].lat,
        slice[k - 1].lon,
        slice[k].lat,
        slice[k].lon,
      );
      const dAlt = slice[k].altitudeM - slice[k - 1].altitudeM;
      if (dAlt < 0) descentM += -dAlt;
      else climbM += dAlt;
      topSpeedMps = Math.max(topSpeedMps, slice[k].speedMps);
    }
    const durationS = Math.max(0, (slice[slice.length - 1].t - slice[0].t) / 1000);
    segments.push({
      kind,
      startT: slice[0].t,
      endT: slice[slice.length - 1].t,
      distanceM,
      verticalM: kind === "lift" ? climbM : descentM,
      durationS,
      topSpeedMps,
      avgSpeedMps: durationS > 0 ? distanceM / durationS : 0,
    });
    i = j;
  }
  return segments;
}

function detectTurns(points: TrackPoint[], motion: MotionSample[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i < points.length;) {
    if (points[i].kind !== "run") {
      i++;
      continue;
    }
    const start = i;
    while (i < points.length && points[i].kind === "run") i++;
    turns.push(...detectRunTurns(points.slice(start, i), motion));
  }
  return turns;
}

function detectRunTurns(runPoints: TrackPoint[], motion: MotionSample[]): Turn[] {
  if (runPoints.length < 6) return [];
  const turns: Turn[] = [];
  let start = 0;
  let lastSign = 0;
  for (let i = 1; i < runPoints.length; i += 1) {
    const delta = headingDeltaDeg(runPoints[i - 1].headingDeg, runPoints[i].headingDeg);
    const sign = delta > 4 ? 1 : delta < -4 ? -1 : 0;
    if (sign !== 0 && lastSign !== 0 && sign !== lastSign && i - start >= 3) {
      const slice = runPoints.slice(start, i + 1);
      turns.push(makeTurn(slice, lastSign > 0 ? "right" : "left", motion));
      start = i;
    }
    if (sign !== 0) lastSign = sign;
  }
  if (runPoints.length - start >= 4 && lastSign !== 0) {
    turns.push(
      makeTurn(
        runPoints.slice(start),
        lastSign > 0 ? "right" : "left",
        motion,
      ),
    );
  }
  return turns.filter((turn) => Math.abs(turn.headingChangeDeg) >= 25);
}

function makeTurn(
  slice: TrackPoint[],
  direction: TurnDirection,
  motion: MotionSample[],
): Turn {
  let headingChangeDeg = 0;
  let arcM = 0;
  for (let i = 1; i < slice.length; i += 1) {
    headingChangeDeg += headingDeltaDeg(slice[i - 1].headingDeg, slice[i].headingDeg);
    arcM += haversineM(slice[i - 1].lat, slice[i - 1].lon, slice[i].lat, slice[i].lon);
  }
  const headingRad = Math.abs(headingChangeDeg) * (Math.PI / 180);
  const radiusM = headingRad > 0.2 ? arcM / headingRad : null;
  const chord = haversineM(
    slice[0].lat,
    slice[0].lon,
    slice[slice.length - 1].lat,
    slice[slice.length - 1].lon,
  );
  const corridorM = Math.max(0, arcM - chord);
  // Locate this turn in a full ski day without rescanning every motion
  // sample per turn. Samples are ordered once in analyzeSession.
  let low = 0;
  let high = motion.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (motion[mid].t < slice[0].t) low = mid + 1;
    else high = mid;
  }
  let peakG: number | null = null;
  for (let i = low; i < motion.length && motion[i].t <= slice[slice.length - 1].t; i++) {
    const sample = motion[i];
    peakG = Math.max(peakG ?? 0, Math.hypot(sample.ax, sample.ay, sample.az) / 9.81);
  }
  return {
    startT: slice[0].t,
    endT: slice[slice.length - 1].t,
    direction,
    peakG,
    radiusM,
    corridorM,
    headingChangeDeg,
  };
}

function runPitchDeg(points: TrackPoint[]): number | null {
  let horiz = 0;
  let drop = 0;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i - 1].kind !== "run" || points[i].kind !== "run") continue;
    horiz += haversineM(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
    drop += Math.max(0, points[i - 1].altitudeM - points[i].altitudeM);
  }
  if (horiz < 1) return null;
  return toDeg(Math.atan2(drop, horiz));
}

function terrainHint(motion: MotionSample[], points: TrackPoint[]): number | null {
  if (motion.length < 20) return null;
  const runTimes = points.filter((point) => point.kind === "run");
  if (runTimes.length === 0) return null;
  const start = runTimes[0].t;
  const end = runTimes[runTimes.length - 1].t;
  const mags = motion
    .filter((sample) => sample.t >= start && sample.t <= end)
    .map((sample) => Math.hypot(sample.ax, sample.ay, sample.az));
  if (mags.length < 20) return null;
  return stdev(mags);
}

function airStats(
  motion: MotionSample[],
  points: TrackPoint[],
): { count: number; totalS: number } | null {
  if (motion.length < 20) return null;
  const runTimes = points.filter((point) => point.kind === "run");
  if (runTimes.length === 0) return { count: 0, totalS: 0 };
  const start = runTimes[0].t;
  const end = runTimes[runTimes.length - 1].t;
  let count = 0;
  let totalS = 0;
  let open: number | null = null;
  let sawLoad = false;
  for (const sample of motion) {
    if (sample.t < start || sample.t > end) continue;
    const g = Math.hypot(sample.ax, sample.ay, sample.az) / 9.81;
    if (g >= 0.8) sawLoad = true;
    if (sawLoad && g < 0.35) {
      if (open === null) open = sample.t;
    } else if (open !== null) {
      const dur = (sample.t - open) / 1000;
      if (dur >= 0.3) {
        count += 1;
        totalS += dur;
      }
      open = null;
    }
  }
  return { count, totalS };
}

function altitudeSourceOf(geo: GeoSample[]): AltitudeSource | "mixed" {
  const sources = new Set(
    geo.map((sample) => sample.altitudeSource).filter((source) => source !== "none"),
  );
  if (sources.size === 0) return "none";
  if (sources.size > 1) return "mixed";
  return [...sources][0];
}

function scoreFromTurns(turns: Turn[]): SessionAnalysis["score"] {
  const turnCount = turns.length;
  if (turnCount < MIN_TURNS_FOR_SCORE) {
    return {
      value: null,
      name: SCORE_NAME,
      disclaimer: SCORE_DISCLAIMER,
      turnCount,
      ready: false,
    };
  }
  const durations = turns.map((turn) => (turn.endT - turn.startT) / 1000);
  const rhythm = clamp(100 - (stdev(durations) / Math.max(0.2, mean(durations))) * 80, 0, 100);
  const shape = clamp(
    mean(turns.map((turn) => Math.min(100, Math.abs(turn.headingChangeDeg)))),
    0,
    100,
  );
  // A GPS-only track provides no evidence for either force or force balance.
  const components = [rhythm, shape];
  const forces = (side: TurnDirection) => turns
    .filter(turn => turn.direction === side)
    .map(turn => turn.peakG)
    .filter((g): g is number => g !== null);
  const left = forces("left");
  const right = forces("right");
  if (left.length && right.length) {
    const difference = Math.abs(mean(left) - mean(right));
    const balance = 100 * (1 - difference / Math.max(mean(left), mean(right), 0.1));
    const intensity = clamp(mean([...left, ...right]) * 80, 0, 100);
    components.push(balance, intensity);
  }
  const value = Math.round(2 * mean(components));
  return {
    value: clamp(value, 0, 200),
    name: SCORE_NAME,
    disclaimer: SCORE_DISCLAIMER,
    turnCount,
    ready: true,
  };
}

function pickTip(turns: Turn[], pitch: number | null): string | null {
  if (turns.length === 0) return null;
  const left = turns.filter((turn) => turn.direction === "left").length;
  const right = turns.filter((turn) => turn.direction === "right").length;
  if (Math.abs(left - right) >= 3) {
    return "Your left and right body turns did not match in count. On the next run, finish each turn before starting the other side.";
  }
  const durations = turns.map((turn) => (turn.endT - turn.startT) / 1000);
  if (stdev(durations) > 1.4) {
    return "Turn rhythm varied. Keep a steady count from one turn to the next.";
  }
  if (pitch !== null && pitch > 18) {
    return "This pitch was steep for the day. Keep the upper body quiet and let the skis finish across the slope.";
  }
  return "Keep the same rhythm on the next run. Look ahead to the next turn before you finish this one.";
}

function storyOf(analysis: {
  day: SessionAnalysis["day"];
  score: SessionAnalysis["score"];
  skiingDetected: boolean;
}): string {
  if (!analysis.skiingDetected) {
    return "No ski run was detected in this recording.";
  }
  const km = (analysis.day.distanceM / 1000).toFixed(2);
  const vert = Math.round(analysis.day.verticalM);
  const top = (analysis.day.topSpeedMps * 3.6).toFixed(1);
  const scoreText = analysis.score.ready
    ? `${analysis.score.name} ${analysis.score.value}. ${analysis.score.disclaimer}.`
    : `${analysis.score.name} needs ${MIN_TURNS_FOR_SCORE} detected turns. ${analysis.score.disclaimer}.`;
  return `You skied ${analysis.day.runCount} runs and rode ${analysis.day.liftCount} lifts. Distance ${km} km. Vertical ${vert} m. Top speed ${top} km/h. ${scoreText}`;
}

function metric(
  id: string,
  label: string,
  value: number | null,
  unit: string,
  fidelity: Metric["fidelity"],
  note: string,
): Metric {
  return { id, label, value, unit, fidelity, note };
}

export function analyzeSession(input: SessionInput): SessionAnalysis {
  const points = buildPoints(input.geo);
  const runs = segmentStats(points, "run");
  const lifts = segmentStats(points, "lift");
  const idle = segmentStats(points, "idle");
  const segments = [...runs, ...lifts, ...idle].sort((a, b) => a.startT - b.startT);
  const motion = input.motion.some((m, i) => i > 0 && m.t < input.motion[i - 1].t)
    ? [...input.motion].sort((a, b) => a.t - b.t)
    : input.motion;
  const turns = detectTurns(points, motion);
  const durationS =
    points.length > 1 ? (points[points.length - 1].t - points[0].t) / 1000 : 0;
  const distanceM = runs.reduce((sum, run) => sum + run.distanceM, 0);
  const verticalM = runs.reduce((sum, run) => sum + run.verticalM, 0);
  const topSpeedMps = points.reduce((max, point) => Math.max(max, point.speedMps), 0);
  const day = {
    distanceM,
    verticalM,
    topSpeedMps,
    durationS,
    runCount: runs.length,
    liftCount: lifts.length,
  };
  const pitch = runPitchDeg(points);
  const terrain = terrainHint(motion, points);
  const air = airStats(motion, points);
  const left = turns.filter((turn) => turn.direction === "left");
  const right = turns.filter((turn) => turn.direction === "right");
  const motionUsed = input.motion.length > 0;
  const radii = turns.map((turn) => turn.radiusM).filter((value): value is number => value !== null);
  const corridors = turns
    .map((turn) => turn.corridorM)
    .filter((value): value is number => value !== null);
  const peakG = turns
    .map((turn) => turn.peakG)
    .filter((value): value is number => value !== null);

  const metrics: Metric[] = [
    metric("distance", "Distance", day.distanceM, "m", "match", "From GPS on ski runs."),
    metric("vertical", "Vertical", day.verticalM, "m", "match", "Descent on ski runs."),
    metric(
      "topSpeed",
      "Top speed",
      day.topSpeedMps * 3.6,
      "km/h",
      "match",
      "From GPS speed.",
    ),
    metric(
      "turns",
      "Turn count",
      motionUsed || turns.length > 0 ? turns.length : null,
      "turns",
      turns.length > 0 ? "approximate" : "unavailable",
      "Counted from GPS heading changes. Pocket yaw is coarser than boot yaw.",
    ),
    metric(
      "gForce",
      "Peak turn G",
      peakG.length ? Math.max(...peakG) : null,
      "g",
      peakG.length ? "approximate" : "unavailable",
      "Phone or pocket acceleration, not boot acceleration.",
    ),
    metric(
      "leftTurns",
      "Left body turns",
      turns.length ? left.length : null,
      "turns",
      turns.length ? "approximate" : "unavailable",
      "Body turn direction from heading. This is not left-ski versus right-ski.",
    ),
    metric(
      "rightTurns",
      "Right body turns",
      turns.length ? right.length : null,
      "turns",
      turns.length ? "approximate" : "unavailable",
      "Body turn direction from heading. This is not left-ski versus right-ski.",
    ),
    metric(
      "radius",
      "Mean turn radius",
      radii.length ? mean(radii) : null,
      "m",
      radii.length ? "approximate" : "unavailable",
      "From GPS arc length and heading change.",
    ),
    metric(
      "corridor",
      "Mean turn corridor",
      corridors.length ? mean(corridors) : null,
      "m",
      corridors.length ? "approximate" : "unavailable",
      "GPS path length minus the chord. Coarser than boot yaw.",
    ),
    metric(
      "pitch",
      "Slope pitch",
      pitch,
      "deg",
      pitch === null ? "unavailable" : "approximate",
      "From altitude drop over GPS distance. No crowd pitch map.",
    ),
    metric(
      "terrain",
      "Terrain roughness",
      terrain,
      "m/s² sd",
      terrain === null ? "unavailable" : "approximate",
      "Phone motion standard deviation during runs. Not a labeled groomer, bump, or powder class.",
    ),
    metric(
      "airCount",
      "Air events",
      air ? air.count : null,
      "jumps",
      air ? "approximate" : "unavailable",
      "Low phone-g windows. Pocket airtime is not boot airtime.",
    ),
    metric(
      "airTime",
      "Total air",
      air ? air.totalS : null,
      "s",
      air ? "approximate" : "unavailable",
      "Sum of low phone-g windows.",
    ),
  ];

  const score = scoreFromTurns(turns);
  const skiingDetected = runs.length > 0;
  const lastRunTurns = turns.filter((turn) => {
    const last = runs[runs.length - 1];
    return last ? turn.startT >= last.startT && turn.endT <= last.endT + 1000 : false;
  });
  const chairliftTip = skiingDetected ? pickTip(lastRunTurns.length ? lastRunTurns : turns, pitch) : null;
  const heartAvgBpm = input.heart.length ? mean(input.heart.map((sample) => sample.bpm)) : null;
  const heartMaxBpm = input.heart.length
    ? input.heart.reduce((max, sample) => Math.max(max, sample.bpm), -Infinity)
    : null;

  const analysis: SessionAnalysis = {
    inputName: input.name,
    points,
    segments,
    turns,
    day,
    metrics,
    score,
    chairliftTip,
    story: "",
    skiingDetected,
    heartAvgBpm,
    heartMaxBpm,
    recovery: input.recovery,
    altitudeSource: altitudeSourceOf(input.geo),
    motionUsed,
    watchTrackPresent: input.watchTrack.length > 0,
  };
  analysis.story = storyOf(analysis);
  return analysis;
}

export function formatMetric(metricValue: Metric): string {
  if (metricValue.value === null) return "unavailable";
  if (metricValue.unit === "m" && metricValue.value >= 1000) {
    return `${(metricValue.value / 1000).toFixed(2)} km`;
  }
  if (Number.isInteger(metricValue.value)) return `${metricValue.value} ${metricValue.unit}`;
  return `${metricValue.value.toFixed(1)} ${metricValue.unit}`;
}
