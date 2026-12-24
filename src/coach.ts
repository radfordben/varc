import { drills, median, practice, type Focus } from "./practice.ts";
import { analyzeSession } from "./analyze.ts";
import { MIN_TURNS_FOR_SCORE, type GeoSample, type SessionAnalysis, type Turn } from "./domain.ts";

function medianDuration(turns: Turn[]) {
  return median(turns.map((t) => (t.endT - t.startT) / 1000));
}

export function rhythm(turns: Turn[]) {
  if (turns.length < MIN_TURNS_FOR_SCORE) return null;
  const typical = medianDuration(turns);
  const left = turns.filter((t) => t.direction === "left");
  const right = turns.filter((t) => t.direction === "right");
  const sides =
    left.length >= 4 && right.length >= 4
      ? { left: medianDuration(left), right: medianDuration(right) }
      : null;
  if (typical <= 0) return null;
  const steady = turns.filter(
    (t) => Math.abs((t.endT - t.startT) / 1000 - typical) <= typical * 0.2,
  ).length;
  const percent = Math.round((100 * steady) / turns.length);
  const drill =
    sides && Math.abs(sides.left - sides.right) > 0.2 * typical
      ? `Your ${sides.left > sides.right ? "left" : "right"} turns took longer. ${drills.timing}`
      : drills.rhythm;
  return { typical, steady, percent, drill, sides };
}

export function coachRuns(current: SessionAnalysis) {
  return current.segments
    .filter((s) => s.kind === "run")
    .map((run) => {
      const turns = current.turns.filter((t) => t.startT >= run.startT && t.endT <= run.endT);
      const sampled = turns.reduce((total, t) => total + t.endT - t.startT, 0);
      const coverage = sampled / Math.max(1, run.endT - run.startT);
      return { run, turns, rhythm: rhythm(turns), ...(current.fromSlopes ? { coverage } : {}) };
    });
}

export function liftCue(geo: GeoSample[], focus: Focus = "auto", effort: number | null = null) {
  if (geo.length < 12) return null;
  const current = analyzeSession({
    id: "live",
    name: "Recording",
    startedAt: geo[0].t,
    geo,
    motion: [],
    heart: [],
    watchTrack: [],
    recovery: null,
  });
  const last = current.segments.at(-1);
  if (last?.kind !== "lift" || last.durationS < 10) return null;
  const end = geo.at(-1)!;
  const previous = geo.at(-2)!;
  if (end.altitudeM === null || previous.altitudeM === null || end.altitudeM < previous.altitudeM)
    return null;
  const runs = coachRuns(current);
  const latest = runs.at(-1);
  if (!latest?.rhythm || last.startT - latest.run.endT > 10 * 60_000) return null;
  if (
    current.segments.some(
      (s) => s.kind === "lift" && s.startT > latest.run.endT && s.startT < last.startT,
    )
  )
    return null;
  if (
    geo.some((p, i) => i > 0 && p.t > latest.run.endT && (p.breakBefore || p.t - geo[i - 1].t > 15000))
  )
    return null;
  const cue = practice(runs, runs.length - 1, focus, effort);
  if (cue.percent === null) return null;
  return { ...cue, percent: cue.percent, runEndT: latest.run.endT };
}
