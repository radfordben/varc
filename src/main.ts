import { analyzeSession, formatMetric } from "./analyze.ts";
import { parseCrewSnapshot, type CrewMember } from "./crew.ts";
import type { SessionAnalysis, SessionInput } from "./domain.ts";
import { parseAppleHealthExport } from "./apple-health.ts";
import { parseOuraExport } from "./oura.ts";
import { parseGpx, parseSessionInput, parseWatchImport } from "./parse.ts";
import { SessionRecorder } from "./record.ts";
import { VideoCoach } from "./video.ts";

const recorder = new SessionRecorder();
const videoCoach = new VideoCoach();
const skierId = sessionStorage.getItem("varc-skier-id") ?? crypto.randomUUID();
sessionStorage.setItem("varc-skier-id", skierId);

let analysis: SessionAnalysis | null = null;
let currentInput: SessionInput | null = null;
let liveTimer: number | null = null;
let crewTimer: number | null = null;
let error: string | null = null;
let friends: CrewMember[] = [];
let crewNote = "Replay the sample day to place demo friends on the track.";
let appleHealthNote = "No Apple Health export loaded.";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Missing #app");

function publicUrl(path: string): string {
  return `${import.meta.env.BASE_URL}${path.replace(/^\//, "")}`;
}

function visibleError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.trim() || "The action failed";
}

function clearErrors(): void {
  error = null;
  recorder.clearError();
}

function stopLiveUpdates(): void {
  if (liveTimer !== null) window.clearInterval(liveTimer);
  if (crewTimer !== null) window.clearInterval(crewTimer);
  liveTimer = null;
  crewTimer = null;
}

function bringReviewIntoView(): void {
  app!.querySelector("#review")?.scrollIntoView({ block: "start" });
}

function show(input: SessionInput): void {
  currentInput = input;
  analysis = analyzeSession(input);
  clearErrors();
  render();
  bringReviewIntoView();
}

function fail(err: unknown): void {
  error = visibleError(err);
  render();
}

async function replaySample(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-day.json"));
  if (!response.ok) throw new Error("Sample day fixture is missing");
  show(parseSessionInput(await response.json()));
  await loadSampleFriends();
  bringReviewIntoView();
}

async function replayGpx(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-day.gpx"));
  if (!response.ok) throw new Error("Sample GPX fixture is missing");
  show(parseGpx(await response.text(), "Sample Slopes GPX"));
  await loadSampleFriends();
  bringReviewIntoView();
}

async function loadSampleFriends(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-friends.json"));
  if (!response.ok) throw new Error("Sample friends fixture is missing");
  friends = parseCrewSnapshot(await response.json()).friends;
  crewNote = "Demo friends from the sample crew file. Live sharing uses this Varc server.";
  render();
}

async function loadSampleClip(): Promise<void> {
  videoCoach.loadClip(publicUrl("fixtures/sample-coach.webm"));
  render();
}

async function shareLocation(): Promise<void> {
  const point = recorder.snapshot().geo.at(-1) ?? currentInput?.geo.at(-1);
  if (!point) throw new Error("Record or replay a session before sharing location");
  const response = await fetch("/api/crew", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: skierId,
      name: "You",
      lat: point.lat,
      lon: point.lon,
      t: point.t,
    }),
  });
  if (!response.ok) throw new Error("Crew sharing needs the Varc dev or preview server");
  await refreshCrew();
}

async function refreshCrew(): Promise<void> {
  const response = await fetch("/api/crew");
  if (!response.ok) return;
  const live = parseCrewSnapshot(await response.json()).friends.filter(
    (friend) => friend.id !== skierId,
  );
  if (live.length > 0) {
    friends = live;
    crewNote = "Live friends from phones sharing location on this Varc server.";
    render();
  }
}

