import { applySlopes } from "./slopes.ts";
import {
  MIN_TURN_COVERAGE,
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
import { clamp, haversineM, headingDeg, headingDeltaDeg, mean, stdev, toDeg, toRad } from "./geo.ts";

// Heuristics for recreational tracks. A break starts a fresh smoothing window.
const MAX_GAP_MS = 15_000;
const MAX_SPEED_MPS = 45;
const MAX_VERTICAL_MPS = 30;
const MAX_TURN_GAP_MS = 2500;
const MIN_ARC_DEG = 25;

function fillBriefDropouts(geo: GeoSample[]): (number | null)[] {
  const heights = geo.map((point) => point.altitudeM);
  let last = -1;
  for (let i = 0; i < heights.length; i++) {
    if (geo[i].breakBefore) last = -1;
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

function smoothHeights(points: TrackPoint[]) {
  let start = 0;
  let end = 0;
  let sum = 0;
  return points.map(({ t }) => {
    while (end < points.length && points[end].t <= t + 3000) sum += points[end++].altitudeM;
    while (points[start].t < t - 3000) sum -= points[start++].altitudeM;
    return sum / (end - start);
  });
}

function classify(verticalSpeedMps: number, speedMps: number): SegmentKind {
  if (verticalSpeedMps > 0.35 && speedMps < 8) return "lift";
  if (verticalSpeedMps < -0.4 && speedMps > 2) return "run";
  return "idle";
}

function mergeShort(points: TrackPoint[], kinds: SegmentKind[]): void {
  for (let i = 0; i < points.length;) {
    let j = i + 1;
    while (j < points.length && kinds[j] === kinds[i]) j++;
    const first = points[i];
    const last = points[j - 1];
    if (i > 0 && last.t - first.t < 7000) {
      const previous = kinds[i - 1];
      kinds.fill(kinds[j] === previous ? previous : "idle", i, j);
    } else if (kinds[i] !== "idle" && haversineM(first.lat, first.lon, last.lat, last.lon) < 10) {
      kinds.fill("idle", i, j);
    }
    i = j;
  }
}

function returnSpike(geo: GeoSample[], i: number): boolean {
  const a = geo[i - 1],
    b = geo[i],
    c = geo[i + 1];
  if (!a || !c || b.breakBefore || c.breakBefore || c.t - a.t > MAX_TURN_GAP_MS) return false;
  const out = haversineM(a.lat, a.lon, b.lat, b.lon);
  const back = haversineM(b.lat, b.lon, c.lat, c.lon);
  if (
    Math.min(out, back) <= 14 ||
    out * 1000 > MAX_SPEED_MPS * (b.t - a.t) ||
    back * 1000 > MAX_SPEED_MPS * (c.t - b.t)
  ) {
    return false;
  }
  return out + back > 3 * haversineM(a.lat, a.lon, c.lat, c.lon);
}

function buildPoints(source: GeoSample[]): TrackPoint[] {
  let last = -Infinity;
  const samples = source.filter((point, i) => {
    const next = source[i + 1];
    if (
      point.t - last < 900 &&
      !point.breakBefore &&
      next &&
      !next.breakBefore &&
      next.t - last <= MAX_GAP_MS
    ) {
      return false;
    }
    last = point.t;
    return true;
  });
  const geo = samples.filter((_, i) => !returnSpike(samples, i));
  const heights = fillBriefDropouts(geo);
  const points: TrackPoint[] = [];
  let start = 0;
  for (let i = 0; i < geo.length; i++) {
    const prev = geo[i - 1];
    const curr = geo[i];
    const dt = prev ? (curr.t - prev.t) / 1000 : 0;
    const speed = dt > 0 ? haversineM(prev.lat, prev.lon, curr.lat, curr.lon) / dt : 0;
    const height = heights[i] ?? 0;
    const contiguous =
      !curr.breakBefore &&
      dt > 0 &&
      dt * 1000 <= MAX_GAP_MS &&
      speed <= MAX_SPEED_MPS &&
      (heights[i] === null) === (heights[i - 1] === null) &&
      Math.abs(height - (heights[i - 1] ?? 0)) <= MAX_VERTICAL_MPS * dt;
    if (!contiguous && i > start) {
      classifySection(points.slice(start, i));
      start = i;
    }
    const measured = curr.speedMps;
    // Over longer intervals the chord between fixes can cut across several turns.
    const useMeasured =
      measured !== null &&
      measured >= 0 &&
      measured <= MAX_SPEED_MPS &&
      (dt > 2 || measured <= speed + 10);
    const speedMps = useMeasured ? measured : speed;
    points.push({
      t: curr.t,
      ...(!contiguous && i > 0 ? { breakBefore: true } : {}),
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

function trendWindow(points: TrackPoint[], i: number) {
  let before = i;
  let after = i;
  while (before > 0 && points[before].t > points[i].t - 1500) before--;
  while (after + 1 < points.length && points[after].t < points[i].t + 1500) after++;
  return { before, after };
}

function classifySection(points: TrackPoint[]): void {
  if (points.length < 2) return;
  const heights = smoothHeights(points);
  points[0].headingDeg = points[1].headingDeg;
  const kinds: SegmentKind[] = ["idle"];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const { before, after } = trendWindow(points, i);
    const dt = (points[after].t - points[before].t) / 1000;
    p.verticalSpeedMps = (heights[after] - heights[before]) / dt;
    const kind = classify(p.verticalSpeedMps, p.speedMps);
    const flatApproach =
      kind === "run" && kinds[i - 1] !== "run" && p.altitudeM >= points[i - 1].altitudeM;
    kinds.push(flatApproach ? "idle" : kind);
  }
  mergeShort(points, kinds);
  for (let i = 0; i < points.length; i++) {
    points[i].kind = kinds[i];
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
    while (j < points.length && !points[j].breakBefore && points[j].kind === kind) j += 1;
    const slice = points.slice(i, j);
    let distanceM = 0;
    let descentM = 0;
    let climbM = 0;
    let topSpeedMps = 0;
    for (let k = 1; k < slice.length; k += 1) {
      distanceM += haversineM(slice[k - 1].lat, slice[k - 1].lon, slice[k].lat, slice[k].lon);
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
    if (points[i].kind !== "run" || (points[i].runIndex !== undefined && points[i].speedMps < 2)) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (
      i < points.length &&
      points[i].kind === "run" &&
      !points[i].breakBefore &&
      points[i].runIndex === points[start].runIndex &&
      (points[i].runIndex === undefined || points[i].speedMps >= 2) &&
      points[i].t - points[i - 1].t <= MAX_TURN_GAP_MS
    )
      i++;
    for (const turn of detectRunTurns(points.slice(start, i), motion)) turns.push(turn);
  }
  return turns;
}

function detectRunTurns(runPoints: TrackPoint[], motion: MotionSample[]): Turn[] {
  if (runPoints.length < 4) return [];
  const turns: Turn[] = [];
  const headings = runPoints.map((_, i) => {
    const { before, after } = trendWindow(runPoints, i);
    const a = runPoints[Math.min(before, runPoints.length - 3)];
    const b = runPoints[Math.max(after, 2)];
    return headingDeg(a.lat, a.lon, b.lat, b.lon);
  });
  let start = 0;
  let peak = 0;
  const finish = () => {
    const delta = headings[peak] - headings[start];
    const duration = runPoints[peak].t - runPoints[start].t;
    if (peak - start >= 2 && duration >= 2000 && duration <= 20000 && Math.abs(delta) >= MIN_ARC_DEG) {
      turns.push(makeTurn(runPoints.slice(start, peak + 1), delta, motion));
    }
    start = peak;
  };
  for (let i = 1; i < headings.length; i++) {
    headings[i] = headings[i - 1] + headingDeltaDeg(headings[i - 1] % 360, headings[i]);
    const delta = headings[i] - headings[peak];
    const excursion = headings[peak] - headings[start];
    if (Math.abs(excursion) < MIN_ARC_DEG || delta * excursion > 0) peak = i;
    else if (Math.abs(delta) >= MIN_ARC_DEG) {
      finish();
      peak = i;
    }
  }
  finish();
  return turns;
}

function makeTurn(slice: TrackPoint[], headingChangeDeg: number, motion: MotionSample[]): Turn {
  const direction = headingChangeDeg > 0 ? "right" : "left";
  const first = slice[0];
  const last = slice[slice.length - 1];
  const chordHeading = headingDeg(first.lat, first.lon, last.lat, last.lon);
  let deviation = 0;
  let apex = first;
  for (let i = 1; i < slice.length - 1; i += 1) {
    const point = slice[i];
    const angle = headingDeg(first.lat, first.lon, point.lat, point.lon) - chordHeading;
    const distance = haversineM(first.lat, first.lon, point.lat, point.lon);
    const depth = distance * Math.abs(Math.sin(toRad(angle)));
    if (depth > deviation) {
      deviation = depth;
      apex = point;
    }
  }
  const corridorM = haversineM(first.lat, first.lon, last.lat, last.lon) > 1 ? deviation : null;
  const radiusM =
    corridorM !== null && corridorM > 1
      ? (haversineM(first.lat, first.lon, apex.lat, apex.lon) *
          haversineM(apex.lat, apex.lon, last.lat, last.lon)) /
        (2 * corridorM)
      : null;
  return {
    startT: first.t,
    endT: last.t,
    direction,
    peakG: turnPeak(motion, first.t, last.t),
    radiusM,
    corridorM,
    headingChangeDeg,
  };
}

function turnPeak(motion: MotionSample[], startT: number, endT: number): number | null {
  // Locate this turn in a full ski day without rescanning every motion
  // sample per turn. Samples are ordered once in analyzeSession.
  let low = 0;
  let high = motion.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (motion[mid].t < startT) low = mid + 1;
    else high = mid;
  }
  let peakG = 0,
    minimumG = Infinity;
  let last = startT;
  for (let i = low; i < motion.length && motion[i].t <= endT; i++) {
    const sample = motion[i];
    if (sample.t - last > 1000) return null;
    const g = Math.hypot(sample.ax, sample.ay, sample.az) / 9.81;
    peakG = Math.max(peakG, g);
    minimumG = Math.min(minimumG, g);
    last = sample.t;
  }
  return endT - last > 1000 || peakG - minimumG < 0.01 ? null : peakG;
}

function pitchDeg({ distanceM, verticalM }: Pick<Segment, "distanceM" | "verticalM">): number | null {
  return distanceM < 1 ? null : toDeg(Math.atan2(verticalM, distanceM));
}

function downhillMotion(motion: MotionSample[], runs: Segment[]): MotionSample[] {
  let index = 0;
  return motion.filter((sample) => {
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
  const shape = clamp(mean(turns.map((turn) => Math.min(100, Math.abs(turn.headingChangeDeg)))), 0, 100);
  // A GPS-only track provides no evidence for either force or force balance.
  const components = [rhythm, shape];
  const forces = (side: TurnDirection) =>
    turns
      .filter((turn) => turn.direction === side)
      .map((turn) => turn.peakG)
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
  const source = input.slopes;
  if (source) applySlopes(points, source.segments);
  const segments =
    source?.segments ??
    [
      ...segmentStats(points, "run"),
      ...segmentStats(points, "lift"),
      ...segmentStats(points, "idle"),
    ].sort((a, b) => a.startT - b.startT);
  const runs = segments.filter((s) => s.kind === "run");
  const lifts = segments.filter((s) => s.kind === "lift");
  const orderedMotion = input.motion.some((m, i) => i > 0 && m.t < input.motion[i - 1].t)
    ? [...input.motion].sort((a, b) => a.t - b.t)
    : input.motion;
  const motion = downhillMotion(orderedMotion, runs);
  const turns = detectTurns(points, motion);
  const durationS = source
    ? (source.endT - source.startT) / 1000
    : points.length > 1
      ? (points[points.length - 1].t - points[0].t) / 1000
      : 0;
  const distanceM = source?.distanceM ?? runs.reduce((sum, run) => sum + run.distanceM, 0);
  const verticalM = source?.verticalM ?? runs.reduce((sum, run) => sum + run.verticalM, 0);
  const topSpeedMps =
    source?.topSpeedMps ?? runs.reduce((max, run) => Math.max(max, run.topSpeedMps), 0);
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
  const variation = stdev(motion.map((m) => Math.hypot(m.ax, m.ay, m.az)));
  const downhillSeconds = runs.reduce((sum, r) => sum + r.durationS, 0);
  const terrain =
    motion.length < 20 || variation < 0.01 || motion.length < downhillSeconds ? null : variation;
  const left = turns.filter((turn) => turn.direction === "left");
  const right = turns.filter((turn) => turn.direction === "right");
  const radii = turns.map((turn) => turn.radiusM).filter((value): value is number => value !== null);
  const corridors = turns
    .map((turn) => turn.corridorM)
    .filter((value): value is number => value !== null);
  const peakG = turns.map((turn) => turn.peakG).filter((value): value is number => value !== null);

  const runFidelity = skiingDetected ? "match" : "unavailable";
  const metrics: Metric[] = [
    metric(
      "distance",
      "Distance",
      skiingDetected ? day.distanceM : null,
      "m",
      runFidelity,
      source ? "Reported by Slopes." : "From GPS on ski runs.",
    ),
    metric(
      "vertical",
      "Vertical",
      skiingDetected ? day.verticalM : null,
      "m",
      runFidelity,
      source ? "Reported by Slopes." : "Descent on ski runs.",
    ),
    metric(
      "topSpeed",
      "Top speed",
      skiingDetected ? day.topSpeedMps * 3.6 : null,
      "km/h",
      runFidelity,
      source ? "Reported by Slopes." : "Highest GPS speed on a detected run.",
    ),
    metric(
      "turns",
      "Turn count",
      turns.length > 0 ? turns.length : null,
      "turns",
      turns.length > 0 ? "approximate" : "unavailable",
      "Estimated from changes in GPS course. Gaps over 2.5 seconds interrupt turn analysis.",
    ),
    metric(
      "gForce",
      "Peak phone acceleration",
      peakG.length ? peakG.reduce((a, b) => Math.max(a, b)) : null,
      "g",
      peakG.length ? "approximate" : "unavailable",
      "Largest pocket acceleration in a turn with continuous motion readings, in units of gravity.",
    ),
    metric(
      "leftTurns",
      "Left turns",
      turns.length ? left.length : null,
      "turns",
      turns.length ? "approximate" : "unavailable",
      "Direction of travel estimated from GPS.",
    ),
    metric(
      "rightTurns",
      "Right turns",
      turns.length ? right.length : null,
      "turns",
      turns.length ? "approximate" : "unavailable",
      "Direction of travel estimated from GPS.",
    ),
    metric(
      "radius",
      "Mean turn radius",
      radii.length ? mean(radii) : null,
      "m",
      radii.length ? "approximate" : "unavailable",
      "Circle through each turn’s start, deepest GPS point and finish.",
    ),
    metric(
      "corridor",
      "Mean turn depth",
      corridors.length ? mean(corridors) : null,
      "m",
      corridors.length ? "approximate" : "unavailable",
      "Mean maximum sideways distance from each turn’s start-to-finish line.",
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
      "Phone vibration",
      terrain,
      "m/s² sd",
      terrain === null ? "unavailable" : "approximate",
      "Variation in downhill acceleration includes terrain, body movement and phone placement.",
    ),
    metric(
      "airCount",
      "Air events",
      null,
      "jumps",
      "unavailable",
      "Requires a known gravity reference.",
    ),
    metric("airTime", "Total air", null, "s", "unavailable", "Requires a known gravity reference."),
  ];

  const score = scoreFromTurns(turns);
  if (
    source &&
    turns.reduce((time, t) => time + t.endT - t.startT, 0) < downhillSeconds * 1000 * MIN_TURN_COVERAGE
  ) {
    score.ready = false;
    score.value = null;
  }
  const last = runs.at(-1);
  const lastRunTurns = last ? turns.filter((turn) => turn.startT >= last.startT) : [];
  const lastPitch = last ? pitchDeg(last) : null;
  const chairliftTip = pickTip(lastRunTurns, lastPitch);
  const heartAvgBpm = input.heart.length ? mean(input.heart.map((sample) => sample.bpm)) : null;
  const heartMaxBpm = input.heart.length
    ? input.heart.reduce((max, sample) => Math.max(max, sample.bpm), -Infinity)
    : null;

  const analysis: SessionAnalysis = {
    fromSlopes: !!source,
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
    motionUsed: terrain !== null || peakG.length > 0,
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
