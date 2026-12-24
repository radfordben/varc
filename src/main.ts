import { measurements, effortTip } from "./insights.ts";
import { readJournal, entryFor, logbook, withContext, type Journal, type Summary } from "./logbook.ts";
import { bindReplay, logbookHtml, duration, escapeHtml, reviewHtml, trackSvg } from "./review.ts";
import { liftCue } from "./coach.ts";
import { icon } from "./icons.ts";
import { analyzeSession } from "./analyze.ts";
import { parseCrewSnapshot, type CrewMember } from "./crew.ts";
import type { SessionAnalysis, SessionInput } from "./domain.ts";
import { parseAppleHealthExport } from "./apple-health.ts";
import { parseOuraExport } from "./oura.ts";
import { parseGpx, parseSessionInput, parseWatchImport } from "./parse.ts";
import { SessionRecorder } from "./record.ts";
import { VideoCoach } from "./video.ts";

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
let selected = 0;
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
  if (!updating) saved = !!stored;
  if (!updating) {
    sample = example;
    journal = {
      effort: stored?.effort ?? imported?.effort ?? null,
      note: stored?.note ?? imported?.note ?? "",
    };
    appleHealthNote = "No Apple Health export loaded.";
    friends = [];
    crewNote = "No friends on the map yet.";
    selected = Math.max(0, analysis.day.runCount - 1);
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
  if (page === "session" && reviewing) bringReviewIntoView();
}

async function replayGpx(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-day.gpx"));
  if (!response.ok) throw new Error("Sample GPX fixture is missing");
  show(parseGpx(await response.text(), "Sample Slopes GPX", true), false, true);
  await loadSampleFriends();
  if (page === "session" && reviewing) bringReviewIntoView();
}

async function loadSampleFriends(): Promise<void> {
  const response = await fetch(publicUrl("fixtures/sample-friends.json"));
  if (!response.ok) throw new Error("Sample friends fixture is missing");
  if (!sample) return;
  friends = parseCrewSnapshot(await response.json()).friends;
  crewNote = "Demo friends from the sample crew file. Live sharing uses this Varc server.";
  render();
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

function updateLive(): void {
  if (liveTimer === null) return;
  const { points, startedAt, last, error } = recorder.liveStats();
  const now = Date.now();
  const unit = measurements(us);
  const stale = !last || now - last.t > 15000 || !!error;
  const status = app!.querySelector("#live");
  const time = app!.querySelector("#elapsed");
  const backupStatus = app!.querySelector("#backup");
  if (time) time.textContent = duration((now - startedAt) / 1000);
  if (status)
    status.textContent =
      error ||
      (stale
        ? "Waiting for GPS…"
        : [
            points + " GPS fixes",
            last.altitudeM === null ? "No altitude" : unit.height(last.altitudeM),
            last.speedMps !== null && last.speedMps >= 0 && last.speedMps <= 45
              ? unit.speed(last.speedMps)
              : "",
          ]
            .filter(Boolean)
            .join(" · "));
  if (backupStatus)
    backupStatus.textContent = storageError
      ? "GPS backup unavailable. Keep this page open."
      : "GPS drafts stay on this device until you log or discard them.";
  if (now - lastBackup >= 15000 && points >= 2) void backup();
  if (stale || document.hidden) lastCue = null;
  else if (now - lastCheck >= 10000) {
    lastCheck = now;
    lastCue = liftCue(recorder.recentTrack());
  }
  const cue = app!.querySelector("#cue");
  if (cue) cue.textContent = lastCue ? `On the lift · ${lastCue.percent}% rhythm. ${lastCue.drill}` : "";
}

async function startRecord(gpsOnly = false): Promise<void> {
  if (starting || liveTimer !== null) return;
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
    await videoCoach.openCamera();
    if (page !== "video") videoCoach.close();
    render();
  } catch (err) {
    fail(err);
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

async function onFile(
  event: Event,
  kind: "gpx" | "session" | "watch" | "oura" | "apple",
): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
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
    input.value = "";
  }
}

