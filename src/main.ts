import { analyzeSession, formatMetric } from "./analyze.ts";
import type { SessionAnalysis, SessionInput } from "./domain.ts";
import { parseGpx, parseOuraImport, parseSessionInput, parseWatchImport } from "./parse.ts";
import { SessionRecorder } from "./record.ts";

const recorder = new SessionRecorder();
let analysis: SessionAnalysis | null = null;
let currentInput: SessionInput | null = null;
let liveTimer: number | null = null;
let error: string | null = null;

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Missing #app");

function show(input: SessionInput): void {
  currentInput = input;
  analysis = analyzeSession(input);
  error = null;
  render();
}

function fail(err: unknown): void {
  error = err instanceof Error ? err.message : String(err);
  render();
}

async function replaySample(): Promise<void> {
  const response = await fetch("/fixtures/sample-day.json");
  if (!response.ok) throw new Error("Sample day fixture is missing");
  show(parseSessionInput(await response.json()));
}

async function replayGpx(): Promise<void> {
  const response = await fetch("/fixtures/sample-day.gpx");
  if (!response.ok) throw new Error("Sample GPX fixture is missing");
  show(parseGpx(await response.text(), "Sample Slopes GPX"));
}

async function startRecord(): Promise<void> {
  try {
    await recorder.start();
    liveTimer = window.setInterval(render, 500);
    render();
  } catch (err) {
    fail(err);
  }
}

function stopRecord(): void {
  try {
    if (liveTimer !== null) window.clearInterval(liveTimer);
    liveTimer = null;
    show(recorder.stop());
  } catch (err) {
    fail(err);
  }
}

async function onFile(event: Event, kind: "gpx" | "session" | "watch" | "oura"): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    if (kind === "gpx") {
      show(parseGpx(text, file.name));
      return;
    }
    const json = JSON.parse(text) as unknown;
    if (kind === "session") {
      show(parseSessionInput(json));
      return;
    }
    if (!currentInput) {
      throw new Error("Replay or import a ski session before adding Watch or Oura context");
    }
    const merged: SessionInput = { ...currentInput };
    if (kind === "watch") {
      const watch = parseWatchImport(json);
      merged.heart = watch.heart;
      merged.watchTrack = watch.track;
    } else {
      merged.recovery = parseOuraImport(json);
    }
    show(merged);
  } catch (err) {
    fail(err);
  } finally {
    input.value = "";
  }
}

