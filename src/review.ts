import { measurements } from "./insights.ts";
import { summaryFor, type Summary, type Journal } from "./logbook.ts";
import { coachRuns } from "./coach.ts";
import type { CrewMember } from "./crew.ts";
import { MIN_TURN_COVERAGE, type SessionAnalysis, type HeartSample } from "./domain.ts";
import { icon } from "./icons.ts";
import { count, duration, escapeHtml } from "./format.ts";
import { trackSvg } from "./replay.ts";
import { focusLabels, practice, type Focus } from "./practice.ts";

export type ReviewView = "coach" | "replay" | "day";
export type RunView = {
  selected: number;
  focus: Focus;
  view: ReviewView;
  cursor: number;
  following?: boolean;
};

export function focusControl(focus: Focus) {
  return `<label class="focus-control"><span>Focus</span><select id="focus" aria-label="Training focus">${Object.entries(
    focusLabels,
  )
    .map(([k, v]) => `<option value="${k}" ${focus === k ? "selected" : ""}>${v}</option>`)
    .join("")}</select></label>`;
}

type Runs = ReturnType<typeof coachRuns>;

function stats(a: SessionAnalysis, unit: ReturnType<typeof measurements>) {
  const { distanceM, verticalM, topSpeedMps, durationS, runCount, liftCount } = a.day;
  const row = [
    ["Vertical", runCount ? unit.height(verticalM) : "—"],
    ["Distance", runCount ? unit.distance(distanceM) : "—"],
    ["Top speed", runCount ? unit.speed(topSpeedMps) : "—"],
    [
      "Elapsed",
      durationS < 3600
        ? duration(durationS)
        : `${Math.floor(durationS / 3600)}h${String(Math.floor((durationS % 3600) / 60)).padStart(2, "0")}m`,
    ],
  ];
  return `<div class="day"><div class="stats">${row
    .map(([label, n]) => {
      const [value, units] = n.split(" ");
      return `<div><span>${label}</span><strong>${value}</strong> ${units ? `<small>${units}</small>` : ""}</div>`;
    })
    .join("")}</div>
 <div class="summary">${count(runCount, "run")} <i></i> ${count(liftCount, "lift")} <i></i> ${a.fromSlopes ? "Slopes" : count(a.turns.length, "estimated turn")}</div></div>`;
}

function runSelect(runs: Runs, selected: number, us: boolean) {
  const { run } = runs[selected],
    u = measurements(us);
  return `<div class="run-picker">
   <select id="run-select" aria-label="Choose a run">${runs.map((_, i) => `<option value="${i}" ${i === selected ? "selected" : ""}>Run ${i + 1}</option>`).join("")}</select>
   <span>${duration(run.durationS)} · ${u.distance(run.distanceM)} · ${u.height(run.verticalM)} ↓</span>
 </div>`;
}

