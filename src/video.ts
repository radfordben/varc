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

  async openCamera(): Promise<void> {
    this.error = null;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser cannot open a camera");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    });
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
      recorder.onstop = () =>
        resolve(new Blob(this.chunks, { type: recorder.mimeType || "video/webm" }));
      recorder.onerror = () => reject(new Error("Video recording failed"));
      recorder.stop();
    });
    this.recorder = null;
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
    this.recorder?.stop();
    this.recorder = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.phase !== "ready") this.phase = "idle";
  }
}
