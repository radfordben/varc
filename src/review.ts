import { formatMetric } from "./analyze.ts";
import { coachRuns } from "./coach.ts";
import type { CrewMember } from "./crew.ts";
import type { SessionAnalysis, TrackPoint } from "./domain.ts";
import { icon } from "./icons.ts";

export function escapeHtml(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function duration(seconds: number) {
  const s = Math.round(seconds);
  const minutes = Math.floor(s / 60);
  return [Math.floor(minutes / 60), minutes % 60, s % 60]
    .slice(minutes >= 60 ? 0 : 1)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function trackSvg(points: TrackPoint[], crew: CrewMember[], selected?: number) {
  // Preserve geographic aspect ratio, even for a narrow north/south track.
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
  const xy = (p: TrackPoint) => x(p.lon) + " " + y(p.lat);
  const lines: string[] = [];
  let active = "";
  let run = -1;
  for (let i = 0; i < points.length;) {
    const kind = points[i].kind;
    const first = points[Math.max(i - 1, 0)];
    let path = "M" + xy(first);
    while (i < points.length && points[i].kind === kind) path += "L" + xy(points[i++]);
    if (kind === "run") run++;
    const line = `<path class="${kind}" d="${path}"/>`;
    if (kind === "run" && run === selected) {
      active = `<path class="halo" d="${path}"/>${line}<circle cx="${x(first.lon)}" cy="${y(first.lat)}" r="5" fill="#063541" stroke="white" stroke-width="2"/>`;
    } else lines.push(line);
  }
  const marks = crew
    .map(
      (f) =>
        `<g transform="translate(${x(f.lon)} ${y(f.lat)})"><circle r="10" fill="#1756ab"/><text y="4" text-anchor="middle" fill="white" font-size="12">${escapeHtml(f.name.slice(0, 1))}</text></g>`,
    )
    .join("");
  return `<svg class="track" viewBox="0 0 360 250" role="img" aria-label="Ski track, north up"><g opacity="${active ? 0.52 : 1}">${lines.join("")}</g>${active}${marks}</svg>`;
}

function coachHtml(runs: ReturnType<typeof coachRuns>, selected: number) {
  const { turns, rhythm, run } = runs[selected];
  const prior = runs[selected - 1]?.rhythm;
  const diff = prior && rhythm ? rhythm.percent - prior.percent : null;
  const last = turns.slice(-50);
  const max = Math.max(1, ...last.map((t) => t.endT - t.startT));
  return `<section class="panel coach">
    <div class="spread"><h2>Run coach</h2>
      <select id="run-select" aria-label="Choose a run">${runs
        .map((_, i) => `<option value="${i}" ${i === selected ? "selected" : ""}>Run ${i + 1}</option>`)
        .join("")}</select></div>
    <p class="muted">${duration(run.durationS)} · ${(run.distanceM / 1000).toFixed(2)} km · ${Math.round(run.verticalM)} m descent</p>
    ${
      rhythm
        ? `
      <div class="spread"><span class="overline">Turn rhythm</span><strong class="value">${rhythm.percent}%</strong></div>
      <div class="bars" aria-hidden="true">${last
        .map(
          (t) => `<i class="${t.direction}" style="height:${(100 * (t.endT - t.startT)) / max}%"></i>`,
        )
        .join("")}</div>
      <div class="legend"><span>Left</span><span>Right</span><small>${turns.length > 50 ? "Last 50 turns" : "Turn duration"} · GPS estimate</small></div>
      <p>${rhythm.steady} of ${turns.length} turns were within 20% of your typical ${rhythm.typical.toFixed(1)} s turn.
        ${diff === null ? "" : diff === 0 ? "Same rhythm score as the last run." : `${diff > 0 ? "+" : ""}${diff} points vs. run ${selected}.`}</p>
      <div class="tip"><b>Next run</b> ${rhythm.drill}</div>`
        : `<p>Detected ${turns.length} turns. Rhythm coaching needs at least eight turns in this run.</p>`
    }
    </section>`;
}

export function reviewHtml(a: SessionAnalysis, selected: number, friends: CrewMember[]) {
  const runs = coachRuns(a);
  const stats = [
    ["ski", "Vertical", Math.round(a.day.verticalM), "m"],
    ["route", "Distance", (a.day.distanceM / 1000).toFixed(2), "km"],
    ["speed", "Top speed", (a.day.topSpeedMps * 3.6).toFixed(1), "km/h"],
    ["timer", "Elapsed", duration(a.day.durationS), ""],
  ] as const;
  let n = 0;
  return `<section id="review" tabindex="-1">
    <div class="spread"><div class="overline">Day review</div><button class="link" id="new">New session</button></div>
    <h1>${escapeHtml(a.inputName)}</h1>
    <div class="day">
      <div class="stats">${stats
        .map(
          ([symbol, label, value, unit]) =>
            `<div><span>${icon(symbol)}${label}</span><strong>${value} <small>${unit}</small></strong></div>`,
        )
        .join("")}</div>
      <div class="summary">${a.day.runCount} runs <i></i> ${a.day.liftCount} lifts <i></i> ${a.turns.length} estimated turns</div>
    </div>
    ${!a.skiingDetected ? '<p class="panel">No ski run detected. Check that the track includes GPS altitude and time.</p>' : ""}
    <div class="columns">
      <div>
        ${runs.length ? coachHtml(runs, selected) : ""}
        <section class="panel"><h2>Coaching metrics</h2>
          <div class="spread"><b>${a.score.name}</b><strong class="value">${a.score.ready ? a.score.value + " / 200" : "Needs 8 turns"}</strong></div>
          <p class="muted">${a.score.disclaimer}. ${a.motionUsed ? "GPS and phone motion" : "GPS only"}.</p>
          ${a.chairliftTip ? `<p><b>Chairlift tip</b> · ${escapeHtml(a.chairliftTip)}</p>` : ""}
          <details><summary>All metrics and limitations</summary>
          ${a.metrics.map((m) => `<div class="metric"><div class="spread"><b>${m.label}</b><strong>${formatMetric(m)}</strong></div><small>${m.fidelity} · ${m.note}</small></div>`).join("")}</details>
        </section>
      </div>
      <div>
        <section class="panel"><div class="spread"><h2>Track</h2><small>Altitude · ${a.altitudeSource}</small></div>
          ${trackSvg(a.points, friends, selected)}
          <div class="legend"><span>Run</span><span class="gold">Lift</span>${friends.length ? '<span class="blue">Friends</span>' : ""}<small>North up</small></div>
          <h3>Runs and lifts</h3>
          ${a.segments
            .filter((s) => s.kind !== "idle")
            .map((s) => {
              const up = s.kind === "lift";
              const label = up ? "Lift" : "Run " + ++n;
              const values = `<span>${icon(up ? "lift" : "ski")}${label}</span> <span>${duration(s.durationS)}</span> <span>${Math.round(s.verticalM)} m</span><span>${(s.distanceM / 1000).toFixed(2)} km</span>`;
              return up
                ? `<div class="split">${values}</div>`
                : `<button class="split" data-run="${n - 1}" aria-pressed="${selected === n - 1}">${values}</button>`;
            })
            .join("")}
        </section>
        <section class="panel"><h2>Watch and Oura</h2>
          <p>Heart rate · ${a.heartAvgBpm ? `${Math.round(a.heartAvgBpm)} avg, ${a.heartMaxBpm} max bpm` : "No matching samples"}</p>
          <p>Watch track · ${a.watchTrackPresent ? "Present" : "Not loaded"}</p>
          <p>Oura · ${a.recovery ? `Readiness ${a.recovery.readiness ?? "–"}, sleep ${a.recovery.sleepScore ?? "–"}, HRV ${a.recovery.hrvMs ?? "–"} ms` : "Not loaded"}</p>
          <button class="link" data-page="imports">Manage imports</button>
        </section>
      </div>
    </div>
    <button id="save">${icon("download")}Save session JSON</button>
    <p class="muted">Includes your GPS track and any imported health data. Keep this file private.</p>
  </section>`;
}
