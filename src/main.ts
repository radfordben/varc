import { slopesFiles, readSlopes } from "./slopes.ts";
import { measurements, effortTip } from "./insights.ts";
import { readJournal, entryFor, logbook, withContext, type Journal, type Summary } from "./logbook.ts";
import { focusControl, logbookHtml, reviewHtml, type ReviewView, type RunView } from "./review.ts";
import { focusLabels, type Focus } from "./practice.ts";
import { count, duration, escapeHtml } from "./format.ts";
import { bindChart, bindReplay, trackSvg } from "./replay.ts";
import { liftCue } from "./coach.ts";
import { icon } from "./icons.ts";
import { analyzeSession } from "./analyze.ts";
import { parseCrewSnapshot, type CrewMember } from "./crew.ts";
import type { SessionAnalysis, SessionInput } from "./domain.ts";
import { listAppleWorkouts, type AppleWorkout, parseAppleHealthExport } from "./apple-health.ts";
import { parseOuraExport } from "./oura.ts";
import { parseGpx, parseSessionInput, parseWatchImport, parseWatchSession } from "./parse.ts";
import { SessionRecorder } from "./record.ts";
import { VideoCoach, bindClip } from "./video.ts";

const recorder = new SessionRecorder();
const videoCoach = new VideoCoach();
const liveCrewAvailable = import.meta.env.BASE_URL === "/" && import.meta.env.VITE_STATIC !== "1";
const skierId = crypto.randomUUID();

let analysis: SessionAnalysis | null = null;
let currentInput: SessionInput | null = null;
let liveTimer: number | null = null;
let us = false;
try {
  us = localStorage.getItem("varc-units") === "mi";
} catch {}
let rows: Summary[] = [];
let sample = false;
let saved = false;
let journal: Journal = { effort: null, note: "" };
let draft: SessionInput | undefined;
let storageError = false;
let lastBackup = 0;
let wake: WakeLockSentinel | undefined;
const pages = ["session", "logbook", "video", "imports"] as const;
type Page = (typeof pages)[number] | "friends";
let page: Page = "session";
let reviewing = false;
let sessionFocus: Focus = "auto";
try {
  const f = localStorage.getItem("varc-focus");
  if (f && Object.hasOwn(focusLabels, f)) sessionFocus = f as Focus;
} catch {}
let state: RunView = { view: "coach", focus: sessionFocus, selected: 0, cursor: 0 };
let workouts: AppleWorkout[] = [];
let dirty = false;
let importing = false;
let starting = false;
let lastCheck = 0;
let lastCue: ReturnType<typeof liftCue> = null;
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

async function stayAwake() {
  if (!navigator.wakeLock || liveTimer === null || document.hidden || (wake && !wake.released)) return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (liveTimer === null) await lock.release();
    else wake = lock;
  } catch {
    /* The screen may still lock under power saving. */
  }
}
async function backup() {
  if (recorder.liveStats().points < 2) return;
  lastBackup = Date.now();
  draft = recorder.draft();
  try {
    await logbook.checkpoint(draft);
  } catch {
    storageError = true;
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopSpeech();
  if (liveTimer === null) return;
  if (document.hidden) {
    lastCue = null;
    void backup();
  } else {
    void stayAwake();
    updateLive();
  }
});

function stopLiveUpdates(): void {
  void wake?.release();
  wake = undefined;
  if (liveTimer !== null) window.clearInterval(liveTimer);
  lastCue = null;
  voiceOn = false;
  stopSpeech();
  liveTimer = null;
  lastCheck = 0;
}

