import type { RunView } from "./review.ts";
import { measurements, replaySlice } from "./insights.ts";
import { duration, escapeHtml } from "./format.ts";
import type { CrewMember } from "./crew.ts";
import type { SessionAnalysis, TrackPoint } from "./domain.ts";
function projection(points: TrackPoint[], crew: CrewMember[]) {
  let west = Infinity,
    east = -Infinity,
    north = -Infinity,
    south = Infinity;
  for (const p of [...points, ...crew]) {
    west = Math.min(west, p.lon);
    east = Math.max(east, p.lon);
    north = Math.max(north, p.lat);
    south = Math.min(south, p.lat);
  }
  const cos = Math.cos(((north + south) * Math.PI) / 360);
  const scale = Math.min(310 / Math.max((east - west) * cos, 1e-6), 205 / Math.max(north - south, 1e-6));
  const x = (lon: number) => (180 + (lon - (west + east) / 2) * scale * cos).toFixed(1);
  const y = (lat: number) => (125 - (lat - (north + south) / 2) * scale).toFixed(1);
  return { x, y };
}

export function trackSvg(points: TrackPoint[], crew: CrewMember[], selected?: number) {
  const { x, y } = projection(points, crew);
  const xy = (p: TrackPoint) => x(p.lon) + " " + y(p.lat);
  const lines: string[] = [];
  let active = "";
  let run = -1;
  for (let i = 0; i < points.length;) {
    const kind = points[i].kind;
    const first = points[i];
    let path = "M" + xy(first);
    while (
      i < points.length &&
      points[i].kind === kind &&
      points[i].runIndex === first.runIndex &&
      (points[i] === first || !points[i].breakBefore)
    ) {
      const gap = i > 0 && (points[i].breakBefore || (kind === "idle" && points[i].speedMps === 0));
      path += (gap ? "M" : "L") + xy(points[i++]);
    }
    if (kind === "run") run = first.runIndex ?? run + 1;
    const line = `<path class="${kind}" d="${path}"/>`;
    if (kind === "run" && run === selected) {
      const start = !active;
      active += `<path class="halo" d="${path}"/>${line}`;
      if (start)
        active += `<circle cx="${x(first.lon)}" cy="${y(first.lat)}" r="5" fill="#063541" stroke="white" stroke-width="2"/>`;
    } else lines.push(line);
  }
  const marks = crew
    .map(
      (f) =>
        `<g transform="translate(${x(f.lon)} ${y(f.lat)})"><circle r="10" fill="#1756ab"/><text y="4" text-anchor="middle" fill="white" font-size="12">${escapeHtml(f.name.slice(0, 1))}</text></g>`,
    )
    .join("");
  return `<svg class="track" viewBox="0 0 360 250" role="img" aria-label="Ski track, north up"><g opacity="${active ? 0.52 : 1}">${lines.join("")}</g>${active}${marks}${active ? '<circle id="skier" visibility="hidden" r="6" fill="#ffc519" stroke="#082f3b" stroke-width="2"/>' : ""}</svg>`;
}

