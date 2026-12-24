import type { Metric, Segment, TrackPoint } from "./domain.ts";
import { formatMetric } from "./analyze.ts";

export function measurements(us: boolean) {
  const int = (n: number) => Math.round(n).toLocaleString("en-US");
  const distance = (m: number) =>
    us ? `${(m / 1609.344).toFixed(2)} mi` : `${(m / 1000).toFixed(2)} km`;
  const height = (m: number) => (us ? `${int(m / 0.3048)} ft` : `${int(m)} m`);
  const speed = (mps: number) =>
    us ? `${(mps / 0.44704).toFixed(1)} mph` : `${(mps * 3.6).toFixed(1)} km/h`;
  function metric(m: Metric) {
    if (m.value !== null && us) {
      if (m.unit === "m") return m.id === "distance" ? distance(m.value) : height(m.value);
      if (m.unit === "km/h") return speed(m.value / 3.6);
    }
    return formatMetric(m);
  }
  return { distance, height, speed, metric };
}

export function replaySlice(points: TrackPoint[], run: Segment) {
  return points.filter((p) => p.kind === "run" && p.t >= run.startT && p.t <= run.endT);
}
export function effortTip(effort: number | null, drill: string) {
  if (effort !== null && effort >= 8)
    return "Rest before adding another drill. Next time, try four relaxed turns on familiar terrain and compare how they felt.";
  return drill;
}
