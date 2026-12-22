import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeSession, formatMetric } from "../src/analyze.ts";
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
