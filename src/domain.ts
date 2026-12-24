export type SegmentKind = "run" | "lift" | "idle";
export type TurnDirection = "left" | "right";
export type AltitudeSource = "barometer" | "gps" | "none";
export type Fidelity = "match" | "approximate" | "unavailable";
export type RecorderPhase = "idle" | "recording" | "review";

export interface GeoSample {
  breakBefore?: boolean;
  t: number;
  lat: number;
  lon: number;
  altitudeM: number | null;
  altitudeSource: AltitudeSource;
  speedMps: number | null;
}

export interface MotionSample {
  t: number;
  ax: number;
  ay: number;
  az: number;
  gx: number;
  gy: number;
  gz: number;
}

export interface HeartSample {
  t: number;
  bpm: number;
}

export interface RecoveryContext {
  source: "oura";
  readiness: number | null;
  sleepScore: number | null;
  hrvMs: number | null;
}

export interface SlopesData {
  startT: number;
  endT: number;
  distanceM: number;
  verticalM: number;
  topSpeedMps: number;
  segments: Segment[];
}

export interface SessionInput {
  slopes?: SlopesData;
  id: string;
  name: string;
  startedAt: number;
  geo: GeoSample[];
  motion: MotionSample[];
  heart: HeartSample[];
  recovery: RecoveryContext | null;
  watchTrack: GeoSample[];
}

export interface TrackPoint {
  runIndex?: number;
  speedUnavailable?: boolean;
  breakBefore?: boolean;
  t: number;
  lat: number;
  lon: number;
  altitudeM: number;
  speedMps: number;
  headingDeg: number;
  verticalSpeedMps: number;
  kind: SegmentKind;
}

export interface Segment {
  kind: SegmentKind;
  startT: number;
  endT: number;
  distanceM: number;
  verticalM: number;
  durationS: number;
  topSpeedMps: number;
  avgSpeedMps: number;
}

export interface Turn {
  startT: number;
  endT: number;
  direction: TurnDirection;
  peakG: number | null;
  radiusM: number | null;
  corridorM: number | null;
  headingChangeDeg: number;
}

export interface Metric {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  fidelity: Fidelity;
  note: string;
}

export interface RunScore {
  value: number | null;
  name: "Varc run score";
  disclaimer: "Custom approximation, not Ski:IQ";
  turnCount: number;
  ready: boolean;
}

export interface DayStats {
  distanceM: number;
  verticalM: number;
  topSpeedMps: number;
  durationS: number;
  runCount: number;
  liftCount: number;
}

export interface SessionAnalysis {
  fromSlopes?: boolean;
  inputName: string;
  points: TrackPoint[];
  segments: Segment[];
  turns: Turn[];
  day: DayStats;
  metrics: Metric[];
  score: RunScore;
  chairliftTip: string | null;
  story: string;
  skiingDetected: boolean;
  heartAvgBpm: number | null;
  heartMaxBpm: number | null;
  recovery: RecoveryContext | null;
  altitudeSource: AltitudeSource | "mixed";
  motionUsed: boolean;
  watchTrackPresent: boolean;
}

export const SCORE_NAME = "Varc run score" as const;
export const SCORE_DISCLAIMER = "Custom approximation, not Ski:IQ" as const;
export const MIN_TURNS_FOR_SCORE = 8;
// Require a representative share of downhill time before comparing imported runs.
export const MIN_TURN_COVERAGE = 0.5;

export const OUT_OF_SCOPE = [
  "edge angle",
  "ski-to-ski similarity",
  "Carv Ski:IQ",
  "boot-sensor Ski:IQ",
] as const;
