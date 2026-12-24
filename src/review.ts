import { effortTip, measurements, replaySlice } from "./insights.ts";
import { summaryFor, type Summary, type Journal } from "./logbook.ts";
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

function projection(points: TrackPoint[], crew: CrewMember[]) {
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
    while (i < points.length && points[i].kind === kind) {
      const gap =
        i > 0 &&
        (points[i].t - points[i - 1].t > 15000 || (kind === "idle" && points[i].speedMps === 0));
      path += (gap ? "M" : "L") + xy(points[i++]);
    }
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
  return `<svg class="track" viewBox="0 0 360 250" role="img" aria-label="Ski track, north up"><g opacity="${active ? 0.52 : 1}">${lines.join("")}</g>${active}${marks}${active ? '<circle id="skier" visibility="hidden" r="6" fill="#ffc519" stroke="#082f3b" stroke-width="2"/>' : ""}</svg>`;
}

function coachHtml(
  runs: ReturnType<typeof coachRuns>,
  selected: number,
  us: boolean,
  effort: number | null,
) {
  const { turns, rhythm, run } = runs[selected];
  const unit = measurements(us);
  const prior = runs[selected - 1]?.rhythm;
  const diff = prior && rhythm ? rhythm.percent - prior.percent : null;
  const last = turns.slice(-50);
  const max = Math.max(1, ...last.map((t) => t.endT - t.startT));
  return `<section class="panel coach">
    <div class="spread"><h2>Run coach</h2>
      <select id="run-select" aria-label="Choose a run">${runs
        .map((_, i) => `<option value="${i}" ${i === selected ? "selected" : ""}>Run ${i + 1}</option>`)
        .join("")}</select></div>
    <p class="muted">${duration(run.durationS)} · ${unit.distance(run.distanceM)} · ${unit.height(run.verticalM)} descent</p>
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
      ${rhythm.sides ? `<p class="muted">Median turn time · Left ${rhythm.sides.left.toFixed(1)} s · Right ${rhythm.sides.right.toFixed(1)} s</p>` : ""}
      <div class="tip"><b>Next run</b> <span data-drill="${escapeHtml(rhythm.drill)}">${effortTip(effort, rhythm.drill)}</span></div>`
        : `<p>Detected ${turns.length} turns. Rhythm coaching needs at least eight turns in this run.</p>`
    }
    </section>`;
}

export function reviewHtml(
  a: SessionAnalysis,
  selected: number,
  friends: CrewMember[],
  us: boolean,
  journal: Journal,
  saved: boolean,
  sample: boolean,
) {
  const unit = measurements(us);
  const runs = coachRuns(a);
  const gaps = a.points.reduce((n, p, i) => n + Number(i > 0 && p.t - a.points[i - 1].t > 15000), 0);
  const stats = [
    ["ski", "Vertical", a.skiingDetected ? unit.height(a.day.verticalM) : "—"],
    ["route", "Distance", a.skiingDetected ? unit.distance(a.day.distanceM) : "—"],
    ["speed", "Top speed", a.skiingDetected ? unit.speed(a.day.topSpeedMps) : "—"],
    ["timer", "Elapsed", duration(a.day.durationS)],
  ] as const;
  let n = 0;
  return `<section id="review" tabindex="-1">
    <div class="spread"><div class="overline">${sample ? "Sample · " : ""}${dayLabel(a.points[0].t)}</div><button class="link" id="new">New session</button></div>
    <h1>${escapeHtml(a.inputName)}</h1>
    <div class="day">
      <div class="stats">${stats
        .map(
          ([symbol, label, value]) =>
            `<div><span>${icon(symbol)}${label}</span><strong>${value.split(" ")[0]} <small>${value.split(" ")[1] ?? ""}</small></strong></div>`,
        )
        .join("")}</div>
      <div class="summary">${a.day.runCount} run${a.day.runCount === 1 ? "" : "s"} <i></i> ${a.day.liftCount} lift${a.day.liftCount === 1 ? "" : "s"} <i></i> ${a.turns.length} estimated turns</div>
    </div>
    ${!a.skiingDetected ? '<p class="panel">No ski run detected. Check that the track includes GPS altitude and time.</p>' : ""}
    ${gaps ? `<p class="muted">GPS paused ${gaps === 1 ? "once" : gaps + " times"} for over 15 seconds. These gaps can split runs. Totals cover detected sections only.</p>` : ""}
    <div class="quick"><button id="journal-link">${icon("book")} ${saved ? "Edit log" : "Log this day"}</button>${runs.length ? '<button class="outline" id="replay-link">Run replay</button>' : ""}</div>
    <div class="columns">
      <div>
        ${runs.length ? coachHtml(runs, selected, us, journal.effort) : ""}
        <section class="panel"><h2>Coaching metrics</h2>
          <div class="spread"><b>${a.score.name}</b><strong class="value">${a.score.ready ? a.score.value + " / 200" : "Needs 8 turns"}</strong></div>
          <p class="muted">${a.score.disclaimer}. ${a.motionUsed ? "GPS and phone motion" : "GPS only"}.</p>
          ${a.chairliftTip ? `<p id="lift-tip"><b>Last descent</b> · ${escapeHtml(a.chairliftTip)}</p>` : ""}
          <details><summary>All metrics and limitations</summary>
          ${a.metrics.map((m) => `<div class="metric"><div class="spread"><b>${m.label}</b><strong>${unit.metric(m)}</strong></div><small>${m.fidelity} · ${m.note}</small></div>`).join("")}</details>
        </section>
      </div>
      <div>
        <section class="panel" id="replay"><div class="spread"><h2>${runs.length ? "Run " + (selected + 1) + " replay" : "Track"}</h2><small>Altitude · ${a.altitudeSource}</small></div>
          ${trackSvg(a.points, friends, selected)}
          <div class="legend"><span>Run</span><span class="gold">Lift</span>${friends.length ? '<span class="blue">Friends</span>' : ""}<small>North up</small></div>
          ${
            runs.length
              ? `<div class="playback">
          <div class="spread"><button id="play-run">Play 10×</button><output id="readout"></output></div>
          <input type="range" id="scrub" aria-label="Run position" min="0" value="0">
          ${runs[selected].turns.length ? `<div class="spread steps"><button class="outline" id="prev-turn" aria-label="Previous turn">←</button><span id="turn-label"></span><button class="outline" id="next-turn" aria-label="Next turn">→</button></div>` : ""}
          </div>`
              : ""
          }
          <h3>Runs and lifts</h3>
          ${a.segments
            .filter((s) => s.kind !== "idle")
            .map((s) => {
              const up = s.kind === "lift";
              const label = up ? "Lift" : "Run " + ++n;
              const values = `<span>${icon(up ? "lift" : "ski")}${label}</span> <span>${duration(s.durationS)}</span> <span>${unit.height(s.verticalM)}</span><span>${unit.distance(s.distanceM)}</span>`;
              return up
                ? `<div class="split">${values}</div>`
                : `<button class="split" data-run="${n - 1}" aria-pressed="${selected === n - 1}">${values}</button>`;
            })
            .join("")}
          ${friends.length ? `<button class="link" data-page="friends">View friends</button>` : ""}
        </section>
        <section class="panel"><h2>Watch and Oura</h2>
          <p>Heart rate · ${a.heartAvgBpm ? `${Math.round(a.heartAvgBpm)} avg, ${a.heartMaxBpm} max bpm` : "No matching samples"}</p>
          <p>Watch track · ${a.watchTrackPresent ? "Present" : "Not loaded"}</p>
          <p>Oura · ${a.recovery ? `Readiness ${a.recovery.readiness ?? "–"}, sleep ${a.recovery.sleepScore ?? "–"}, HRV ${a.recovery.hrvMs ?? "–"} ms` : "Not loaded"}</p>
          <button class="link" data-page="imports">Manage imports</button>
        </section>
      </div>
    </div>
    <section class="panel" id="journal">
      <h2>Log this day</h2>
      <label for="effort">How hard did it feel?</label>
      <select id="effort"><option value="">Choose an effort</option>${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}" ${journal.effort === i + 1 ? "selected" : ""}>${i + 1} · ${i < 3 ? "Easy" : i < 6 ? "Moderate" : i < 8 ? "Hard" : "Very hard"}</option>`).join("")}</select>
      <label for="note">Notes</label>
      <textarea id="note" maxlength="800" rows="3" placeholder="Snow conditions, what clicked, what to try next…">${escapeHtml(journal.note)}</textarea>
      <p id="next" class="muted"></p>
      <p class="muted">Saves your route, sensor data, notes and any health imports in this browser. Clearing site data removes them. ${sample ? "Samples stay out of totals." : ""}</p>
      <div class="row"><button id="log">${saved ? "Update logbook" : "Save to logbook"}</button>
      <button class="link" data-page="logbook">View logbook</button></div>
      <p role="status" id="result"></p>
    </section>
    <button id="save">${icon("download")}Save session JSON</button>
    <p class="muted">Includes GPS, notes, effort and any imported health data. Keep this file private.</p>
  </section>`;
}

function dayLabel(t: number) {
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function logbookHtml(rows: Summary[], us: boolean) {
  const unit = measurements(us);
  const totals = summaryFor(rows);
  return `<div class="overline">On this device</div><h1>Logbook</h1>
 ${
   rows.length
     ? `<div class="day"><div class="summary">${totals.days} day${totals.days === 1 ? "" : "s"} <i></i> ${totals.runs} run${totals.runs === 1 ? "" : "s"} <i></i> ${unit.height(totals.vertical)} vertical</div></div>
 <p class="muted">All saved sessions, newest first. Totals exclude sample data.</p>
 ${rows
   .map(
     (s, i) => `<article class="panel entry">
 <div class="spread"><span class="overline">${s.sample ? "Sample · " : ""}${dayLabel(s.time)}</span>
 <button class="link" data-remove="${i}">Remove</button></div>
 <h2>${escapeHtml(s.name)}</h2>
 <p>${s.runs} run${s.runs === 1 ? "" : "s"} · ${unit.distance(s.distance)} · ${unit.height(s.vertical)} vertical${s.effort ? " · Effort " + s.effort + "/10" : ""}</p>
 ${s.note ? `<p class="memo">${escapeHtml(s.note)}</p>` : ""}
 <button data-open="${i}">Review day</button></article>`,
   )
   .join("")}`
     : `<section class="panel"><h2>Your first day</h2><p>Open a Slopes GPX or record a session. Choose Log this day to keep your route, effort and notes here.</p><button data-page="imports">Open imports</button></section>`
 }
 <p class="muted">Keep a backup using Save session JSON. Includes your notes and effort.</p>`;
}

export function bindReplay(
  root: HTMLElement,
  a: SessionAnalysis,
  selected: number,
  crew: CrewMember[],
  us: boolean,
) {
  const slider = root.querySelector<HTMLInputElement>("#scrub");
  if (!slider) return;
  const unit = measurements(us);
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
  function draw(i: number) {
    const p = pts[i];
    if (prev && next && label) {
      const n = turns.findIndex((t) => t.startT <= p.t && p.t < t.endT);
      const turn = turns[n];
      label.textContent = turn
        ? `Turn ${n + 1} · ${turn.direction} · ${((turn.endT - turn.startT) / 1000).toFixed(1)} s`
        : `${turns.length} estimated turns`;
      prev.disabled = !turns.some((t) => t.startT < p.t);
      next.disabled = !turns.some((t) => t.startT > p.t);
    }
    mark.setAttribute("cx", x(p.lon));
    mark.setAttribute("cy", y(p.lat));
    mark.setAttribute("visibility", "visible");
    readout.textContent = `${duration((p.t - run.startT) / 1000)} · ${unit.speed(p.speedMps)} · ${unit.height(p.altitudeM)}`;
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
      start = pts[i].t;
    play.textContent = "Pause";
    tick = window.setInterval(() => {
      if (!play.isConnected || document.hidden) {
        stop();
        return;
      }
      const now = start + (performance.now() - base) * 10;
      while (i < pts.length - 1 && pts[i + 1].t <= now) i++;
      slider.valueAsNumber = i;
      draw(i);
      if (i === pts.length - 1) stop();
    }, 75);
  };
  draw(0);
}