async function startRecord(): Promise<void> {
  try {
    clearErrors();
    await recorder.start(() => {
      if (recorder.snapshot().phase !== "recording") stopLiveUpdates();
      render();
    });
    if (recorder.snapshot().phase === "recording") {
      liveTimer = window.setInterval(() => {
        render();
        void shareLocation().catch(() => undefined);
      }, 1000);
      crewTimer = window.setInterval(() => {
        void refreshCrew();
      }, 2000);
    }
    render();
  } catch (err) {
    fail(err);
  }
}

function stopRecord(): void {
  try {
    stopLiveUpdates();
    show(recorder.stop());
  } catch (err) {
    fail(err);
  }
}

async function openCamera(): Promise<void> {
  try {
    await videoCoach.openCamera();
    render();
    const preview = app!.querySelector<HTMLVideoElement>("#camera-preview");
    const stream = videoCoach.streamHandle();
    if (preview && stream) {
      preview.srcObject = stream;
      await preview.play();
    }
  } catch (err) {
    fail(err);
  }
}

function startClip(): void {
  try {
    videoCoach.startRecording();
    render();
    const preview = app!.querySelector<HTMLVideoElement>("#camera-preview");
    const stream = videoCoach.streamHandle();
    if (preview && stream) preview.srcObject = stream;
  } catch (err) {
    fail(err);
  }
}

async function stopClip(): Promise<void> {
  try {
    await videoCoach.stopRecording();
    videoCoach.close();
    render();
  } catch (err) {
    fail(err);
  }
}

function applyOuraExport(text: string, filename: string): void {
  if (!currentInput) {
    throw new Error("Replay or import a ski session before adding Oura context");
  }
  const imported = parseOuraExport(text, filename);
  const merged: SessionInput = { ...currentInput };
  if (imported.heart.length > 0) merged.heart = imported.heart;
  if (imported.recovery) merged.recovery = imported.recovery;
  show(merged);
}

