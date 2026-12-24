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

// Heuristics for recreational tracks. A break starts a fresh smoothing window.
const MAX_GAP_MS = 15_000;
const MAX_SPEED_MPS = 45;
const MAX_VERTICAL_MPS = 30;

function fillBriefDropouts(geo: GeoSample[]): (number | null)[] {
  const heights = geo.map(point => point.altitudeM);
  let last = -1;
  for (let i = 0; i < heights.length; i++) {
    const height = heights[i];
    if (height === null) continue;
    if (last >= 0 && i > last + 1) {
      const dt = geo[i].t - geo[last].t;
      const from = heights[last]!;
      if (dt > 0 && dt <= MAX_GAP_MS) {
        for (let j = last + 1; j < i; j++) {
          heights[j] = from + (height - from) * ((geo[j].t - geo[last].t) / dt);
        }
      }
    }
    last = i;
  }
  return heights;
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
  const heights = fillBriefDropouts(geo);
  const points: TrackPoint[] = [];
  let start = 0;
  for (let i = 0; i < geo.length; i++) {
    const prev = geo[i - 1];
    const curr = geo[i];
    const dt = prev ? (curr.t - prev.t) / 1000 : 0;
    const speed = dt > 0 ? haversineM(prev.lat, prev.lon, curr.lat, curr.lon) / dt : 0;
    const height = heights[i] ?? 0;
    const contiguous = dt > 0 && dt * 1000 <= MAX_GAP_MS && speed <= MAX_SPEED_MPS
      && (heights[i] === null) === (heights[i - 1] === null)
      && Math.abs(height - (heights[i - 1] ?? 0)) <= MAX_VERTICAL_MPS * dt;
    if (!contiguous && i > start) {
      classifySection(points.slice(start, i));
      start = i;
    }
    const measured = curr.speedMps;
    // Over longer intervals the chord between fixes can cut across several turns.
    const useMeasured = measured !== null && measured >= 0 && measured <= MAX_SPEED_MPS
      && (dt > 2 || measured <= speed + 10);
    const speedMps = useMeasured ? measured : speed;
    points.push({
      t: curr.t,
      lat: curr.lat,
      lon: curr.lon,
      altitudeM: height,
      speedMps: contiguous ? speedMps : 0,
      headingDeg: contiguous ? headingDeg(prev.lat, prev.lon, curr.lat, curr.lon) : 0,
      verticalSpeedMps: 0,
      kind: "idle",
    });
  }
  classifySection(points.slice(start));
  return points;
}

function classifySection(points: TrackPoint[]): void {
  if (points.length < 2) return;
  const heights = smooth(points.map(p => p.altitudeM), 3);
  points[0].headingDeg = points[1].headingDeg;
  const kinds: SegmentKind[] = ["idle"];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const dt = (p.t - points[i - 1].t) / 1000;
    p.verticalSpeedMps = (heights[i] - heights[i - 1]) / dt;
    const kind = classify(p.verticalSpeedMps, p.speedMps);
    const flatApproach = kind === "run" && kinds[i - 1] !== "run" && p.altitudeM >= points[i - 1].altitudeM;
    kinds.push(flatApproach ? "idle" : kind);
  }
  const merged = mergeShort(kinds, 8);
  for (let i = 0; i < points.length; i++) {
    points[i].kind = merged[i];
    points[i].altitudeM = heights[i];
  }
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
    for (const turn of detectRunTurns(points.slice(start, i), motion)) turns.push(turn);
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

function pitchDeg({ distanceM, verticalM }: Pick<Segment, "distanceM" | "verticalM">): number | null {
  return distanceM < 1 ? null : toDeg(Math.atan2(verticalM, distanceM));
}

function downhillMotion(motion: MotionSample[], runs: Segment[]): MotionSample[] {
  let index = 0;
  return motion.filter(sample => {
    while (index < runs.length && sample.t > runs[index].endT) index++;
    return index < runs.length && sample.t >= runs[index].startT;
  });
}

function altitudeSourceOf(geo: GeoSample[]): AltitudeSource | "mixed" {
  const sources = new Set<AltitudeSource>();
  for (const point of geo) {
    if (point.altitudeM !== null && point.altitudeSource !== "none") sources.add(point.altitudeSource);
  }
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
  if (left.length && right.length && left.length + right.length === turnCount) {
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
  if (turns.length < MIN_TURNS_FOR_SCORE) return null;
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
  const orderedMotion = input.motion.some((m, i) => i > 0 && m.t < input.motion[i - 1].t)
    ? [...input.motion].sort((a, b) => a.t - b.t)
    : input.motion;
  const motion = downhillMotion(orderedMotion, runs);
  const turns = detectTurns(points, motion);
  const durationS =
    points.length > 1 ? (points[points.length - 1].t - points[0].t) / 1000 : 0;
  const distanceM = runs.reduce((sum, run) => sum + run.distanceM, 0);
  const verticalM = runs.reduce((sum, run) => sum + run.verticalM, 0);
  const topSpeedMps = runs.reduce((max, run) => Math.max(max, run.topSpeedMps), 0);
  const day = {
    distanceM,
    verticalM,
    topSpeedMps,
    durationS,
    runCount: runs.length,
    liftCount: lifts.length,
  };
  const skiingDetected = runs.length > 0;
  const pitch = pitchDeg(day);
  const terrain = motion.length < 20 ? null : stdev(motion.map(m => Math.hypot(m.ax, m.ay, m.az)));
  const left = turns.filter((turn) => turn.direction === "left");
  const right = turns.filter((turn) => turn.direction === "right");
  const motionUsed = motion.length > 0;
  const radii = turns.map((turn) => turn.radiusM).filter((value): value is number => value !== null);
  const corridors = turns
    .map((turn) => turn.corridorM)
    .filter((value): value is number => value !== null);
  const peakG = turns
    .map((turn) => turn.peakG)
    .filter((value): value is number => value !== null);

  const runFidelity = skiingDetected ? "match" : "unavailable";
  const metrics: Metric[] = [
    metric("distance", "Distance", skiingDetected ? day.distanceM : null, "m", runFidelity, "From GPS on ski runs."),
    metric("vertical", "Vertical", skiingDetected ? day.verticalM : null, "m", runFidelity, "Descent on ski runs."),
    metric(
      "topSpeed",
      "Top speed",
      skiingDetected ? day.topSpeedMps * 3.6 : null,
      "km/h",
      runFidelity,
      "Highest GPS speed on a detected run.",
    ),
    metric(
      "turns",
      "Turn count",
      turns.length > 0 ? turns.length : null,
      "turns",
      turns.length > 0 ? "approximate" : "unavailable",
      "Counted from GPS heading changes. Pocket yaw is coarser than boot yaw.",
    ),
    metric(
      "gForce",
      "Peak turn G",
      peakG.length ? peakG.reduce((a, b) => Math.max(a, b)) : null,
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
    metric("airCount", "Air events", null, "jumps", "unavailable", "Requires a known gravity reference."),
    metric("airTime", "Total air", null, "s", "unavailable", "Requires a known gravity reference."),
  ];

  const score = scoreFromTurns(turns);
  const last = runs.at(-1);
  const lastRunTurns = last ? turns.filter(turn => turn.startT >= last.startT) : [];
  const lastPitch = last ? pitchDeg(last) : null;
  const chairliftTip = pickTip(lastRunTurns, lastPitch);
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
