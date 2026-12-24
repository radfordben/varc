import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const publicFiles = [
  "manifest.webmanifest",
  "varc.svg",
  "varc-180.png",
  "varc-192.png",
  "varc-512.png",
  "alpine.webp",
  ...["rhythm", "shape", "timing"].flatMap((name) => [`coach/${name}.mp3`, `coach/${name}-repeat.mp3`]),
  "fonts/barlow-condensed.woff2",
  "fonts/dm-sans.woff2",
  "fixtures/sample-day.json",
  "fixtures/sample-day.gpx",
  "fixtures/sample-friends.json",
  "fixtures/sample-apple-health.zip",
  "fixtures/sample-oura-heartrate.csv",
  "fixtures/sample-oura-readiness.csv",
  "fixtures/sample-coach.webm",
];

export function offlineBuild(): Plugin {
  return {
    name: "varc-offline",
    apply: "build",
    writeBundle({ dir }, bundle) {
      if (!dir) throw new Error("Missing build output directory");
      const generated = Object.keys(bundle).filter(
        (path) => path === "index.html" || path.startsWith("assets/"),
      );
      const files = [...publicFiles, ...generated].sort();
      const worker = readFileSync(new URL("./offline-worker.js", import.meta.url), "utf8");
      const hash = createHash("sha256").update(worker);
      for (const file of files) hash.update(file).update(readFileSync(join(dir, file)));
      const version = hash.digest("hex").slice(0, 20);
      writeFileSync(
        join(dir, "sw.js"),
        `const version = "${version}", files = ${JSON.stringify(files)};\n${worker}`,
      );
    },
  };
}