function fileControl(id: string, label: string, accept: string) {
  return `<label class="button file">${icon("import")}${label}<input type="file" id="${id}" accept="${accept}" aria-label="${label}"/></label>`;
}
const gpx = fileControl("gpx", "Import Slopes GPX", "*/*");

function homeHtml() {
  const recording = liveTimer !== null;
  return `
    ${
      !recording && draft
        ? `<section class="panel"><h2>GPS draft</h2>
    <p>${new Date(draft.startedAt).toLocaleString()} · ${draft.geo.length} fixes. Save this route to the logbook or discard it before recording again.</p>
    <div class="row"><button id="recover">Review GPS draft</button><button class="link" id="discard">Discard</button></div></section>`
        : ""
    }
    <section class="hero">
      <div class="copy">
        <div class="overline">${recording ? "Recording" : "Ski coach"}</div>
        <h1>${recording ? '<span id="elapsed">00:00</span>' : "Find your rhythm"}</h1>
        <p>${
          recording
            ? "Keep Varc visible and your screen awake. Check feedback only when stopped."
            : "Replay a ski day, compare your turns and pick a drill for your next run."
        }</p>
        ${
          recording
            ? '<p id="live"></p><button id="stop">Stop recording</button>'
            : `<div class="row">${gpx}<button id="record" ${starting ? "disabled" : ""}>${icon("record")}${starting ? "Starting…" : "Record session"}</button></div>`
        }
      </div>
    </section>
    ${
      recording
        ? '<p class="tip" id="cue" role="status"></p><p id="backup" class="muted"></p>'
        : `
      ${analysis ? `<button class="link" id="resume">Back to ${escapeHtml(analysis.inputName)}</button>` : ""}
      <section class="sample panel">
        <div class="sample-art" aria-hidden="true">
          <svg viewBox="0 0 104 70" fill="none" stroke-linecap="round" stroke-linejoin="round">
            <path fill="#cceae6" d="M0 60 25 22 36 37 55 6 70 32 80 20 104 60Z"/>
            <path stroke="#047e7a" stroke-width="3" d="M6 58 25 27 33 40M24 58 55 9 86 58M75 39 81 29 99 58M44 27l8 4 6-6 9 4"/>
            <path stroke="#073947" stroke-width="3" d="M5 59h94M63 59l-7-7 11-6-13-6 4-6"/>
            <circle cx="22" cy="13" r="8" fill="#ffbf14"/>
          </svg>
        </div>
        <div><h2>Sample ski day</h2><p class="muted">2 runs · 2 lifts · ${measurements(us).distance(3590)}</p></div>
        <div class="row"><button id="demo">${icon("play")}Replay sample day</button>
        </div>
      </section>`
    }
    <details class="about"><summary>${icon("info")}How Varc works</summary>
      <p>In Safari, tap Share → Add to Home Screen and turn on Open as Web App. Launch it online once and wait for Offline ready. Use the same app each time to see your logbook.</p>
      <p>For all-day recording, use Slopes on your Watch or iPhone. In Slopes, choose Logbook → a day → … → Export As → GPX File → Raw GPS Data. Save to Files, then import it here.</p>
      <p>Varc uses Geolocation and DeviceMotion in your phone browser. Allow access and keep the page visible and the screen awake. Safari may pause recording in the background. Varc backs up your GPS track locally every 15 seconds while recording. Recording does not share your location automatically.</p>
      <p>Check your coach when stopped. GPS turns are estimates. Varc cannot measure edge angle, ski-to-ski similarity or Carv Ski:IQ. Custom approximation, not Ski:IQ.</p>
      <p>This build has not been field-tested on iPhone 15 Pro, Apple Watch Ultra 2 or Oura Ring 4. Save a session before closing this page.</p>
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
    <p>Choose a side view or have a friend film from a safe spot. Watch three left and right turns. Does one side take longer to finish?</p>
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
    <a class="link" href="${escapeHtml(clipUrl)}" download="varc-clip.${videoCoach.snapshot().extension}">Save clip</a>
    <p class="muted" id="clip-status" role="status">Save before closing or replacing this clip.</p>`
        : ""
    }
    <p class="muted">Video stays on this device. The camera records without a microphone.</p>
    </section>`;
}

function importsHtml() {
  if (liveTimer !== null || starting)
    return "<h1>Imports</h1><p>Stop recording before opening another session.</p>";
  return `<div class="overline">Files on this device</div><h1>Imports</h1>
    <section class="panel"><h2>Ski session</h2>
      <p>In your Slopes Logbook, choose a day, then … → Export As → GPX File → Raw GPS Data.</p>
      <div class="row">${gpx}${fileControl("session", "Import session JSON", "application/json,.json")}</div>
    </section>
    <button class="link" id="gpx-demo">Replay sample GPX</button>
    <p class="overline">${currentInput ? "Adding to " + escapeHtml(currentInput.name) : "Choose a session first"}</p>
    <div class="columns"><section class="panel"><h2>Apple Health</h2>
      <p>Use Export All Health Data to add heart rate and workout routes. Choose ZIP for the linked GPX files or XML for heart rate alone.</p>
      <div class="row">${fileControl("apple", "Add Apple Health export", ".zip,.xml,application/zip,text/xml")}${fileControl("watch", "Add Watch JSON", "application/json,.json")}</div>
      <p class="muted" id="health-status" role="status">${escapeHtml(appleHealthNote)}</p>
      ${sample ? '<button class="link" id="sample-apple-health">Load sample Apple Health export</button>' : ""}
      <details><summary>Supported fields</summary><p>Varc reads HKQuantityTypeIdentifierHeartRate records with startDate and value, plus a WorkoutRoute with a FileReference path.</p></details>
    </section>
    <section class="panel"><h2>Oura</h2><p>Add heart rate or readiness from a Membership Hub CSV or Oura API v2 JSON file. Readiness matches the ski date in this device’s time zone.</p>
      ${fileControl("oura", "Add Oura CSV or JSON", ".csv,text/csv,application/json,.json")}
      ${
        sample
          ? `<button class="link" id="sample-oura-hr">Load sample Oura heart-rate CSV</button>
      <button class="link" id="sample-oura-ready">Load sample Oura readiness CSV</button>`
          : ""
      }
    </section></div>
    <p class="muted">Load a ski session first. Health files stay in the browser and do not affect your score. Varc cannot read the Apple Watch Ultra 2 or the Oura Ring 4 directly and does not stream Watch or Oura data.</p>`;
}

function render() {
  const recordingError = recorder.liveStats().error;
  const video = videoCoach.snapshot();
  const labels = { session: "Session", logbook: "Logbook", video: "Video", imports: "Imports" };
  const symbols = { session: "ski", logbook: "book", video: "video", imports: "import" } as const;
  const review = page === "session" && reviewing && analysis;
  const message = error || (liveTimer === null ? recordingError : null);
  app!.innerHTML = `<header><div class="wrap">
    <button class="brand" data-page="session" aria-label="Varc home"><img src="${publicUrl("varc.svg")}" alt=""/>Varc</button>
    <nav aria-label="Main">${pages.map((p) => `<button data-page="${p}" ${p === page ? 'aria-current="page"' : ""}>${icon(symbols[p])}${labels[p]}</button>`).join("")}</nav>
    <div class="device"><span id="offline"></span><button id="units" class="outline" aria-label="Switch to ${us ? "metric" : "US"} units">${us ? "MI" : "KM"}</button></div>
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
        ? reviewHtml(review, selected, friends, us, journal, saved, sample)
        : page === "session"
          ? homeHtml()
          : page === "logbook"
            ? logbookHtml(rows, us)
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
  if (review) bindReplay(app!, review, selected, friends, us);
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
        fail("Stop the clip before leaving Video coach.");
        return;
      }
      if (video.phase === "preview") videoCoach.close();
      if (button.classList.contains("brand")) reviewing = false;
      page = button.dataset.page as Page;
      clearErrors();
      render();
      window.scrollTo(0, 0);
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
    selected = Number((event.target as HTMLSelectElement).value);
    render();
    app!.querySelector<HTMLSelectElement>("#run-select")?.focus({ preventScroll: true });
  });
  app!.querySelectorAll<HTMLButtonElement>("[data-run]").forEach((button) => {
    button.onclick = () => {
      selected = Number(button.dataset.run);
      render();
      app!.querySelector(".coach")?.scrollIntoView({ block: "nearest" });
    };
  });
  const preview = app!.querySelector<HTMLVideoElement>("#camera-preview");
  if (preview) preview.srcObject = videoCoach.streamHandle();
  app!.querySelector("#demo")?.addEventListener("click", () => {
    void replaySample().catch(fail);
  });
  app!.querySelector("#gpx-demo")?.addEventListener("click", () => {
    void replayGpx().catch(fail);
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
  bindFile("#gpx", "gpx");
  bindFile("#session", "session");
  bindFile("#watch", "watch");
  bindFile("#apple", "apple");
  bindFile("#oura", "oura");
}

function bindFile(selector: string, kind: "gpx" | "session" | "watch" | "oura" | "apple"): void {
  const input = app!.querySelector<HTMLInputElement>(selector);
  input?.addEventListener("change", (event) => void onFile(event, kind));
}

function refreshStatus() {
  const status = app!.querySelector("#offline");
  if (!status) return;
  const state = document.documentElement.dataset.offline;
  status.textContent =
    liveTimer !== null
      ? "Recording"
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
    if (page === "logbook") render();
    if (button.isConnected) {
      button.textContent = "Update logbook";
      app!.querySelector("#journal-link")!.innerHTML = icon("book") + " Edit log";
      app!.querySelector("#result")!.textContent = "Saved on this device.";
    }
  } finally {
    button.disabled = false;
  }
}