function bringReviewIntoView(): void {
  app!.querySelector<HTMLElement>("#review")?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function show(
  input: SessionInput,
  updating = false,
  example = false,
  stored?: Summary,
  imported?: Journal,
): void {
  if (liveTimer !== null || starting) throw new Error("Stop recording before opening a session.");
  const start = input.geo[0].t;
  const end = input.geo.at(-1)!.t;
  const during = (row: { t: number }) => row.t >= start && row.t <= end;
  const session = {
    ...input,
    heart: input.heart.filter(during),
    watchTrack: input.watchTrack.filter(during),
  };
  analysis = analyzeSession(session);
  currentInput = session;
  workouts = [];
  dirty = updating || !!imported?.note || !!imported?.effort;
  if (updating) state.view = "day";
  if (!updating) {
    saved = !!stored;
    sample = example;
    journal = {
      effort: stored?.effort ?? imported?.effort ?? null,
      note: stored?.note ?? imported?.note ?? "",
      focus: stored?.focus ?? imported?.focus ?? sessionFocus,
    };
    appleHealthNote = "No Apple Health export loaded.";
    friends = [];
    crewNote = "No friends on the map yet.";
    state = {
      view: analysis.day.runCount ? "coach" : "day",
      focus: journal.focus!,
      selected: Math.max(0, analysis.day.runCount - 1),
      cursor: 0,
    };
  }
  page = "session";
  reviewing = true;
  clearErrors();
  render();
  bringReviewIntoView();
}

function fail(err: unknown): void {
  error = visibleError(err);
  render();
  app!.querySelector(".error")?.scrollIntoView({ block: "center" });
}

async function replaySample(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-day.json"));
  if (!response.ok) throw new Error("Sample day fixture is missing");
  show(parseSessionInput(await response.json()), false, true);
  await loadSampleFriends();
}

async function replayGpx(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-day.gpx"));
  if (!response.ok) throw new Error("Sample GPX fixture is missing");
  show(parseGpx(await response.text(), "Sample Slopes GPX", true), false, true);
  await loadSampleFriends();
}

async function loadSampleFriends(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-friends.json"));
  if (!response.ok) throw new Error("Sample friends fixture is missing");
  const snapshot = await response.json();
  if (!sample || liveTimer !== null) return;
  friends = parseCrewSnapshot(snapshot).friends;
  crewNote = "Sample locations for this replay.";
  if (page === "friends" || (page === "session" && reviewing && state.view === "replay")) render();
}

async function shareLocation(): Promise<void> {
  const point = liveTimer !== null ? recorder.liveStats().last : currentInput?.geo.at(-1);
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
  await refreshCrew(true);
}

async function refreshCrew(shared = false): Promise<void> {
  const response = await fetch("/api/crew");
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Live friends need the Varc dev or preview server.");
  const live = parseCrewSnapshot(await response.json()).friends.filter(
    (friend) => friend.id !== skierId,
  );
  friends = live;
  crewNote =
    (shared ? "Shared one location point. " : "") +
    (live.length
      ? "Last shared locations on this Varc server."
      : "No other phones have shared a location yet.");
  clearErrors();
  render();
}

const voice = new Audio();
let voiceOn = false;
let spoken = 0;
function stopSpeech() {
  voice.pause();
  const b = app!.querySelector<HTMLElement>("[data-listen]");
  if (b) {
    b.innerHTML = icon("sound") + " Listen";
    b.setAttribute("aria-label", "Listen to the drill");
  }
}
voice.onended = stopSpeech;
async function speak(key: string, button?: HTMLElement) {
  if (!voice.paused) {
    stopSpeech();
    if (button) return;
  }
  voice.src = publicUrl("coach/" + key + ".mp3");
  try {
    await voice.play();
    if (button) {
      button.innerHTML = icon("pause") + " Stop";
      button.setAttribute("aria-label", "Stop the drill");
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return;
    voiceOn = false;
    const control = app!.querySelector<HTMLInputElement>("#voice-on");
    if (control) control.checked = false;
    const target = button ?? app!.querySelector("#audio-status");
    if (target) target.textContent = "Audio unavailable";
  }
}

function updateLive() {
  if (liveTimer === null) return;
  const { points, startedAt, last, error, paused } = recorder.liveStats();
  const now = Date.now();
  const unit = measurements(us);
  const stale = paused || !last || now - last.t > 15000 || !!error;
  const status = app!.querySelector("#live");
  const time = app!.querySelector("#elapsed");
  const backupStatus = app!.querySelector("#backup");
  const summary = app!.querySelector("#live-stats");
  if (time) time.textContent = duration((now - startedAt) / 1000);
  if (status)
    status.textContent = paused
      ? "GPS and motion paused"
      : error ||
        (stale
          ? "Waiting for GPS…"
          : [
              points === 1 ? "1 GPS fix" : points + " GPS fixes",
              last.altitudeM === null ? "No altitude" : unit.height(last.altitudeM),
              last.speedMps !== null && last.speedMps >= 0 && last.speedMps <= 45
                ? unit.speed(last.speedMps)
                : "",
            ]
              .filter(Boolean)
              .join(" · "));
  if (summary && points < 2) summary.textContent = paused ? "Paused" : "Waiting for a track";
  if (backupStatus)
    backupStatus.textContent = storageError
      ? "GPS backup unavailable. Keep this page open."
      : "A GPS draft stays on this device until you log or discard it.";
  if (!paused && now - lastBackup >= 15000 && points >= 2) void backup();
  if (stale || document.hidden) lastCue = null;
  if (points >= 2 && (now - lastCheck >= 10000 || !summary?.textContent || lastCue)) {
    if (!stale && !document.hidden) lastCue = liftCue(recorder.recentTrack(), sessionFocus);
    if (now - lastCheck >= 10000 || !summary?.textContent) {
      lastCheck = now;
      const a = analyzeSession(recorder.draft());
      const kind = a.segments.at(-1)?.kind;
      if (summary)
        summary.textContent = `${paused ? "Paused" : stale ? "Searching" : kind === "run" ? "Downhill" : kind === "lift" ? "Lift" : "Tracking"} · ${count(a.day.runCount, "run")} · ${unit.height(a.day.verticalM)} vertical`;
    }
  }
  const cue = app!.querySelector("#cue");
  if (cue) cue.textContent = lastCue ? `${lastCue.title} · ${lastCue.percent}% · ${lastCue.drill}` : "";
  const toggle = app!.querySelector<HTMLInputElement>("#voice-on");
  const moving = last && ((last.speedMps ?? 0) > 2 || (points > 1 && last.speedMps === null));
  const blocked = paused || document.hidden || !!error || (!!last && stale) || (!lastCue && moving);
  if (toggle) toggle.disabled = !voiceOn && !!blocked;
  if (!lastCue && !voice.paused && (spoken || blocked)) stopSpeech();
  if (lastCue && voiceOn && lastCue.runEndT > spoken) {
    spoken = lastCue.runEndT;
    void speak(lastCue.audio);
  }
}

async function startRecord(gpsOnly = false): Promise<void> {
  if (starting || liveTimer !== null) return;
  if (!allowReplace()) return;
  if (draft) return fail("Save or discard the previous GPS draft before starting a new recording.");
  starting = true;
  try {
    clearErrors();
    const ready = recorder.start(() => {
      void backup();
      stopLiveUpdates();
      page = "session";
      reviewing = false;
      render();
    }, gpsOnly);
    render();
    await ready;
    if (recorder.liveStats().phase === "recording") {
      liveTimer = window.setInterval(updateLive, 1000);
      lastBackup = 0;
      spoken = 0;
      voiceOn = false;
      void stayAwake();
      friends = [];
      crewNote = "Share a point to see other phones on this server.";
    }
  } catch (err) {
    recorder.abort();
    error = visibleError(err);
  } finally {
    starting = false;
    render();
  }
}

function stopRecord(): void {
  try {
    stopLiveUpdates();
    const session = recorder.stop();
    void backup();
    show(session);
  } catch (err) {
    fail(err);
  }
}

async function openCamera(): Promise<void> {
  try {
    const button = app!.querySelector<HTMLButtonElement>("#open-camera")!;
    button.disabled = true;
    await videoCoach.openCamera(() => button.isConnected);
    if (page === "video" && videoCoach.streamHandle()) render();
  } catch (err) {
    if (page === "video") fail(err);
  }
}

function startClip(): void {
  try {
    videoCoach.startRecording();
    render();
  } catch (err) {
    fail(err);
  }
}

async function stopClip(): Promise<void> {
  try {
    app!.querySelector<HTMLButtonElement>("#stop-clip")!.disabled = true;
    await videoCoach.stopRecording();
  } catch (err) {
    error = visibleError(err);
  } finally {
    videoCoach.close();
    render();
  }
}

function applyOuraExport(text: string, filename: string): void {
  if (!currentInput) {
    throw new Error("Replay or import a ski session before adding Oura context");
  }
  const date = new Date(currentInput.geo[0].t);
  const day = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const imported = parseOuraExport(text, filename, day);
  show(withContext(currentInput, imported), true);
}

async function loadSampleOura(path: string): Promise<void> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Sample Oura fixture is missing: ${path}`);
  applyOuraExport(await response.text(), path);
}

async function applyAppleHealth(bytes: Uint8Array | Blob, filename: string): Promise<void> {
  if (!currentInput) {
    throw new Error("Replay or import a ski session before adding Watch, Apple Health, or Oura context");
  }
  const target = currentInput;
  const imported = await parseAppleHealthExport(bytes, filename, {
    start: target.geo[0].t,
    end: target.geo.at(-1)!.t,
  });
  if (currentInput !== target)
    throw new Error("The ski session changed. Please load that export again.");
  const merged = withContext(target, imported);
  const missing = imported.unread.length > 0 ? ` ${imported.unread.join(" ")}` : "";
  appleHealthNote = `Loaded ${filename}. XML files: ${imported.xmlFiles.join(", ") || "none"}. Heart-rate samples: ${imported.heart.length}. GPX route points: ${imported.track.length}.${missing}`;
  show(merged, true);
}

async function loadSampleAppleHealth(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-apple-health.zip"));
  if (!response.ok) throw new Error("Sample Apple Health export fixture is missing");
  await applyAppleHealth(new Uint8Array(await response.arrayBuffer()), "sample-apple-health.zip");
}

function allowReplace() {
  return !dirty || confirm("Leave this day without saving your changes?");
}
let importNotice = "";
async function importRecordings(files: File[]) {
  const errors: string[] = [];
  let added = 0,
    unchanged = 0;
  const progress = document.querySelector<HTMLElement>("#file-progress")!;
  for await (const record of slopesFiles(files)) {
    progress.textContent = "Reading recording " + (added + unchanged + errors.length + 1) + "…";
    try {
      const blob = await record.load();
      const session = /\.gpx$/i.test(record.name)
        ? parseGpx(await blob.text(), record.name, true)
        : await readSlopes(blob);
      const entry = entryFor(
        session,
        analyzeSession(session),
        { note: "", effort: null, focus: sessionFocus },
        false,
      );
      if (await logbook.addIfMissing(entry)) added++;
      else unchanged++;
    } catch (err) {
      errors.push(record.name + " · " + visibleError(err));
    }
  }
  rows = await logbook.list();
  importNotice = `<section class="panel import-result" role="status"><strong>${added} added · ${unchanged} already saved · ${errors.length} failed</strong>
 ${errors.length ? `<details><summary>Files to check</summary>${errors.map((e) => `<p>${escapeHtml(e)}</p>`).join("")}</details>` : ""}
 <button class="link" id="dismiss-import">Dismiss</button></section>`;
  page = "logbook";
  clearErrors();
  render();
  window.scrollTo(0, 0);
}

type FileKind = "slopes" | "gpx" | "workouts" | "watch-day" | "session" | "watch" | "oura" | "apple";

function loading(active: boolean) {
  importing = active;
  app!.toggleAttribute("inert", active);
  const status = document.querySelector<HTMLElement>("#file-progress")!;
  status.hidden = !active;
  if (active) status.textContent = "Reading your file on this device…";
}

async function onFile(event: Event, kind: FileKind): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || importing) return;
  const files = Array.from(input.files ?? []);
  if (kind === "gpx" && (/\.zip$/i.test(file.name) || files.length > 1)) kind = "slopes";
  if (["gpx", "session", "watch-day"].includes(kind) && !allowReplace()) {
    input.value = "";
    return;
  }
  try {
    loading(true);
    if (kind === "slopes") {
      await importRecordings(files);
      return;
    }
    if (kind === "gpx" && /\.slopes$/i.test(file.name)) {
      show(await readSlopes(file));
      return;
    }
    if (kind === "workouts") {
      workouts = [];
      workouts = await listAppleWorkouts(file);
      clearErrors();
      render();
      app!.querySelector("#workout-list")?.scrollIntoView({ block: "center" });
      return;
    }
    if (["apple", "watch", "oura"].includes(kind) && !currentInput)
      throw new Error("Open a ski session first, then return to Imports to add your health data.");
    if (kind === "apple") {
      const status = app!.querySelector("#health-status");
      if (status)
        status.textContent = "Reading health data on this device… Large exports may take a minute.";
      await applyAppleHealth(file, file.name);
      return;
    }
    const target = currentInput;
    const text = await file.text();
    if (target !== currentInput) throw new Error("The ski session changed. Choose the file again.");
    if (kind === "gpx") {
      show(
        parseGpx(text, file.name, true),
        false,
        text.slice(0, 500).includes("Varc sample, Slopes-style export"),
      );
      return;
    }
    if (kind === "oura") {
      applyOuraExport(text, file.name);
      return;
    }
    const json = JSON.parse(text) as unknown;
    if (kind === "watch-day") {
      show(parseWatchSession(json, file.name));
      return;
    }
    if (kind === "session") {
      const data = parseSessionInput(json);
      const metadata = readJournal(json);
      show(data, false, metadata.sample, undefined, metadata);
      return;
    }
    if (!currentInput) {
      throw new Error(
        "Replay or import a ski session before adding Watch, Apple Health, or Oura context",
      );
    }
    show(withContext(currentInput, parseWatchImport(json)), true);
  } catch (err) {
    fail(err);
  } finally {
    loading(false);
    if (page === "session" && reviewing)
      app!.querySelector<HTMLElement>("#review")?.focus({ preventScroll: true });
    input.value = "";
  }
}

function fileControl(id: string, label: string, accept: string, multiple = false) {
  return `<label class="button file">${icon("import")}${label}<input type="file" ${multiple ? "multiple" : ""} id="${id}" accept="${accept}" aria-label="${label}"/></label>`;
}
const gpx = fileControl("gpx", "Import Slopes files", "*/*", true);

function homeHtml() {
  if (liveTimer !== null) {
    const { paused } = recorder.liveStats();
    return `<section class="live-panel">
 <div class="spread"><span class="overline">${paused ? "Paused" : "Recording"}</span>${focusControl(sessionFocus)}</div>
 <h1 id="elapsed">00:00</h1>
 <p id="live" role="status"></p><div id="live-stats"></div>
 <div class="row">
 <button id="pause">${icon(paused ? "play" : "pause")}${paused ? "Resume" : "Pause"}</button>
 <button class="outline" id="stop">Finish session</button></div>
 <div class="lift-audio"><label><input id="voice-on" type="checkbox" ${voiceOn ? "checked" : ""}> Speak drills on lifts</label><small id="audio-status">Turn on while stopped for a preview and one tip per detected lift.</small></div>
 <p id="cue" class="tip" role="status"></p>
 </section>
 <p>Keep the screen awake and Varc visible. Check feedback when stopped.</p>
 <p id="backup" class="muted"></p>
 ${liveCrewAvailable ? '<button class="link" data-page="friends">Friends on the mountain</button>' : ""}`;
  }
  const description = {
    auto: "Let your last run guide the next drill.",
    rhythm: "Count an even beat through eight turns.",
    timing: "Match the time you spend on each side.",
    shape: "Repeat a similar arc through eight turns.",
  };
  const heading = {
    auto: "Ski day",
    rhythm: "Turn rhythm",
    timing: "Left & right",
    shape: "Turn shape",
  };
  return `${
    draft
      ? `<section class="panel"><h2>GPS draft</h2>
 <p>${new Date(draft.startedAt).toLocaleString()} · ${draft.geo.length} fixes. Save or discard before recording again.</p>
 <div class="row"><button id="recover">Review GPS draft</button><button class="link" id="discard">Discard</button></div></section>`
      : ""
  }
 <section class="hero">
 <div class="copy">
 <div class="hero-label">${focusControl(sessionFocus)}</div>
 <h1>${heading[sessionFocus]}</h1>
 <p>${description[sessionFocus]}</p>
 <div class="row">${gpx}<button id="record" ${starting || draft ? "disabled" : ""}>${icon("record")}${starting ? "Starting…" : "Record session"}</button></div>
 </div>
 </section>
 ${
   analysis
     ? `<button id="resume" class="sample panel">
 ${icon("route")}<span><strong>Back to your session</strong><small>${escapeHtml(analysis.inputName)}</small></span>${icon("next")}</button>`
     : ""
 }
 <div class="home-links">
 <button id="demo" class="sample panel">
 <span class="poster">${icon("play")}</span>
 <span><strong>Replay sample day</strong><small>2 runs · 2 lifts · ${measurements(us).distance(3590)}</small></span>${icon("next")}</button>
 <button id="from-watch" data-page="imports" class="sample panel">
 <span class="poster watch">${icon("watch")}</span>
 <span><strong>Apple Watch workout</strong><small>Open a route from Health or JSON</small></span>${icon("next")}</button></div>
 <details class="about"><summary>${icon("info")}Recording and setup</summary>
 <p>For all-day tracking use Slopes on your Watch or iPhone. Export each day as a Slopes File to keep the run list. Pick one file to review it or select several to save them to your logbook. You can also open a raw GPX track.</p>
 <p>In Safari, tap Share → Add to Home Screen and enable Open as Web App. Launch online once and wait for Offline ready. Use the same icon to see your logbook.</p>
 <p>Varc uses Geolocation and DeviceMotion. Safari may pause recording in the background. Varc keeps a local GPS draft every 15 seconds when possible.</p>
 <p>Check feedback when stopped. GPS estimates turn direction and timing. It cannot measure edge angle, ski-to-ski similarity or Carv Ski:IQ.</p>
 </details>
 ${liveCrewAvailable ? '<button class="link" data-page="friends">Friends on the mountain</button>' : ""}`;
}

function friendsHtml() {
  return `<div class="overline">Crew</div><h1>Friends on the mountain</h1>
    <section class="panel"><h2>Shared locations</h2><p>${escapeHtml(crewNote)}</p>
    ${analysis && liveTimer === null ? trackSvg(analysis.points, friends) : ""}
    ${friends.map((f) => `<div class="metric spread"><b>${escapeHtml(f.name)}</b><span>${f.lat.toFixed(5)}, ${f.lon.toFixed(5)}</span></div>`).join("")}
    <div class="row">${sample ? '<button id="sample-crew">Show sample friends</button>' : ""}${liveCrewAvailable ? '<button class="outline" id="refresh-crew">Refresh live friends</button>' : ""}</div></section>
    ${
      liveCrewAvailable
        ? `<section class="panel"><h2>Share a point</h2><p>Send your latest GPS point from the recording or loaded session once. Anyone on this Varc dev or preview server can see it until replaced or the server restarts. </p>
    <button id="share">${icon("gps")}Share my location</button></section>`
        : "<p>Live sharing needs the Varc dev or preview server. This site shows sample friends only.</p>"
    }`;
}

function videoHtml() {
  const { phase, clipUrl } = videoCoach.snapshot();
  return `<div class="overline">Technique</div><h1>Video coach</h1>
    <section class="panel"><h2>Review a clip</h2>
    <p>${clipUrl ? "Loop two turns and compare how long each takes to finish." : "Choose a side view or have a friend film from a safe spot. Watch three pairs of turns. Does one side take longer to finish?"}</p>
    <div class="row">${
      phase === "preview"
        ? '<button id="start-clip">Start clip</button><button class="outline" id="close-camera">Close camera</button>'
        : phase === "recording"
          ? '<button id="stop-clip">Stop clip</button>'
          : `${fileControl("choose-clip", "Choose video", "video/*")}<button id="open-camera">${icon("video")}Open camera</button>`
    }</div>
    ${
      phase === "preview" || phase === "recording"
        ? '<video id="camera-preview" autoplay muted playsinline></video>'
        : clipUrl
          ? `<video id="clip" src="${escapeHtml(clipUrl)}" controls playsinline muted></video>`
          : ""
    }
    ${
      clipUrl && phase !== "preview" && phase !== "recording"
        ? `<div class="row rates">
    <button data-step="-0.1" class="outline">−0.1 s</button>
    <select id="rate" aria-label="Video speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option></select>
    <button data-step="0.1" class="outline">+0.1 s</button></div>
    <div class="row loop">
    <button class="outline" id="loop-start">Set start</button>
    <button class="outline" id="loop-end" disabled>Set end</button>
    <button class="link" id="loop-clear" disabled>Clear</button>
    </div>
    <p id="loop-text" class="muted" role="status">Set a start and end to loop a pair of turns.</p>
    <a class="link" href="${escapeHtml(clipUrl)}" download="varc-clip.${videoCoach.snapshot().extension}">Save clip</a>
    <p class="muted" id="clip-status" role="status">Save before closing or replacing this clip.</p>`
        : ""
    }
    <p class="muted">Video stays on this device. The camera records without a microphone.</p>
    </section>`;
}

function importsHtml() {
  const showRoutes = workouts.length > 0;
  return `<div class="overline">On this device</div><h1>Imports</h1>
 <div class="columns">
 <div><section class="panel source"><h2>${icon("ski")} Slopes</h2>
 <p>In Slopes, open a day and choose … → Export As → Slopes File. This keeps your recorded runs and lifts.</p>
 ${fileControl("slopes", "Add Slopes days", "*/*", true)}
 <p>Select .slopes files or a ZIP of recordings. New days go into this device’s logbook. Saved days stay unchanged.</p>
 ${fileControl("gpx", "Import Slopes GPX", "*/*")}<p>GPX uses Varc’s estimated splits. Stops and gaps can divide a descent.</p></section>
 <section id="watch-route" class="panel source"><h2>${icon("watch")} Apple Watch</h2>
 <p>Start a day from a workout route in your Apple Health ZIP or a Watch JSON file.</p>
 ${fileControl("workouts", "Choose Health ZIP", ".zip,application/zip")}
 ${fileControl("watch-day", "Open Watch JSON", "application/json,.json")}
 ${
   showRoutes
     ? `<label for="workout-list">Select a workout</label>
 <select id="workout-list">${workouts.map((w, i) => `<option value="${i}">${escapeHtml(w.activity)} · ${w.start !== null ? new Date(w.start).toLocaleString() : escapeHtml(w.name)}</option>`).join("")}</select>
 <div class="row"><button id="workout-open">Open route</button><button class="link" id="workout-cancel">Cancel</button></div>`
     : ""
 }
 </section>
 <section class="panel source"><h2>${icon("book")} Restore a session</h2>
 <p>Open a private backup from Varc.</p>${fileControl("session", "Import session JSON", "application/json,.json")}</section>
 </div>
 <div>
 ${
   currentInput
     ? `<section class="panel source">
 <div class="overline">Add to this day</div>
 <h2>${escapeHtml(currentInput.name)}</h2><p class="muted">Data must overlap this session. Choose a file, then save the updated day.</p>
 ${fileControl("apple", "Add Apple Health export", ".zip,.xml,application/zip,text/xml")}
 ${fileControl("watch", "Add Watch JSON", "application/json,.json")}
 ${fileControl("oura", "Add Oura CSV or JSON", ".csv,text/csv,application/json,.json")}
 <p id="health-status" role="status" class="muted">${escapeHtml(appleHealthNote)}</p>
 <button class="link" data-page="session" id="import-return">Back to session</button></section>`
     : `<section class="panel"><h2>Heart rate and recovery</h2><p>Open a ski day first. Then add Apple Health, Watch or Oura files here.</p></section>`
 }
 <details class="panel explain"><summary>Devices and privacy</summary>
 <p>Files stay in this browser. Varc cannot read the Apple Watch Ultra 2 or the Oura Ring 4 directly and does not stream Watch or Oura data.</p>
 <p>Apple Health export.xml contains heart rate. Its original ZIP may include linked workout routes. Use the Health app’s Export All Health Data option.</p>
 <p>Oura Membership Hub CSV and API v2 JSON can add readiness or pulse. Readiness uses the ski date in this device’s time zone. A new heart rate file replaces earlier pulse readings.</p></details>
 <details class="panel explain" ${sample ? "open" : ""}><summary>Try sample files</summary>
 <button class="link" id="gpx-demo">Replay sample GPX</button>
 ${
   sample
     ? `<button class="link" id="sample-apple-health">Load sample Apple Health export</button>
 <button class="link" id="sample-oura-hr">Load sample Oura heart rate</button>
 <button class="link" id="sample-oura-ready">Load sample Oura readiness</button>`
     : ""
 }
 </details>
 </div></div>`;
}

function render() {
  if (liveTimer === null) stopSpeech();
  const recordingError = recorder.liveStats().error;
  const video = videoCoach.snapshot();
  const labels = { session: "Session", logbook: "Logbook", video: "Video", imports: "Imports" };
  const symbols = { session: "ski", logbook: "book", video: "video", imports: "import" } as const;
  const review = page === "session" && reviewing && analysis;
  const message = error || (liveTimer === null ? recordingError : null);
  app!.innerHTML = `<header><div class="wrap">
    <button class="brand" data-page="session" aria-label="Varc home"><img src="${publicUrl("varc.svg")}" alt=""/>Varc</button>
    <nav aria-label="Main">${pages.map((p) => `<button data-page="${p}" ${p === page ? 'aria-current="page"' : ""}>${icon(symbols[p])}${labels[p]}</button>`).join("")}</nav>
    <div class="device"><span id="offline"></span><button id="units" class="outline" aria-label="${us ? "MI" : "KM"} · Switch to ${us ? "metric" : "US"} units">${us ? "MI" : "KM"}</button></div>
    </div></header>
    <main class="wrap ${review ? "review" : page}">
    ${
      message
        ? `<div class="error" role="alert">${escapeHtml(message)}
      ${
        page === "session" && !reviewing && liveTimer === null && /motion|sensor/i.test(message)
          ? '<button id="gps-only">Record with GPS only</button>'
          : ""
      }</div>`
        : ""
    }
    ${
      review
        ? reviewHtml(review, state, friends, us, journal, saved, sample, currentInput!.heart)
        : page === "session"
          ? homeHtml()
          : page === "logbook"
            ? importNotice + logbookHtml(rows, us)
            : page === "friends"
              ? friendsHtml()
              : page === "video"
                ? videoHtml()
                : importsHtml()
    }
    </main>`;
  refreshStatus();
  updateLive();
  bindTools();
  if (review) bindReplay(app!, review, state, friends, us);
  app!.querySelectorAll<HTMLButtonElement>("[data-page]").forEach((button) => {
    button.onclick = () => {
      if (
        (liveTimer !== null || starting) &&
        button.dataset.page !== "session" &&
        button.dataset.page !== "friends"
      ) {
        fail("Stop recording before leaving the session.");
        return;
      }
      if (video.phase === "recording") {
        app!.querySelector("#stop-clip")?.scrollIntoView({ block: "center" });
        return;
      }
      if (video.phase === "preview") videoCoach.close();
      if (button.classList.contains("brand")) reviewing = false;
      if (button.id === "import-return") reviewing = true;
      if (button.dataset.page !== "imports") workouts = [];
      if (button.dataset.page !== "logbook") importNotice = "";
      const watch = button.id === "from-watch";
      page = button.dataset.page as Page;
      clearErrors();
      render();
      window.scrollTo(0, 0);
      if (watch) app!.querySelector("#watch-route")?.scrollIntoView({ block: "start" });
    };
  });
  app!.querySelector("#new")?.addEventListener("click", () => {
    reviewing = false;
    render();
    window.scrollTo(0, 0);
  });
  app!.querySelector("#resume")?.addEventListener("click", () => {
    reviewing = true;
    render();
    bringReviewIntoView();
  });
  app!.querySelector("#save")?.addEventListener("click", () => {
    const link = document.createElement("a");
    link.download = "varc-session.json";
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify({ ...currentInput, journal: { ...journal, sample } })], {
        type: "application/json",
      }),
    );
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  app!.querySelector("#close-camera")?.addEventListener("click", () => {
    videoCoach.close();
    render();
  });
  app!.querySelector("#run-select")?.addEventListener("change", (event) => {
    state.selected = Number((event.target as HTMLSelectElement).value);
    state.cursor = 0;
    render();
    app!.querySelector<HTMLSelectElement>("#run-select")?.focus({ preventScroll: true });
  });
  app!.querySelectorAll<HTMLButtonElement>("[data-run]").forEach((button) => {
    button.onclick = () => {
      state.selected = Number(button.dataset.run);
      state.cursor = 0;
      render();
      const replay = app!.querySelector("#replay");
      if (replay) replay.scrollIntoView({ block: "start" });
      else {
        app!.querySelector(".run-picker")?.scrollIntoView({ block: "center" });
        app!.querySelector<HTMLSelectElement>("#run-select")?.focus({ preventScroll: true });
      }
    };
  });
  const preview = app!.querySelector<HTMLVideoElement>("#camera-preview");
  if (preview) preview.srcObject = videoCoach.streamHandle();
  app!.querySelector("#demo")?.addEventListener("click", () => {
    if (allowReplace()) void replaySample().catch(fail);
  });
  app!.querySelector("#gpx-demo")?.addEventListener("click", () => {
    if (allowReplace()) void replayGpx().catch(fail);
  });
  app!.querySelector("#gps-only")?.addEventListener("click", () => void startRecord(true));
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
  app!.querySelector("#sample-apple-health")?.addEventListener("click", () => {
    void loadSampleAppleHealth().catch(fail);
  });
  app!.querySelector("#sample-oura-hr")?.addEventListener("click", () => {
    void loadSampleOura(publicUrl("fixtures/sample-oura-heartrate.csv")).catch(fail);
  });
  app!.querySelector("#sample-oura-ready")?.addEventListener("click", () => {
    void loadSampleOura(publicUrl("fixtures/sample-oura-readiness.csv")).catch(fail);
  });
  const dismiss = app!.querySelector<HTMLButtonElement>("#dismiss-import");
  if (dismiss)
    dismiss.onclick = () => {
      importNotice = "";
      render();
    };
  bindFile("#slopes", "slopes");
  bindFile("#gpx", "gpx");
  bindFile("#session", "session");
  bindFile("#workouts", "workouts");
  bindFile("#watch-day", "watch-day");
  bindFile("#watch", "watch");
  bindFile("#apple", "apple");
  bindFile("#oura", "oura");
}

function bindFile(selector: string, kind: FileKind): void {
  const input = app!.querySelector<HTMLInputElement>(selector);
  input?.addEventListener("change", (event) => void onFile(event, kind));
}

function refreshStatus() {
  const status = app!.querySelector("#offline");
  if (!status) return;
  const state = document.documentElement.dataset.offline;
  status.textContent =
    liveTimer !== null
      ? recorder.liveStats().paused
        ? "Paused"
        : "Recording"
      : state === "ready"
        ? "Offline ready"
        : state === "update"
          ? "Update ready"
          : state === "preparing"
            ? "Preparing…"
            : state === "unavailable"
              ? "Online only"
              : "Phone GPS";
}
window.addEventListener("varc-offline", refreshStatus);

async function clearDraft() {
  await logbook.checkpoint(null);
  draft = undefined;
}
async function storeDay() {
  if (!currentInput || !analysis) return;
  const active = currentInput;
  const entry = entryFor(active, analysis, journal, sample);
  const previous = rows.find((s) => s.key === entry.summary.key);
  if (previous && !saved && !confirm("Replace the saved copy of this day, including its notes?")) return;
  const button = app!.querySelector<HTMLButtonElement>("#log")!;
  button.disabled = true;
  try {
    await logbook.save(entry);
    rows = await logbook.list();
    if (draft?.id === active.id) await clearDraft();
    if (currentInput !== active) return;
    saved = true;
    dirty =
      entry.summary.note !== journal.note ||
      entry.summary.effort !== journal.effort ||
      entry.summary.focus !== journal.focus;
    if (page === "logbook") render();
    if (button.isConnected) {
      button.textContent = "Update logbook";
      app!.querySelector("#journal-link")!.innerHTML = icon("book") + " Edit log";
      app!.querySelector("#result")!.textContent = dirty
        ? "New changes still need saving."
        : "Saved on this device.";
    }
  } finally {
    button.disabled = false;
  }
}

async function openDay(summary: Summary) {
  if (!allowReplace()) return;
  const session = await logbook.read(summary.key);
  if (!session) throw new Error("This day is no longer stored in the logbook.");
  if (page === "logbook") show(parseSessionInput(session), false, summary.sample, summary);
}
async function removeDay(summary: Summary) {
  if (!confirm("Remove " + summary.name + " and its notes from this device?")) return;
  await logbook.remove(summary.key);
  rows = await logbook.list();
  if (
    currentInput &&
    analysis &&
    entryFor(currentInput, analysis, journal, sample).summary.key === summary.key
  ) {
    dirty = false;
    currentInput = null;
    analysis = null;
    reviewing = false;
    saved = false;
    sample = false;
    friends = [];
    journal = { effort: null, note: "" };
    appleHealthNote = "No Apple Health export loaded.";
  }
  render();
}

function bindTools() {
  const root = app!;
  root.querySelector("#units")?.addEventListener("click", () => {
    us = !us;
    try {
      localStorage.setItem("varc-units", us ? "mi" : "km");
    } catch {}
    if (page === "video") {
      const units = root.querySelector("#units")!;
      units.textContent = us ? "MI" : "KM";
      units.setAttribute("aria-label", us ? "MI · Switch to metric units" : "KM · Switch to US units");
    } else render();
  });
  root.querySelector("#recover")?.addEventListener("click", () => {
    try {
      if (draft && allowReplace()) show(draft);
    } catch (err) {
      fail(err);
    }
  });
  root.querySelector("#discard")?.addEventListener("click", () => {
    if (confirm("Discard the GPS draft from this device?")) void clearDraft().then(render).catch(fail);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-open]").forEach((b) => {
    const row = rows[Number(b.dataset.open)];
    b.onclick = () => void openDay(row).catch(fail);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach((b) => {
    const row = rows[Number(b.dataset.remove)];
    b.onclick = () => void removeDay(row).catch(fail);
  });
  function switchView(view: ReviewView) {
    state.view = view;
    render();
    const tabs = app!.querySelector(".view-switch");
    if (tabs && tabs.getBoundingClientRect().top < 0) tabs.scrollIntoView();
  }
  if (analysis) bindChart(root, analysis, state, () => switchView("replay"));
  root
    .querySelectorAll<HTMLButtonElement>("[data-view]")
    .forEach((b) => (b.onclick = () => switchView(b.dataset.view as ReviewView)));
  root.querySelector("#journal-link")?.addEventListener("click", () => switchView("day"));
  root.querySelector("#focus")?.addEventListener("change", (event) => {
    sessionFocus = (event.target as HTMLSelectElement).value as Focus;
    try {
      localStorage.setItem("varc-focus", sessionFocus);
    } catch {}
    if (reviewing) {
      state.focus = sessionFocus;
      journal.focus = state.focus;
      if (saved) dirty = true;
    }
    lastCheck = 0;
    lastCue = null;
    render();
    root.querySelector<HTMLSelectElement>("#focus")?.focus({ preventScroll: true });
  });
  root.querySelector("#pause")?.addEventListener("click", () => {
    try {
      lastCheck = 0;
      if (recorder.liveStats().paused) {
        recorder.resume();
      } else {
        recorder.pause();
        void backup();
        stopSpeech();
      }
      render();
    } catch (e) {
      fail(e);
    }
  });
  root.querySelector("#voice-on")?.addEventListener("change", (e) => {
    voiceOn = (e.target as HTMLInputElement).checked;
    if (!voiceOn) stopSpeech();
    else {
      spoken = lastCue?.runEndT ?? 0;
      void speak(lastCue?.audio ?? (sessionFocus === "auto" ? "rhythm" : sessionFocus));
    }
  });
  const listen = root.querySelector<HTMLButtonElement>("[data-listen]");
  if (listen) listen.onclick = () => void speak(listen.dataset.listen!, listen);
  root.querySelector("#workout-cancel")?.addEventListener("click", () => {
    workouts = [];
    render();
  });
  root.querySelector("#workout-open")?.addEventListener("click", async () => {
    if (importing || !allowReplace()) return;
    const workout = workouts[Number(root.querySelector<HTMLSelectElement>("#workout-list")!.value)];
    try {
      loading(true);
      show(await workout.load());
    } catch (err) {
      fail(err);
    } finally {
      loading(false);
    }
  });
  const effort = root.querySelector<HTMLSelectElement>("#effort");
  const note = root.querySelector<HTMLTextAreaElement>("#note");
  if (effort && note) {
    const update = () => {
      dirty = true;
      journal = { ...journal, effort: Number(effort.value) || null, note: note.value };
      root.querySelector("#next")!.textContent = effortTip(journal.effort, "");
      root.querySelector("#result")!.textContent = "Unsaved changes";
    };
    root.querySelector("#next")!.textContent = effortTip(journal.effort, "");
    if (dirty) root.querySelector("#result")!.textContent = "Unsaved changes";
    effort.onchange = update;
    note.oninput = update;
  }

  root.querySelector("#log")?.addEventListener("click", () => void storeDay().catch(fail));
  bindClip(root);
  root.querySelector("#choose-clip")?.addEventListener("change", (event) => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const ext = file.name.toLowerCase().match(/\.(mov|webm|mp4|m4v)$/)?.[1] ?? "mp4";
    videoCoach.loadClip(URL.createObjectURL(file), ext);
    clearErrors();
    render();
  });
}
async function boot() {
  try {
    [rows, draft] = await Promise.all([logbook.list(), logbook.recover()]);
  } catch {
    storageError = true;
    error = "Local storage is unavailable. Keep a session JSON file to back up your day.";
  }
  render();
}
app.insertAdjacentHTML(
  "afterend",
  '<div hidden id="file-progress" role="status">Reading your file on this device…</div>',
);
window.addEventListener("beforeunload", (event) => {
  if (dirty) event.preventDefault();
});
void boot();