async function loadSampleOura(path: string): Promise<void> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Sample Oura fixture is missing: ${path}`);
  applyOuraExport(await response.text(), path);
}

async function applyAppleHealth(bytes: Uint8Array, filename: string): Promise<void> {
  if (!currentInput) {
    throw new Error("Replay or import a ski session before adding Watch, Apple Health, or Oura context");
  }
  const imported = await parseAppleHealthExport(bytes, filename);
  const merged: SessionInput = { ...currentInput };
  if (imported.heart.length > 0) merged.heart = imported.heart;
  if (imported.track.length > 0) merged.watchTrack = imported.track;
  const missing = imported.unread.length > 0 ? ` ${imported.unread.join(" ")}` : "";
  appleHealthNote = `Loaded ${filename}. XML files: ${imported.xmlFiles.join(", ") || "none"}. Heart-rate samples: ${imported.heart.length}. GPX route points: ${imported.track.length}.${missing}`;
  show(merged);
}

async function loadSampleAppleHealth(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-apple-health.zip"));
  if (!response.ok) throw new Error("Sample Apple Health export fixture is missing");
  await applyAppleHealth(new Uint8Array(await response.arrayBuffer()), "sample-apple-health.zip");
}

async function onFile(
  event: Event,
  kind: "gpx" | "session" | "watch" | "oura" | "apple",
): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (kind === "apple") {
      await applyAppleHealth(new Uint8Array(await file.arrayBuffer()), file.name);
      return;
    }
    const text = await file.text();
    if (kind === "gpx") {
      show(parseGpx(text, file.name));
      return;
    }
    if (kind === "oura") {
      applyOuraExport(text, file.name);
      return;
    }
    const json = JSON.parse(text) as unknown;
    if (kind === "session") {
      show(parseSessionInput(json));
      return;
    }
    if (!currentInput) {
      throw new Error("Replay or import a ski session before adding Watch, Apple Health, or Oura context");
    }
    const merged: SessionInput = { ...currentInput };
    const watch = parseWatchImport(json);
    merged.heart = watch.heart;
    merged.watchTrack = watch.track;
    show(merged);
  } catch (err) {
    fail(err);
  } finally {
    input.value = "";
  }
}

function trackSvg(current: SessionAnalysis, crew: CrewMember[]): string {
  const lats = [...current.points.map((point) => point.lat), ...crew.map((friend) => friend.lat)];
  const lons = [...current.points.map((point) => point.lon), ...crew.map((friend) => friend.lon)];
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
  const marks = crew
    .map(
      (friend) =>
        `<g><circle cx="${x(friend.lon)}" cy="${y(friend.lat)}" r="6" fill="#2f6f8f" /><text x="${x(friend.lon) + 8}" y="${y(friend.lat) - 8}" font-size="12" fill="#1c2421">${friend.name}</text></g>`,
    )
    .join("");
  return `<svg class="track" viewBox="0 0 ${w} ${h}" role="img" aria-label="Ski track with friends">${paths.join("")}${marks}</svg>`;
}

function stroke(kind: string): string {
  if (kind === "run") return "#1f4d3a";
  if (kind === "lift") return "#8a5a12";
  return "#8a938c";
}

function render(): void {
  const snap = recorder.snapshot();
  const video = videoCoach.snapshot();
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
      <h2>Record on this phone</h2>
      <p>The live path is this phone browser. Varc reads Geolocation and DeviceMotion. Keep the phone in a pocket and tap Record.</p>
      <div class="row">
        ${
          recording
            ? `<button id="stop">Stop recording</button>`
            : `<button id="record">Record session</button>`
        }
        <button class="secondary" id="share">Share my location</button>
        <button class="ghost" id="demo">Replay sample day</button>
        <button class="ghost" id="gpx-demo">Replay sample GPX</button>
      </div>
      <p class="muted">Browser altitude is GPS altitude, not the iPhone barometer. Replay stays available so the demo can run without a ski day.</p>
      <div class="row">
        <label class="ghost">Import Slopes GPX <input id="gpx" type="file" accept=".gpx,application/gpx+xml,text/xml" hidden /></label>
        <label class="ghost">Import session JSON <input id="session" type="file" accept="application/json" hidden /></label>
        <label class="ghost">Add Watch JSON <input id="watch" type="file" accept="application/json" hidden /></label>
        <label class="ghost">Add Apple Health export <input id="apple" type="file" accept=".zip,.xml,application/zip,text/xml" hidden /></label>
        <label class="ghost">Add Oura CSV or JSON <input id="oura" type="file" accept=".csv,text/csv,application/json" hidden /></label>
      </div>
      ${recording ? `<p>Recording. GPS points: ${snap.geo.length}. Motion samples: ${snap.motion.length}.</p>` : ""}
      ${error ? `<p class="error">${error}</p>` : ""}
      ${snap.error ? `<p class="error">${snap.error}</p>` : ""}
    </div>
    <div class="card">
      <h2>Friends on the mountain</h2>
      <p class="muted">${crewNote}</p>
      <div class="row">
        <button class="secondary" id="sample-crew">Show sample friends</button>
        <button class="ghost" id="refresh-crew">Refresh live friends</button>
      </div>
      ${
        friends.length
          ? friends.map((friend) => `<div class="segment"><span>${friend.name}</span><span>${friend.lat.toFixed(5)}, ${friend.lon.toFixed(5)}</span></div>`).join("")
          : "<p>No friends on the map yet.</p>"
      }
    </div>
    <div class="card">
      <h2>Video coach</h2>
      <p>A second phone films the skier. Open the camera on that phone, record a clip, then review it here. This is not a Carv sensor score.</p>
      <div class="row">
        <button id="open-camera">Open camera</button>
        ${video.phase === "preview" ? `<button class="secondary" id="start-clip">Start clip</button>` : ""}
        ${video.phase === "recording" ? `<button id="stop-clip">Stop clip</button>` : ""}
        <button class="ghost" id="sample-clip">Play sample clip</button>
      </div>
      ${
        video.phase === "preview" || video.phase === "recording"
          ? `<video id="camera-preview" class="clip" autoplay muted playsinline></video>`
          : ""
      }
      ${video.clipUrl ? `<video class="clip" src="${video.clipUrl}" controls playsinline></video>` : ""}
    </div>
    ${analysis ? reviewHtml(analysis) : `<div class="card"><p>Record on this phone, or replay the sample day to verify Varc without a live ski day.</p></div>`}
    <div class="card">
      <h2>Watch and Oura</h2>
      <p>This phone browser cannot read the Apple Watch Ultra 2 or the Oura Ring 4. It cannot read Watch live GPS, Watch altitude, Watch wrist motion, Watch heart rate, Oura live accelerometer, Oura heart rate, or Oura ski-day detection. Varc does not stream Watch or Oura data.</p>
      <p>Slopes GPX is the documented ski-track export. Oura documents a Membership Hub CSV export, with fields from the Oura API v2 heart-rate and readiness models. Apple documents Export All Health Data as XML. This import accepts that XML, or a zip that contains the XML. A published Apple Health export names heart-rate records as Record type HKQuantityTypeIdentifierHeartRate, with startDate and value, and names a workout route as WorkoutRoute with FileReference path. Varc reads those fields. Watch JSON still works. Varc does not stream Watch or Oura data. Imported files do not change the run score.</p>
      <p>${appleHealthNote}</p>
      <div class="row">
        <button class="ghost" id="sample-apple-health">Load sample Apple Health export</button>
        <button class="ghost" id="sample-oura-hr">Load sample Oura heart-rate CSV</button>
        <button class="ghost" id="sample-oura-ready">Load sample Oura readiness CSV</button>
      </div>
    </div>
    <div class="card">
      <h2>Not verified on hardware</h2>
      <p>This build was not run on a real iPhone 15 Pro, Apple Watch Ultra 2, or Oura Ring 4. Live Core Motion, the phone barometer, Watch sensors, and Oura sensors were not measured on those devices. The demo path replays a sample track, sample friends, and a sample coach clip.</p>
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
  app!.querySelector("#share")?.addEventListener("click", () => {
    void shareLocation().catch(fail);
  });
  app!.querySelector("#sample-crew")?.addEventListener("click", () => {
    void loadSampleFriends().catch(fail);
  });
  app!.querySelector("#refresh-crew")?.addEventListener("click", () => {
    void refreshCrew().catch(fail);
  });
  app!.querySelector("#open-camera")?.addEventListener("click", () => void openCamera());
  app!.querySelector("#start-clip")?.addEventListener("click", startClip);
  app!.querySelector("#stop-clip")?.addEventListener("click", () => void stopClip());
  app!.querySelector("#sample-clip")?.addEventListener("click", () => {
    void loadSampleClip().catch(fail);
  });
  app!.querySelector("#sample-apple-health")?.addEventListener("click", () => {
    void loadSampleAppleHealth().catch(fail);
  });
  app!.querySelector("#sample-oura-hr")?.addEventListener("click", () => {
    void loadSampleOura(publicUrl("fixtures/sample-oura-heartrate.csv")).catch(fail);
  });
  app!.querySelector("#sample-oura-ready")?.addEventListener("click", () => {
    void loadSampleOura(publicUrl("fixtures/sample-oura-readiness.csv")).catch(fail);
  });
  bindFile("#gpx", "gpx");
  bindFile("#session", "session");
  bindFile("#watch", "watch");
  bindFile("#apple", "apple");
  bindFile("#oura", "oura");
}

function bindFile(
  selector: string,
  kind: "gpx" | "session" | "watch" | "oura" | "apple",
): void {
  const input = app!.querySelector<HTMLInputElement>(selector);
  const label = input?.parentElement;
  label?.addEventListener("click", () => input?.click());
  input?.addEventListener("change", (event) => void onFile(event, kind));
}

function reviewHtml(current: SessionAnalysis): string {
  const kmh = (current.day.topSpeedMps * 3.6).toFixed(1);
  const score = current.score.ready ? `${current.score.value}` : `needs ${8} turns`;
  return `
    <div class="card" id="review">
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
      <p class="muted">Green is a ski run. Brown is a lift. Blue marks are friends. Altitude source: ${current.altitudeSource}.</p>
      ${trackSvg(current, friends)}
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
