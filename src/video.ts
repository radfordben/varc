export type VideoCoachPhase = "idle" | "preview" | "recording" | "ready";

export interface VideoCoachSnapshot {
  phase: VideoCoachPhase;
  error: string | null;
  clipUrl: string | null;
  extension: string;
}

export class VideoCoach {
  private phase: VideoCoachPhase = "idle";
  private error: string | null = null;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private extension = "webm";
  private clipUrl: string | null = null;

  snapshot(): VideoCoachSnapshot {
    return { extension: this.extension, phase: this.phase, error: this.error, clipUrl: this.clipUrl };
  }

  streamHandle(): MediaStream | null {
    return this.stream;
  }

  async openCamera(active: () => boolean = () => true): Promise<void> {
    this.error = null;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser cannot open a camera");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    });
    if (!active()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    this.phase = "preview";
  }

  startRecording(): void {
    if (!this.stream) throw new Error("Open the camera before recording");
    if (!window.MediaRecorder) throw new Error("Record in Camera and choose the clip here.");
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    this.recorder.start();
    this.phase = "recording";
  }

  async stopRecording(): Promise<string> {
    const recorder = this.recorder;
    if (!recorder) throw new Error("No video recording is active");
    const blob = await new Promise<Blob>((resolve, reject) => {
      if (recorder.state === "inactive") {
        resolve(new Blob(this.chunks, { type: recorder.mimeType || "video/webm" }));
        return;
      }
      recorder.onstop = () =>
        resolve(new Blob(this.chunks, { type: recorder.mimeType || "video/webm" }));
      recorder.onerror = () => reject(new Error("Video recording failed"));
      recorder.stop();
    });
    this.recorder = null;
    if (!blob.size) throw new Error("The camera stopped before a clip was captured.");
    if (this.clipUrl) URL.revokeObjectURL(this.clipUrl);
    this.extension = blob.type.includes("mp4") ? "mp4" : "webm";
    this.clipUrl = URL.createObjectURL(blob);
    this.chunks = [];
    this.phase = "ready";
    return this.clipUrl;
  }

  loadClip(url: string, extension: string): void {
    this.extension = extension;
    if (this.clipUrl && this.clipUrl.startsWith("blob:")) URL.revokeObjectURL(this.clipUrl);
    this.clipUrl = url;
    this.phase = "ready";
    this.error = null;
  }

  close(): void {
    if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
    this.chunks = [];
    this.recorder = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.phase = this.clipUrl ? "ready" : "idle";
  }
}

export function bindClip(root: HTMLElement) {
  const clip = root.querySelector<HTMLVideoElement>("#clip");
  if (!clip) return;
  const markStart = root.querySelector<HTMLButtonElement>("#loop-start")!;
  const markEnd = root.querySelector<HTMLButtonElement>("#loop-end")!;
  const clear = root.querySelector<HTMLButtonElement>("#loop-clear")!;
  const status = root.querySelector("#loop-text")!;
  const rate = root.querySelector<HTMLSelectElement>("#rate")!;
  let start = 0,
    end = 0;
  const withinLoop = () => clip.currentTime >= start && clip.currentTime < end;
  const reset = () => {
    start = end = 0;
    markEnd.disabled = clear.disabled = true;
    status.textContent = "Set a start and end to loop a pair of turns.";
  };
  markStart.onclick = () => {
    clip.pause();
    start = clip.currentTime;
    end = 0;
    status.textContent = `From ${start.toFixed(1)} s. Move forward and set the end.`;
    markEnd.disabled = clear.disabled = false;
  };
  markEnd.onclick = () => {
    if (clip.currentTime - start < 0.18) {
      status.textContent = `Choose an end at least 0.2 s after ${start.toFixed(1)} s.`;
      return;
    }
    end = clip.currentTime;
    status.textContent = `Looping ${start.toFixed(1)} to ${end.toFixed(1)} s`;
    clip.currentTime = start;
    void clip.play().catch(() => {
      status.textContent = "Press play to loop the clip.";
    });
  };
  clear.onclick = reset;
  clip.onplay = () => {
    if (end && !withinLoop()) clip.currentTime = start;
  };
  clip.ontimeupdate = () => {
    if (end && !clip.paused && !clip.seeking && !withinLoop()) clip.currentTime = start;
  };
  clip.onended = () => {
    if (end && clip.isConnected) {
      clip.currentTime = start;
      void clip.play().catch(reset);
    }
  };
  clip.onerror = () => {
    root.querySelector("#clip-status")!.textContent = "This format cannot play here. Try another clip.";
  };
  rate.onchange = () => {
    clip.playbackRate = Number(rate.value);
  };
  root.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((b) => {
    b.onclick = () => {
      clip.pause();
      clip.currentTime = Math.max(0, clip.currentTime + Number(b.dataset.step));
    };
  });
}