function trackSvg(current: SessionAnalysis): string {
  const lats = current.points.map((point) => point.lat);
  const lons = current.points.map((point) => point.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const pad = 16;
  const w = 640;
  const h = 280;
  const x = (lon: number) =>
    pad + ((lon - minLon) / Math.max(0.00001, maxLon - minLon)) * (w - pad * 2);
  const y = (lat: number) =>
    pad + (1 - (lat - minLat) / Math.max(0.00001, maxLat - minLat)) * (h - pad * 2);
  const paths: string[] = [];
  let currentKind = current.points[0]?.kind ?? "idle";
  let d = `M ${x(current.points[0].lon)} ${y(current.points[0].lat)}`;
  for (let i = 1; i < current.points.length; i += 1) {
    const point = current.points[i];
    if (point.kind !== currentKind) {
      paths.push(
        `<path d="${d}" fill="none" stroke="${stroke(currentKind)}" stroke-width="3" />`,
      );
      currentKind = point.kind;
      d = `M ${x(current.points[i - 1].lon)} ${y(current.points[i - 1].lat)}`;
    }
    d += ` L ${x(point.lon)} ${y(point.lat)}`;
  }
  paths.push(`<path d="${d}" fill="none" stroke="${stroke(currentKind)}" stroke-width="3" />`);
  return `<svg class="track" viewBox="0 0 ${w} ${h}" role="img" aria-label="Ski track">${paths.join("")}</svg>`;
}

function stroke(kind: string): string {
  if (kind === "run") return "#1f4d3a";
  if (kind === "lift") return "#8a5a12";
  return "#8a938c";
}

function render(): void {
  const snap = recorder.snapshot();
  const recording = snap.phase === "recording";
  app!.innerHTML = `
    <h1>Varc</h1>
    <p class="muted">Phone ski day log and coaching approximation.</p>
    <div class="banner">
      <b>Custom approximation, not Ski:IQ.</b>
      Varc does not claim edge angle, ski-to-ski similarity, or Carv Ski:IQ.
      Those need boot sensors and Carv's model. Cheap boot sensors are out of scope for this version.
    </div>
    <div class="card">
      <h2>Start</h2>
      <div class="row">
        <button id="demo">Replay sample day</button>
        <button class="secondary" id="gpx-demo">Replay sample GPX</button>
        ${
          recording
            ? `<button id="stop">Stop recording</button>`
            : `<button class="ghost" id="record">Record session</button>`
        }
      </div>
      <p class="muted">Recording uses this device's GPS and motion sensors. Browser altitude is GPS altitude, not the iPhone barometer. Live Watch and Oura streams were not verified.</p>
      <div class="row">
        <label class="ghost">Import GPX <input id="gpx" type="file" accept=".gpx,application/gpx+xml,text/xml" hidden /></label>
        <label class="ghost">Import session JSON <input id="session" type="file" accept="application/json" hidden /></label>
        <label class="ghost">Add Watch file <input id="watch" type="file" accept="application/json" hidden /></label>
        <label class="ghost">Add Oura file <input id="oura" type="file" accept="application/json" hidden /></label>
      </div>
      ${recording ? `<p>Recording. GPS points: ${snap.geo.length}. Motion samples: ${snap.motion.length}.</p>` : ""}
      ${error ? `<p class="error">${error}</p>` : ""}
      ${snap.error ? `<p class="error">${snap.error}</p>` : ""}
    </div>
    ${analysis ? reviewHtml(analysis) : `<div class="card"><p>Replay the sample day to verify Varc without a live ski day.</p></div>`}
    <div class="card">
      <h2>Not verified on hardware</h2>
      <p>This build was not run on a real iPhone 15 Pro, Apple Watch Ultra 2, or Oura Ring 4. Live Core Motion, the phone barometer, Watch GPS, Watch heart rate, and Oura recovery were not measured on those devices. The demo path replays a sample track with phone-like GPS, barometer, and motion, plus optional Watch and Oura files.</p>
    </div>
  `;

  app!.querySelector("#demo")?.addEventListener("click", () => {
    void replaySample().catch(fail);
  });
  app!.querySelector("#gpx-demo")?.addEventListener("click", () => {
    void replayGpx().catch(fail);
  });
  app!.querySelector("#record")?.addEventListener("click", () => void startRecord());
  app!.querySelector("#stop")?.addEventListener("click", stopRecord);
  bindFile("#gpx", "gpx");
  bindFile("#session", "session");
  bindFile("#watch", "watch");
  bindFile("#oura", "oura");
}

function bindFile(selector: string, kind: "gpx" | "session" | "watch" | "oura"): void {
  const input = app!.querySelector<HTMLInputElement>(selector);
  const label = input?.parentElement;
  label?.addEventListener("click", () => input?.click());
  input?.addEventListener("change", (event) => void onFile(event, kind));
}

function reviewHtml(current: SessionAnalysis): string {
  const kmh = (current.day.topSpeedMps * 3.6).toFixed(1);
  const score = current.score.ready
    ? `${current.score.value}`
    : `needs ${8} turns`;
  return `
    <div class="card">
      <h2>${current.inputName}</h2>
      <p>${current.story}</p>
      <div class="stats">
        <div class="stat"><span class="tag">Runs</span><b>${current.day.runCount}</b></div>
        <div class="stat"><span class="tag">Lifts</span><b>${current.day.liftCount}</b></div>
        <div class="stat"><span class="tag">Distance</span><b>${(current.day.distanceM / 1000).toFixed(2)} km</b></div>
        <div class="stat"><span class="tag">Vertical</span><b>${Math.round(current.day.verticalM)} m</b></div>
        <div class="stat"><span class="tag">Top speed</span><b>${kmh} km/h</b></div>
        <div class="stat"><span class="tag">${current.score.name}</span><b>${score}</b><span class="muted">${current.score.disclaimer}</span></div>
      </div>
    </div>
    <div class="card">
      <h2>Track</h2>
      <p class="muted">Green is a ski run. Brown is a lift. Altitude source: ${current.altitudeSource}.</p>
      ${trackSvg(current)}
    </div>
    <div class="card">
      <h2>Runs and lifts</h2>
      ${current.segments
        .filter((segment) => segment.kind !== "idle")
        .map(
          (segment) =>
            `<div class="segment ${segment.kind}"><span>${segment.kind}</span><span>${Math.round(segment.durationS)} s · ${(segment.distanceM / 1000).toFixed(2)} km · ${Math.round(segment.verticalM)} m</span></div>`,
        )
        .join("")}
    </div>
    <div class="card">
      <h2>Coaching metrics</h2>
      ${current.metrics
        .map(
          (metric) =>
            `<div class="metric"><div><b>${metric.label}</b><div class="muted">${metric.note}</div></div><div>${formatMetric(metric)}<div class="tag">${metric.fidelity}</div></div></div>`,
        )
        .join("")}
    </div>
    <div class="card">
      <h2>Chairlift tip</h2>
      <p>${current.chairliftTip ?? "No tip until a run is detected."}</p>
    </div>
    <div class="card">
      <h2>Optional context</h2>
      <p>Heart rate: ${current.heartAvgBpm ? `${Math.round(current.heartAvgBpm)} avg, ${current.heartMaxBpm} max` : "not loaded"}. Watch track: ${current.watchTrackPresent ? "present" : "not loaded"}.</p>
      <p>Oura recovery: ${
        current.recovery
          ? `readiness ${current.recovery.readiness ?? "n/a"}, sleep ${current.recovery.sleepScore ?? "n/a"}, HRV ${current.recovery.hrvMs ?? "n/a"} ms`
          : "not loaded"
      }. Recovery does not change the run score.</p>
    </div>
  `;
}

render();