function coachHtml(
  runs: Runs,
  state: RunView,
  effort: number | null,
  heart: HeartSample[],
  us: boolean,
) {
  const { selected, focus } = state;
  const { turns, rhythm, run, coverage } = runs[selected];
  const sparse = coverage !== undefined && coverage < MIN_TURN_COVERAGE;
  const unit = measurements(us);
  const p = practice(runs, selected, focus, effort, heart);
  // Offer the run with the most time covered for this focus, regardless of its score.
  const alternate =
    coverage !== undefined && p.verdict === "insufficient"
      ? runs.reduce((best, candidate, index) => {
          if (!candidate.rhythm || (candidate.coverage ?? 0) <= (runs[best]?.coverage ?? 0)) return best;
          return practice(runs, index, focus).percent !== null ? index : best;
        }, -1)
      : -1;
  const previous = p.previous;
  const comparison = !previous
    ? ""
    : previous.delta === 0
      ? `Matches run ${previous.index + 1}`
      : `${previous.delta > 0 ? "+" : ""}${previous.delta} pts vs run ${previous.index + 1}`;
  const shape = p.focus === "shape";
  const first = Math.max(0, turns.length - 48);
  const visible = turns.slice(first);
  const values = visible.map((t) => (shape ? Math.abs(t.headingChangeDeg) : (t.endT - t.startT) / 1000));
  const max = values.reduce((n, v) => Math.max(n, v), 1);
  const side = rhythm?.sides;
  const prompt =
    p.verdict === "rest" ? "Recovery" : p.verdict === "insufficient" ? "Check your track" : "Next run";
  return `<div class="coach columns">
 <section class="panel coaching">
 <div class="spread"><div class="overline">${p.percent === null && coverage !== undefined ? "Run summary" : p.title}</div>${focusControl(focus)}</div>
 ${
   p.percent === null && coverage !== undefined
     ? `<div class="score-line"><strong>${unit.speed(run.topSpeedMps).split(" ")[0]}</strong>
 <div><b>${unit.speed(run.topSpeedMps).split(" ")[1]}</b><small>Top speed · Slopes</small></div></div>
 <p class="evidence">${p.focus === "rhythm" ? `Varc found ${count(turns.length, "turn")} in the GPS track. Rhythm needs at least eight.` : p.evidence}</p>`
     : `<div class="score-line"><strong>${p.percent === null ? "—" : p.percent + "%"}</strong>
 <div>${sparse ? "<b>Partial track</b>" : p.target ? `<b>${p.verdict === "met" ? "Goal met" : "Goal"} · ${p.target}%</b>` : ""}<small>${comparison}</small></div></div>
 <p class="evidence">${p.evidence}</p>`
 }
 ${coverage !== undefined ? `<p class="muted">${coverage ? `Turn estimates cover ${coverage < 0.01 ? "less than 1" : Math.round(100 * coverage)}% of run time. ` : ""}Varc skips gaps over 2.5 seconds when estimating turns.</p>` : ""}
 ${
   p.percent === null && coverage !== undefined && p.verdict !== "rest"
     ? `<button class="wide" data-view="replay">${icon("play")}Replay run ${selected + 1}</button>
 ${alternate >= 0 ? `<button class="link" data-run="${alternate}">Review turn sample on run ${alternate + 1}</button>` : ""}`
     : ` <section class="drill">
 <div class="spread"><b>${icon("gps")}${prompt}</b>${p.target ? `<button class="listen" data-listen="${p.audio}" aria-label="Listen to the drill">${icon("sound")} Listen</button>` : ""}</div>
 <p data-drill>${p.drill}</p>
 </section>
 <p class="muted goal">${sparse && p.verdict !== "rest" ? "Use this drill for practice. The sample covers only part of the run." : p.goal}</p>`
 }
 </section>
 <div>
 ${
   turns.length
     ? `<section class="panel turns">
 <div class="spread"><h2>${shape ? "Heading change" : "Turn timing"}</h2><small>${count(turns.length, "turn")}</small></div>
 <div class="bars">${visible.map((t, i) => `<i class="${t.direction}" data-time="${t.startT}" data-turn="${first + i + 1}" data-reading="${t.direction} · ${((t.endT - t.startT) / 1000).toFixed(1)} s · ${Math.round(Math.abs(t.headingChangeDeg))}°" style="height:${(100 * values[i]) / max}%"></i>`).join("")}
 <input id="turn-chart" aria-label="Inspect a turn" type="range" min="0" max="${visible.length - 1}" value="0">
 </div>
 <div class="legend"><span>Left</span><span>Right</span><small>${turns.length > 48 ? "Last 48 · " : ""}${shape ? "Degrees" : "Seconds"} · GPS</small></div>
 ${side && !shape ? `<p class="muted">Median time &nbsp; L ${side.left.toFixed(1)} s &nbsp; R ${side.right.toFixed(1)} s</p>` : ""}
 ${p.heart ? `<p class="heart">${icon("pulse")} ${p.heart.avg} avg · ${p.heart.max} max bpm <small>${count(p.heart.count, "reading")}</small></p>` : ""}
 <div class="inspect"><output for="turn-chart" id="turn-value"></output><button class="link" id="turn-replay">${icon("play")}Replay turn</button></div>
 </section>`
     : ""
 }
 <details class="panel explain"><summary>How the coach works</summary><p>Varc estimates turns from GPS. The degrees in replay show changes in direction. A steady pattern can help you practice, but terrain can call for a change of pace. The 75% target is a practice goal. Slide across the chart to inspect a turn.</p>
 <p>Auto chooses one focus for this run. Comparisons use an earlier run of similar length and pitch. Left and right describe the direction of your path. GPS cannot measure individual ski edges.</p></details>
 </div></div>`;
}

