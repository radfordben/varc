import type { coachRuns } from "./coach.ts";
import {
  MIN_TURN_COVERAGE,
  MIN_TURNS_FOR_SCORE,
  type HeartSample,
  type Segment,
  type Turn,
} from "./domain.ts";
import { effortTip } from "./insights.ts";

export const focusLabels = {
  auto: "Auto",
  rhythm: "Rhythm",
  timing: "Left / right",
  shape: "Turn shape",
};
export type Focus = keyof typeof focusLabels;
type Task = Exclude<Focus, "auto">;
type Run = ReturnType<typeof coachRuns>[number];

type Verdict = "rest" | "insufficient" | "met" | "practice";

const target = 75;
const goals = {
  rhythm: `Keep ${target}% of turns near your usual tempo.`,
  timing: `Match the timing of ${target}% of linked pairs.`,
  shape: `Repeat a similar heading change on ${target}% of turns.`,
};
const insufficient = {
  timing: "Needs four linked left/right pairs.",
  shape: "Needs eight clear GPS heading changes.",
  rhythm: "Needs eight detected turns.",
};
export const drills = {
  rhythm: "Count one steady beat per turn for eight easy turns. Let the terrain set your pace.",
  timing: "On even terrain, link four relaxed pairs. Give both sides the same count.",
  shape: "Picture eight matching arcs on an open slope. Let each finish before starting the next.",
};

const repeatDrills = {
  rhythm: "Count four easy turns, then link four more without counting. See if the tempo holds.",
  timing: "Start four relaxed pairs on the other side this time. Compare both turn times afterward.",
  shape: "Link four easy arcs, then repeat the same shape for four more on similar terrain.",
};

export function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return (ordered[mid] + ordered[ordered.length - 1 - mid]) / 2;
}

function pairedTiming(turns: Turn[]) {
  let pairs = 0,
    matched = 0;
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1],
      b = turns[i];
    if (a.direction === b.direction || a.endT !== b.startT) continue;
    const one = a.endT - a.startT,
      two = b.endT - b.startT;
    if (Math.abs(one - two) <= 0.2 * ((one + two) / 2)) matched++;
    pairs++;
    i++;
  }
  if (pairs < 4) return null;
  return {
    percent: Math.round((100 * matched) / pairs),
    evidence: `${matched} of ${pairs} pairs had a timing gap within 20% of the pair’s average.`,
  };
}

function turnShape(turns: Turn[]) {
  const changes = turns
    .map((t) => (t.direction === "left" ? -t.headingChangeDeg : t.headingChangeDeg))
    .filter((a) => a >= 25 && a <= 180);
  if (changes.length < MIN_TURNS_FOR_SCORE) return null;
  const typical = median(changes);
  const similar = changes.filter((a) => Math.abs(a - typical) <= 0.2 * typical).length;
  return {
    percent: Math.round((100 * similar) / changes.length),
    evidence: `${similar} of ${changes.length} GPS heading changes were within 20% of the ${Math.round(typical)}° median.`,
  };
}

function measure({ turns, rhythm }: Run, focus: Task) {
  if (!rhythm) return null;
  if (focus === "timing") return pairedTiming(turns);
  if (focus === "shape") return turnShape(turns);
  return {
    percent: rhythm.percent,
    evidence: `${rhythm.steady} of ${turns.length} turns were within 20% of the ${rhythm.typical.toFixed(1)} s median.`,
  };
}

function choose(run: Run): Task {
  if (!run.rhythm) return "rhythm";
  const timing = pairedTiming(run.turns);
  if (timing && timing.percent < target) return "timing";
  if (run.rhythm.percent < target) return "rhythm";
  const shape = turnShape(run.turns);
  return shape && shape.percent < target ? "shape" : "rhythm";
}

function previousRun(runs: Run[], index: number, focus: Task, percent: number) {
  const current = runs[index].run;
  const pitch = (run: Segment) => (Math.atan2(run.verticalM, run.distanceM) * 180) / Math.PI;
  for (let i = index - 1; i >= 0; i--) {
    if ((runs[i].coverage ?? 1) < MIN_TURN_COVERAGE) continue;
    const prior = runs[i].run;
    const ratio = prior.distanceM / current.distanceM;
    if (ratio < 0.5 || ratio > 2 || Math.abs(pitch(prior) - pitch(current)) > 3) continue;
    const score = measure(runs[i], focus);
    if (score) return { index: i, percent: score.percent, delta: percent - score.percent };
  }
  return null;
}

function runHeart(run: Segment, heart: HeartSample[]) {
  let sum = 0,
    count = 0,
    max = 0;
  for (const { t, bpm } of heart) {
    if (t < run.startT || t > run.endT) continue;
    count++;
    sum += bpm;
    max = Math.max(max, bpm);
  }
  return count ? { avg: Math.round(sum / count), max, count } : null;
}

export function practice(
  runs: Run[],
  index: number,
  requested: Focus = "auto",
  effort: number | null = null,
  heart: HeartSample[] = [],
) {
  const run = runs[index];
  const focus = requested === "auto" ? choose(run) : requested;
  const metric = measure(run, focus);
  const rest = effort !== null && effort >= 8;
  const previous =
    metric && (run.coverage ?? 1) >= MIN_TURN_COVERAGE
      ? previousRun(runs, index, focus, metric.percent)
      : null;
  const verdict: Verdict = rest
    ? "rest"
    : !metric
      ? "insufficient"
      : metric.percent >= target
        ? "met"
        : "practice";
  const drill =
    verdict === "met" && previous && previous.percent >= target ? repeatDrills[focus] : drills[focus];
  return {
    focus,
    title: focusLabels[focus],
    audio: drill === repeatDrills[focus] ? focus + "-repeat" : focus,
    verdict,
    evidence: metric?.evidence ?? insufficient[focus],
    percent: metric?.percent ?? null,
    target: metric && !rest ? target : null,
    goal: rest
      ? "No turn target for now."
      : metric
        ? goals[focus]
        : "Try a run with a clearer GPS track.",
    drill: effortTip(effort, metric ? drill : "Check the replay for missed turns or gaps."),
    previous,
    heart: runHeart(run.run, heart),
  };
}
