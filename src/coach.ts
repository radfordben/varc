import { analyzeSession } from "./analyze.ts";
import { MIN_TURNS_FOR_SCORE, type GeoSample, type SessionAnalysis, type Turn } from "./domain.ts";

function medianDuration(turns: Turn[]) {
  const times = turns.map((t) => (t.endT - t.startT) / 1000).sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  return (times[mid] + times[times.length - 1 - mid]) / 2;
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
      ? "Your " +
        (sides.left > sides.right ? "left" : "right") +
        " turns took longer. Try three easy pairs on even terrain. Compare the timing again before changing your technique."
      : percent < 70
        ? "On a familiar, open slope, count an even beat through six comfortable turns. Let the terrain set your pace."
        : "Try linking eight turns at the same easy tempo. Check whether the last four feel as smooth as the first four.";
  return { typical, steady, percent, drill, sides };
}

export function coachRuns(current: SessionAnalysis) {
  return current.segments
    .filter((s) => s.kind === "run")
    .map((run) => {
      const turns = current.turns.filter((t) => t.startT >= run.startT && t.endT <= run.endT);
      return { run, turns, rhythm: rhythm(turns) };
    });
}

// Bounded GPS-only analysis for the foreground recorder. Do not show a cue
// during a descent, after a single noisy fix, or for an unfinished run.
export function liftCue(geo: GeoSample[]) {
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
  const latest = coachRuns(current).at(-1);
  if (!latest?.rhythm || latest.run.startT <= geo[0].t) return null;
  if (geo.some((p, i) => i > 0 && p.t > latest.run.endT && p.t - geo[i - 1].t > 15000)) return null;
  return latest.rhythm;
}