export function bindReplay(
  root: HTMLElement,
  a: SessionAnalysis,
  state: RunView,
  crew: CrewMember[],
  us: boolean,
) {
  const slider = root.querySelector<HTMLInputElement>("#scrub");
  if (!slider) return;
  const unit = measurements(us);
  const { selected } = state;
  const run = a.segments.filter((s) => s.kind === "run")[selected];
  const pts = replaySlice(a.points, run);
  const turns = a.turns.filter((t) => t.startT >= run.startT && t.endT <= run.endT);
  const prev = root.querySelector<HTMLButtonElement>("#prev-turn");
  const next = root.querySelector<HTMLButtonElement>("#next-turn");
  const label = root.querySelector("#turn-label");
  const mark = root.querySelector<SVGCircleElement>("#skier")!;
  const readout = root.querySelector<HTMLOutputElement>("#readout")!;
  const play = root.querySelector<HTMLButtonElement>("#play-run")!;
  const { x, y } = projection(a.points, crew);
  let tick = 0;
  slider.max = String(pts.length - 1);
  const elevation = root.querySelector<SVGSVGElement>("#elevation")!;
  let low = Infinity,
    high = -Infinity;
  for (const p of pts) {
    low = Math.min(low, p.altitudeM);
    high = Math.max(high, p.altitudeM);
  }
  // Keep outages visible in the profile. Compress long gaps only on the playback clock.
  const playback = [0];
  for (let i = 1; i < pts.length; i++) {
    const elapsed = pts[i].t - pts[i - 1].t;
    playback.push(playback[i - 1] + (pts[i].breakBefore ? Math.min(3000, elapsed) : elapsed));
  }
  const profileX = (i: number) => ((300 * i) / (pts.length - 1)).toFixed(1);
  let profile = "";
  for (let start = 0; start < pts.length;) {
    let end = start + 1;
    while (end < pts.length && !pts[end].breakBefore) end++;
    const section = pts
      .slice(start, end)
      .map(
        (p, i) =>
          profileX(start + i) +
          "," +
          (45 - (41 * (p.altitudeM - low)) / Math.max(1, high - low)).toFixed(1),
      )
      .join(" ");
    profile += `<polygon points="${profileX(start)},48 ${section} ${profileX(end - 1)},48" fill="#d5eeea"/><polyline points="${section}" stroke="#137e79" stroke-width="2" fill="none" vector-effect="non-scaling-stroke"/>`;
    start = end;
  }
  elevation.innerHTML = `${profile}<path id="needle" d="M0 0V48" stroke="#073947" stroke-width="2"/>`;
  const needle = elevation.querySelector("#needle")!;
  const track = root.querySelector<SVGSVGElement>(".track")!;
  const zoom = root.querySelector<HTMLButtonElement>("#zoom")!;
  let following = state.following ?? false;
  zoom.onclick = () => {
    following = !following;
    state.following = following;
    draw(state.cursor);
  };
  function updateZoom() {
    const key = root.querySelector<HTMLElement>("#friends-key");
    if (key) key.hidden = following;
    zoom.setAttribute("aria-pressed", String(following));
    zoom.textContent = following ? "Full track" : "Follow skier";
  }
  function draw(i: number) {
    state.cursor = i;
    needle.setAttribute("transform", `translate(${(300 * i) / (pts.length - 1)} 0)`);
    const p = pts[i];
    if (prev && next && label) {
      const n = turns.findIndex((t) => t.startT <= p.t && p.t < t.endT);
      const turn = turns[n];
      label.textContent = turn
        ? `Turn ${n + 1} · ${turn.direction} · ${((turn.endT - turn.startT) / 1000).toFixed(1)} s · ${Math.round(Math.abs(turn.headingChangeDeg))}°`
        : `${turns.length} estimated turns`;
      prev.disabled = !turns.some((t) => t.startT < p.t);
      next.disabled = !turns.some((t) => t.startT > p.t);
    }
    updateZoom();
    const scale = following ? 4 : 1;
    const w = 360 / scale,
      h = 250 / scale;
    track.setAttribute(
      "viewBox",
      following ? `${Number(x(p.lon)) - w / 2} ${Number(y(p.lat)) - h / 2} ${w} ${h}` : "0 0 360 250",
    );
    track.classList.toggle("following", following);
    mark.setAttribute("r", String(6 / scale));
    mark.setAttribute("cx", x(p.lon));
    mark.setAttribute("cy", y(p.lat));
    mark.setAttribute("visibility", "visible");
    readout.textContent = `${duration((p.t - run.startT) / 1000)} · ${p.speedUnavailable ? "—" : unit.speed(p.speedMps)} · ${unit.height(p.altitudeM)}`;
    slider!.setAttribute("aria-valuetext", readout.textContent);
  }
  function stop() {
    window.clearInterval(tick);
    tick = 0;
    play.textContent = "Play 10×";
  }
  if (prev && next) {
    const seek = (direction: number) => {
      stop();
      const t = pts[slider.valueAsNumber].t;
      const turn =
        direction > 0
          ? turns.find((x) => x.startT > t)
          : turns
              .slice()
              .reverse()
              .find((x) => x.startT < t);
      if (!turn) return;
      const i = pts.findIndex((p) => p.t >= turn.startT);
      slider.valueAsNumber = i;
      draw(i);
    };
    prev.onclick = () => seek(-1);
    next.onclick = () => seek(1);
  }
  slider.oninput = () => {
    stop();
    draw(slider.valueAsNumber);
  };
  play.onclick = () => {
    if (tick) {
      stop();
      return;
    }
    let i = slider.valueAsNumber;
    if (i === pts.length - 1) i = 0;
    const base = performance.now(),
      start = playback[i];
    play.textContent = "Pause";
    tick = window.setInterval(() => {
      if (!play.isConnected || document.hidden) {
        stop();
        return;
      }
      const now = start + (performance.now() - base) * 10;
      while (i < pts.length - 1 && playback[i + 1] <= now) i++;
      slider.valueAsNumber = i;
      draw(i);
      if (i === pts.length - 1) stop();
    }, 75);
  };
  slider.valueAsNumber = Math.min(state.cursor, pts.length - 1);
  draw(slider.valueAsNumber);
}

export function bindChart(root: HTMLElement, a: SessionAnalysis, state: RunView, replay: () => void) {
  const chart = root.querySelector<HTMLInputElement>("#turn-chart");
  if (!chart) return;
  const turns = root.querySelectorAll<HTMLElement>(".bars i");
  const output = root.querySelector<HTMLOutputElement>("#turn-value")!;
  const run = a.segments.filter((s) => s.kind === "run")[state.selected];
  const points = replaySlice(a.points, run);
  const cursor = points[state.cursor]?.t ?? run.startT;
  let selected = 0;
  turns.forEach((t, i) => {
    if (Number(t.dataset.time) <= cursor) selected = i;
  });
  chart.valueAsNumber = selected;
  function update(i: number) {
    turns[selected].classList.remove("selected");
    selected = i;
    const turn = turns[i];
    turn.classList.add("selected");
    output.value = `Turn ${turn.dataset.turn} · ${turn.dataset.reading}`;
    chart!.setAttribute("aria-valuetext", output.value);
  }
  update(selected);
  chart.oninput = () => update(chart.valueAsNumber);
  root.querySelector<HTMLButtonElement>("#turn-replay")!.onclick = () => {
    const time = Number(turns[selected].dataset.time);
    state.cursor = Math.max(
      0,
      points.findIndex((p) => p.t >= time),
    );
    state.following = true;
    replay();
    root.querySelector("#replay")?.scrollIntoView({ block: "center" });
  };
}
