import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeSession, formatMetric } from "../src/analyze.ts";
import { parseCrewSnapshot } from "../src/crew.ts";
import { parseOuraExport } from "../src/oura.ts";
import { parseGpx, parseSessionInput } from "../src/parse.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const session = parseSessionInput(
  JSON.parse(readFileSync(join(root, "public", "fixtures", "sample-day.json"), "utf8")),
);
const analysis = analyzeSession(session);
const gpx = analyzeSession(
  parseGpx(readFileSync(join(root, "public", "fixtures", "sample-day.gpx"), "utf8")),
);

console.log(analysis.story);
console.log(
  `Runs ${analysis.day.runCount}, lifts ${analysis.day.liftCount}, turns ${analysis.turns.length}`,
);
for (const metric of analysis.metrics) {
  console.log(`${metric.label}: ${formatMetric(metric)} [${metric.fidelity}]`);
}
console.log(`Chairlift tip: ${analysis.chairliftTip}`);
console.log(
  `GPX replay: ${gpx.day.runCount} runs, ${gpx.day.liftCount} lifts, motion ${gpx.motionUsed}`,
);
const crew = parseCrewSnapshot(
  JSON.parse(readFileSync(join(root, "public", "fixtures", "sample-friends.json"), "utf8")),
);
console.log(`Sample friends: ${crew.friends.map((friend) => friend.name).join(", ")}`);
console.log("Sample coach clip: public/fixtures/sample-coach.webm");
const ouraHeart = parseOuraExport(
  readFileSync(join(root, "public", "fixtures", "sample-oura-heartrate.csv"), "utf8"),
  "sample-oura-heartrate.csv",
);
const ouraReady = parseOuraExport(
  readFileSync(join(root, "public", "fixtures", "sample-oura-readiness.csv"), "utf8"),
  "sample-oura-readiness.csv",
);
console.log(
  `Oura CSV: ${ouraHeart.heart.length} heart-rate rows, readiness ${ouraReady.recovery?.readiness}`,
);
