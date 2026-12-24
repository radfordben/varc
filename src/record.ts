import type { GeoSample, MotionSample, RecorderPhase, SessionInput } from "./domain.ts";

export interface RecorderSnapshot {
  phase: RecorderPhase;
  geo: GeoSample[];
  motion: MotionSample[];
  error: string | null;
}

export class SessionRecorder {
  private phase: RecorderPhase = "idle";
  private geo: GeoSample[] = [];
  private motion: MotionSample[] = [];
  private error: string | null = null;
  private watchId: number | null = null;
  private generation = 0;
  private paused = false;
  private motionEnabled = false;
  private pendingBreak = false;
  private startedAt = 0;
  private onChange: (() => void) | null = null;

  liveStats() {
    return {
      error: this.error,
      phase: this.phase,
      paused: this.paused,
      points: this.geo.length,
      samples: this.motion.length,
      last: this.geo.at(-1),
      startedAt: this.startedAt,
    };
  }

  recentTrack(): GeoSample[] {
    return this.geo.slice(-1800);
  }

  snapshot(): RecorderSnapshot {
    return {
      phase: this.phase,
      geo: [...this.geo],
      motion: [...this.motion],
      error: this.error,
    };
  }

  clearError(): void {
    this.error = null;
  }

  async start(onChange?: () => void, gpsOnly = false): Promise<void> {
    if (this.phase === "recording") return;
    this.geo = [];
    this.motion = [];
    this.error = null;
    this.startedAt = Date.now();
    this.onChange = onChange ?? null;
    if (!navigator.geolocation) throw new Error("Recording needs GPS access in a secure browser.");
    const motion = !gpsOnly && typeof DeviceMotionEvent !== "undefined";
    if (motion) await requestMotionPermission();
    this.motionEnabled = motion;
    this.pendingBreak = false;
    this.phase = "recording";
    this.listen();
  }

  pause() {
    if (this.phase !== "recording" || this.paused) return;
    this.detach();
    this.paused = true;
    this.error = null;
  }

  resume() {
    if (this.phase !== "recording" || !this.paused) return;
    this.pendingBreak = this.geo.length > 0;
    this.listen();
    this.paused = false;
  }

  private listen() {
    if (this.motionEnabled) window.addEventListener("devicemotion", this.onMotion);
    const generation = ++this.generation;
    this.watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (this.phase !== "recording" || generation !== this.generation) return;
        if (position.timestamp <= (this.geo.at(-1)?.t ?? 0)) return;
        if (position.coords.accuracy > 50) {
          this.error = "Weak GPS signal. Waiting for a better fix.";
          return;
        }
        this.error = null;
        const altitude = position.coords.altitude;
        this.geo.push({
          ...(this.pendingBreak ? { breakBefore: true } : {}),
          t: position.timestamp,
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          altitudeM: altitude,
          altitudeSource: altitude === null ? "none" : "gps",
          speedMps: position.coords.speed,
        });
        this.pendingBreak = false;
      },
      (err) => {
        if (this.phase !== "recording" || generation !== this.generation) return;
        this.error = geolocationErrorMessage(err);
        if (err.code === 2 || err.code === 3) {
          this.error += ". Retrying GPS…";
          return;
        }
        this.abort();
        this.onChange?.();
      },
      { enableHighAccuracy: true, maximumAge: 500, timeout: 10000 },
    );
  }

  private detach() {
    this.generation++;
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    window.removeEventListener("devicemotion", this.onMotion);
  }

  abort() {
    this.detach();
    this.paused = false;
    this.phase = "idle";
  }

  stop(): SessionInput {
    this.abort();
    this.phase = "review";
    this.error = null;
    if (this.geo.length < 2) {
      throw new Error("Recording needs at least two GPS points");
    }
    return { ...this.draft(), motion: [...this.motion] };
  }

  draft(): SessionInput {
    return {
      id: `live-${this.startedAt}`,
      name: "Live ski session",
      startedAt: this.startedAt,
      geo: [...this.geo],
      motion: [],
      heart: [],
      recovery: null,
      watchTrack: [],
    };
  }

  private onMotion = (event: DeviceMotionEvent): void => {
    if (this.phase !== "recording" || this.paused) return;
    const acc = event.acceleration;
    const rot = event.rotationRate;
    if (!acc || acc.x === null || acc.y === null || acc.z === null) return;
    // Bound memory over a long day. The demo uses the same 10 Hz cadence.
    const t = Date.now();
    if (t - (this.motion.at(-1)?.t ?? 0) < 100) return;
    this.motion.push({
      t,
      ax: acc.x,
      ay: acc.y,
      az: acc.z,
      gx: degToRad(rot?.beta ?? 0),
      gy: degToRad(rot?.gamma ?? 0),
      gz: degToRad(rot?.alpha ?? 0),
    });
  };
}

export function geolocationErrorMessage(
  err: Pick<GeolocationPositionError, "code" | "message">,
): string {
  const message = err.message.trim();
  if (message) return message;
  if (err.code === 1) return "Location permission was denied";
  if (err.code === 2) return "Location is unavailable";
  if (err.code === 3) return "Location request timed out";
  return "Location failed";
}

async function requestMotionPermission(): Promise<void> {
  const motion = DeviceMotionEvent as typeof DeviceMotionEvent & {
    requestPermission?: () => Promise<string>;
  };
  if (typeof motion.requestPermission === "function") {
    const result = await motion.requestPermission();
    if (result !== "granted") {
      throw new Error("Motion permission was not granted");
    }
  }
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}