function replayHtml(
  a: SessionAnalysis,
  friends: CrewMember[],
  selected: number,
  us: boolean,
  runs: Runs,
) {
  const unit = measurements(us);
  let n = 0;
  const current = runs[selected];
  return `<div class="columns">
 <section class="panel" id="replay">
 <div class="spread"><h2>${current ? "Run " + (selected + 1) : "Day"} track</h2>${current ? '<button class="outline" id="zoom" aria-pressed="false">Follow skier</button>' : ""}</div>
 ${trackSvg(a.points, friends, selected)}
 <div class="legend"><span>Run</span><span class="gold">Lift</span>${friends.length ? '<span class="blue" id="friends-key">Friends</span>' : ""}<small>GPS · N ↑</small></div>
 ${
   current
     ? `<div class="playback">
 <div class="spread"><button id="play-run">Play 10×</button><output aria-live="off" id="readout"></output></div>
 <div class="profile"><svg id="elevation" viewBox="0 0 300 48" preserveAspectRatio="none" role="img" aria-label="Elevation during this run"></svg>
 <input type="range" id="scrub" aria-label="Run position" min="0" value="0"></div>
 ${a.fromSlopes && a.points.some((p) => p.breakBefore && p.t > current.run.startT && p.t <= current.run.endT) ? `<small>Playback skips gaps in the GPS track.</small>` : ""}
 ${current.turns.length ? `<div class="spread steps"><button class="outline" id="prev-turn" aria-label="Previous turn">←</button><span id="turn-label"></span><button class="outline" id="next-turn" aria-label="Next turn">→</button></div>` : ""}
 </div>`
     : ""
 }</section>
 <div><section class="panel splits"><h2>Runs and lifts</h2>
 ${
   a.segments
     .filter((s) => s.kind !== "idle")
     .map((s) => {
       const up = s.kind === "lift";
       const label = up ? "Lift" : "Run " + ++n;
       const values = `<span>${icon(up ? "lift" : "ski")}${label}</span><span>${duration(s.durationS)}</span><span>${unit.height(s.verticalM)}</span><span>${unit.distance(s.distanceM)}</span>`;
       return up
         ? `<div class="split">${values}</div>`
         : `<button class="split" data-run="${n - 1}" aria-pressed="${selected === n - 1}">${values}</button>`;
     })
     .join("") || "<p>No runs or lifts detected.</p>"
 }
 ${friends.length ? `<button class="link" data-page="friends">View sample friends</button>` : ""}
 </section>${current ? `<button class="outline wide" data-view="coach">Coach run ${selected + 1}</button>` : ""}
 </div></div>`;
}

