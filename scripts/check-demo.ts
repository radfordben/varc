import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeSession } from "../src/analyze.ts";
import { parseAppleHealthExport } from "../src/apple-health.ts";
import { parseCrewSnapshot } from "../src/crew.ts";
import { OUT_OF_SCOPE } from "../src/domain.ts";
import { parseOuraExport } from "../src/oura.ts";
import { parseGpx, parseSessionInput } from "../src/parse.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message: string): never {
  console.error(`Demo check failed: ${message}`);
  process.exit(1);
  throw new Error(message);
}

const sample = parseSessionInput(
  JSON.parse(readFileSync(join(root, "public", "fixtures", "sample-day.json"), "utf8")),
);
const analysis = analyzeSession(sample);
if (!analysis.skiingDetected) fail("sample day did not detect skiing");
if (analysis.day.runCount !== 2) fail(`expected 2 runs, got ${analysis.day.runCount}`);
if (analysis.day.liftCount !== 2) fail(`expected 2 lifts, got ${analysis.day.liftCount}`);
if (analysis.day.distanceM <= 0) fail("distance was not positive");
if (analysis.day.verticalM <= 0) fail("vertical was not positive");
if (analysis.day.topSpeedMps <= 0) fail("top speed was not positive");
if (analysis.points.length < 2) fail("track was empty");
if (analysis.turns.length < 8) fail("turn approximation produced fewer than 8 turns");
if (!analysis.score.ready || analysis.score.value === null) fail("run score was not ready");
if (analysis.score.disclaimer !== "Custom approximation, not Ski:IQ") {
  fail("run score was not labeled as a custom approximation");
}
if (!analysis.chairliftTip) fail("chairlift tip was missing");
if (analysis.metrics.some((metric) => /edge angle|similarity|ski:iq/i.test(metric.label))) {
  fail("analysis emitted an out-of-scope Carv metric");
}

const gpx = analyzeSession(
  parseGpx(readFileSync(join(root, "public", "fixtures", "sample-day.gpx"), "utf8")),
);
if (gpx.day.runCount !== 2 || gpx.day.liftCount !== 2) {
  fail("GPX replay did not split the sample day into 2 runs and 2 lifts");
}

const ui = readFileSync(join(root, "index.html"), "utf8") + readFileSync(join(root, "src", "main.ts"), "utf8");
if (!ui.includes("Replay sample day")) fail("demo replay control is missing from the UI");
if (!ui.includes("Record session")) fail("phone recording control is missing from the UI");
if (!ui.includes("Geolocation and DeviceMotion")) {
  fail("UI does not name the phone browser live path");
}
if (!ui.includes("Friends on the mountain")) fail("friends on the mountain is missing from the UI");
if (!ui.includes("Video coach")) fail("video coach is missing from the UI");
if (!ui.includes("cannot read the Apple Watch Ultra 2 or the Oura Ring 4")) {
  fail("UI does not say what Watch and Oura cannot be read");
}
if (!ui.includes("Import Slopes GPX")) fail("Slopes GPX import is missing from the UI");
if (!ui.includes("Add Oura CSV or JSON")) fail("Oura CSV import is missing from the UI");
if (!ui.includes("Add Apple Health export")) fail("Apple Health export import is missing from the UI");
if (!ui.includes("Load sample Apple Health export")) {
  fail("sample Apple Health export control is missing from the UI");
}
if (!ui.includes("HKQuantityTypeIdentifierHeartRate")) {
  fail("UI does not name the confirmed Apple Health heart-rate field");
}
if (!ui.includes("FileReference")) {
  fail("UI does not name the confirmed Apple Health route field");
}
if (!ui.includes("does not stream Watch or Oura")) {
  fail("UI claims or omits the live Watch and Oura limit");
}

const ouraHeart = parseOuraExport(
  readFileSync(join(root, "public", "fixtures", "sample-oura-heartrate.csv"), "utf8"),
  "sample-oura-heartrate.csv",
);
const ouraReady = parseOuraExport(
  readFileSync(join(root, "public", "fixtures", "sample-oura-readiness.csv"), "utf8"),
  "sample-oura-readiness.csv",
);
if (ouraHeart.heart.length < 5) fail("Oura heart-rate CSV fixture did not parse");
if (ouraReady.recovery?.readiness !== 78) fail("Oura readiness CSV fixture did not parse");
const appleHealth = await parseAppleHealthExport(
  new Uint8Array(readFileSync(join(root, "public", "fixtures", "sample-apple-health.zip"))),
  "sample-apple-health.zip",
);
if (!appleHealth.xmlFiles.some((name) => name.endsWith("export.xml"))) {
  fail("Apple Health zip fixture did not contain export.xml");
}
if (!appleHealth.routeFiles.some((name) => name.endsWith("route_sample.gpx"))) {
  fail("Apple Health zip fixture did not follow the workout route FileReference");
}
if (appleHealth.track.length < 10) fail("Apple Health zip fixture did not yield a GPX route");
if (appleHealth.heart.length < 5) fail("Apple Health zip fixture did not yield heart-rate samples");
if (!ui.includes("Custom approximation, not Ski:IQ")) {
  fail("UI does not label the phone score as a custom approximation");
}
if (ui.includes('"/fixtures/') || ui.includes("'/fixtures/") || ui.includes("`/fixtures/")) {
  fail("fixture URLs must use the Vite base path so GitHub Pages can load them under /varc/");
}
if (!ui.includes("import.meta.env.BASE_URL")) {
  fail("UI does not prefix public files with the Vite base path");
}

const friends = parseCrewSnapshot(
  JSON.parse(readFileSync(join(root, "public", "fixtures", "sample-friends.json"), "utf8")),
);
if (friends.friends.length < 2) fail("sample crew needs at least two friends");

const clip = statSync(join(root, "public", "fixtures", "sample-coach.webm"));
if (clip.size < 1000) fail("sample coach clip is missing or empty");
for (const claim of OUT_OF_SCOPE) {
  if (!ui.toLowerCase().includes(claim.toLowerCase()) && claim !== "boot-sensor Ski:IQ") {
    fail(`UI does not say that ${claim} is out of scope`);
  }
}

console.log("Demo path ok");
console.log(analysis.story);