async function openDay(summary: Summary) {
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
      units.setAttribute("aria-label", us ? "Switch to metric units" : "Switch to US units");
    } else render();
  });
  root.querySelector("#recover")?.addEventListener("click", () => {
    try {
      if (draft) show(draft);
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
  root
    .querySelector("#journal-link")
    ?.addEventListener("click", () => root.querySelector("#journal")?.scrollIntoView());
  root
    .querySelector("#replay-link")
    ?.addEventListener("click", () => root.querySelector("#replay")?.scrollIntoView());
  const effort = root.querySelector<HTMLSelectElement>("#effort");
  const note = root.querySelector<HTMLTextAreaElement>("#note");
  if (effort && note) {
    const update = () => {
      journal = { effort: Number(effort.value) || null, note: note.value };
      const tip = root.querySelector<HTMLElement>("[data-drill]");
      const next = effortTip(journal.effort, tip?.dataset.drill ?? "");
      if (tip) tip.textContent = next;
      const lift = root.querySelector<HTMLElement>("#lift-tip");
      if (lift) lift.hidden = (journal.effort ?? 0) >= 8;
      root.querySelector("#next")!.textContent = journal.effort ? next : "";
      root.querySelector("#result")!.textContent = "";
    };
    effort.onchange = update;
    note.oninput = update;
    update();
  }
  root.querySelector("#log")?.addEventListener("click", () => void storeDay().catch(fail));
  const clip = root.querySelector<HTMLVideoElement>("#clip");
  if (clip) {
    clip.onerror = () => {
      root.querySelector("#clip-status")!.textContent =
        "This format cannot play here. Try another clip.";
    };
    root.querySelector("#rate")?.addEventListener("change", (event) => {
      clip.playbackRate = Number((event.target as HTMLSelectElement).value);
    });
    root.querySelectorAll<HTMLButtonElement>("[data-step]").forEach(
      (b) =>
        (b.onclick = () => {
          clip.pause();
          clip.currentTime = Math.max(0, clip.currentTime + Number(b.dataset.step));
        }),
    );
  }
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
void boot();