function journalHtml(journal: Journal, saved: boolean, sample: boolean) {
  return `<section class="panel" id="journal">
 <h2>${saved ? "Edit entry" : "Log this day"}</h2>
 <label for="effort">How hard did it feel?</label>
 <select id="effort"><option value="">Choose an effort</option>${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}" ${journal.effort === i + 1 ? "selected" : ""}>${i + 1} · ${i < 3 ? "Easy" : i < 6 ? "Moderate" : i < 8 ? "Hard" : "Very hard"}</option>`).join("")}</select>
 <label for="note">Notes</label>
 <textarea id="note" maxlength="800" rows="3" placeholder="Snow, terrain, what you want to try next…">${escapeHtml(journal.note)}</textarea>
 <p id="next" class="muted"></p>
 <p class="muted">Your route, notes, sensor and health data stay in this browser. ${sample ? "Samples stay out of totals." : ""}</p>
 <button class="wide" id="log">${saved ? "Update logbook" : "Save to logbook"}</button>
 <div class="spread"><button class="link" data-page="logbook">Logbook</button><button id="save" class="link">${icon("download")}Save session JSON</button></div>
 <p id="result" role="status"></p>
 </section>`;
}

function detailsHtml(
  a: SessionAnalysis,
  us: boolean,
  journal: Journal,
  saved: boolean,
  sample: boolean,
) {
  const unit = measurements(us);
  const gaps = a.points.reduce((n, p) => n + Number(!!p.breakBefore), 0);
  return `<div class="columns">
 <div>${journalHtml(journal, saved, sample)}
 <p class="muted">Keep a private JSON backup. Clearing browser data deletes the logbook.</p></div>
 <div><section class="panel"><h2>Watch and Oura</h2>
 <p>Heart rate · ${a.heartAvgBpm ? `${Math.round(a.heartAvgBpm)} avg, ${a.heartMaxBpm} max bpm` : "No matching samples"}</p>
 <p>Watch track · ${a.watchTrackPresent ? "Present" : "Not loaded"}</p>
 <p>Oura · ${a.recovery ? `Readiness ${a.recovery.readiness ?? "–"}, sleep ${a.recovery.sleepScore ?? "–"}, HRV ${a.recovery.hrvMs ?? "–"} ms` : "Not loaded"}</p>
 <button class="link" data-page="imports">${icon("import")}Manage imports</button></section>
 <section class="panel"><div class="spread"><h2>Day score</h2><strong class="value">${a.score.ready ? a.score.value + " / 200" : "—"}</strong></div>
 ${a.fromSlopes ? `<p class="muted">Slopes supplied the runs, lifts, distance, vertical and top speed. Varc estimates turns from GPS.${a.score.ready ? "" : " A day score requires at least eight turns covering half the combined run time."}</p>` : ""}
 <p class="muted">${a.score.disclaimer}. ${a.motionUsed ? "GPS and phone motion" : "GPS only"}. Compare days recorded the same way.</p>
 ${gaps ? `<p class="muted">${count(gaps, "track break")} from pauses or unreliable fixes. ${a.fromSlopes ? "Slopes totals are preserved." : "Totals cover detected sections."}</p>` : ""}
 <details><summary>Measurements and limits</summary>
 ${a.metrics.map((m) => `<div class="metric"><div class="spread"><b>${m.label}</b><strong>${unit.metric(m)}</strong></div><small>${m.note}</small></div>`).join("")}
 </details></section></div></div>`;
}

export function reviewHtml(
  a: SessionAnalysis,
  state: RunView,
  friends: CrewMember[],
  us: boolean,
  journal: Journal,
  saved: boolean,
  sample: boolean,
  heart: HeartSample[],
) {
  const runs = coachRuns(a);
  const { view, selected } = state;
  const name = sample ? "Sample ski day" : a.inputName.replace(/\.gpx$/i, "");
  return `<section id="review" tabindex="-1">
 <div class="spread review-title"><div><div class="overline">${dayLabel(a.points[0].t)}</div><h1>${escapeHtml(name)}</h1></div>
 <button class="outline" id="journal-link">${icon("book")}${saved ? "Edit log" : "Log day"}</button></div>
 ${stats(a, measurements(us))}
 ${!runs.length ? '<p class="notice">No ski run detected. Check for GPS time, movement and altitude.</p>' : ""}
 <div class="view-switch" role="group" aria-label="Run review">
 ${runs.length ? `<button data-view="coach" aria-pressed="${view === "coach"}">Coach</button>` : ""}
 <button data-view="replay" id="replay-link" aria-pressed="${view === "replay"}">Replay</button>
 <button data-view="day" aria-pressed="${view === "day"}">Day log</button></div>
 ${runs.length && view !== "day" ? runSelect(runs, selected, us) : ""}
 ${view === "coach" && runs.length ? coachHtml(runs, state, journal.effort, heart, us) : view === "replay" ? replayHtml(a, friends, selected, us, runs) : detailsHtml(a, us, journal, saved, sample)}
 <button class="link" id="new">${icon("ski")}New session</button>
 </section>`;
}
function dayLabel(t: number) {
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function logbookHtml(rows: Summary[], us: boolean) {
  const unit = measurements(us);
  const totals = summaryFor(rows);
  const history = rows
    .filter((s) => !s.sample && s.rhythm != null)
    .slice(0, 7)
    .reverse();
  return `<div class="overline">On this device</div><h1>Logbook</h1>
 ${
   rows.length
     ? `<div class="day"><div class="summary">${totals.days} day${totals.days === 1 ? "" : "s"} <i></i> ${totals.runs} run${totals.runs === 1 ? "" : "s"} <i></i> ${unit.height(totals.vertical)} vertical</div></div>
 ${
   history.length >= 2
     ? `<section class="panel trends"><div class="spread"><h2>Turn rhythm</h2><small>Last ${history.length} sessions</small></div>
 <div class="trend-bars">${history.map((s) => `<button data-open="${rows.indexOf(s)}"><b>${s.rhythm}%</b><i style="height:${s.rhythm}px"></i><small>${new Date(s.time).toLocaleDateString("en-US", { month: "numeric", day: "numeric" })}</small></button>`).join("")}</div>
 <p class="muted">Share of steady turns on runs with eight or more turns. Compare similar terrain.</p></section>`
     : ""
 }
 <p class="muted">Newest first. Totals exclude samples.</p>
 ${rows
   .map(
     (s, i) => `<article class="panel entry">
 <div class="spread"><span class="overline">${s.sample ? "Sample · " : ""}${dayLabel(s.time)}</span>
 <button class="link" data-remove="${i}">Remove</button></div>
 <h2>${escapeHtml(s.name)}</h2>
 ${s.rhythm != null ? `<p class="history-focus">${s.rhythm}% rhythm · ${focusLabels[s.focus ?? "auto"]} focus</p>` : ""}
 <p>${s.runs} run${s.runs === 1 ? "" : "s"} · ${unit.distance(s.distance)} · ${unit.height(s.vertical)} vertical${s.effort ? " · Effort " + s.effort + "/10" : ""}</p>
 ${s.note ? `<p class="memo">${escapeHtml(s.note)}</p>` : ""}
 <button data-open="${i}">Review day</button></article>`,
   )
   .join("")}`
     : `<section class="panel"><h2>Your first day</h2><p>Open a Slopes GPX or record a session. Choose Log day to keep your route, effort and notes here.</p><button data-page="imports">Open imports</button></section>`
 }
 <p class="muted">Keep a backup using Save session JSON. Includes your notes and effort.</p>`;
}
