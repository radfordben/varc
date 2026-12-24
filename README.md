# Varc

Varc is a phone-first ski day log and coaching approximation. The live path is a phone browser using Geolocation and DeviceMotion. Varc records or replays a ski session, splits runs and lifts, and shows speed, vertical, distance, a track, friends on the mountain, video coach clips, and the coaching metrics that a phone can match or approximate.

Varc is not Carv. A phone score is a custom approximation, not Ski:IQ. This build does not claim edge angle, ski-to-ski similarity, or Carv Ski:IQ.

## Run the demo

```bash
npm install
npm run generate-sample
npm run demo
npm run dev
```

Open the local URL from `npm run dev`. Click **Replay sample day** to verify without a ski day. That path loads the sample track, sample friends, and the same analysis used for a live recording. Click **Play sample clip** to check video coach without a second phone. After the sample day is loaded, open Imports and click **Load sample Apple Health export**, **Load sample Oura heart-rate CSV**, or **Load sample Oura readiness CSV**.

`npm run demo` prints the sample-day summary in the terminal.

## GitHub Pages

The project site is `https://radfordben.github.io/varc/`. The Pages build sets Vite `base` to `/varc/` so sample fixtures load under that path. After GitHub Pages is enabled for this repository, a push to `main` publishes the built app.

```bash
VARC_PAGES=1 npm run build
```

## Live phone path

On a phone, open the site over HTTPS. Tap **Record session**, grant location and optional motion access, and keep the browser in the foreground with the screen awake. If motion permission is denied, choose **Record with GPS only**. Browser altitude comes from GPS. Session data stays in memory until you save the session JSON. The saved file includes any linked health data and GPS coordinates.

**Run coach** estimates turn timing from GPS. With eight or more turns in a run it reports the percentage within 20% of that run’s median duration. Select another run to compare timing. Live recording checks the latest 1,800 fixes every ten seconds. A sustained lift segment after a complete run can show a text drill. Check it only when stopped. GPS quality, terrain and switchbacks can affect these estimates.

**Friends** shares a single point per tap on a local dev or preview server. Everyone on that server can read the point until it is overwritten or the server restarts. This relay has no authentication. Use it only with trusted people on a private network. Pages and static builds show sample friends only. Set `VITE_STATIC=1` if serving a static build at the origin root.

**Video** opens the camera on the filming phone. Record and review on that device. The sample is a playback test, not a technique demonstration.

**Imports** keeps heart rate and Watch route samples within the ski session. Dated Oura readiness rows are matched to the start date in the browser’s time zone. These inputs provide context only.

See [device capabilities and test notes](docs/phone-coaching.md).

## Checks

```bash
npm run check
```

This regenerates the sample fixtures, runs the tests, and fails if the demo replay cannot split the sample day, show friends, find the sample coach clip, parse the Oura CSV fixtures, parse the Apple Health export fixture, or keep the honesty labels.

## Watch and Oura

This phone browser cannot read the Apple Watch Ultra 2 or the Oura Ring 4. Varc does not stream Watch or Oura data. It cannot read Watch live GPS, Watch altitude, Watch wrist motion, Watch heart rate, Oura live accelerometer, Oura heart rate, or Oura ski-day detection.

Formats that work:

- Slopes GPX, including the documented raw GPS export.
- Oura Membership Hub CSV. Oura documents CSV export and says the data models match Oura API v2. Varc reads heart-rate fields `timestamp` and `bpm`, and readiness fields `day` and `score`. Comma and semicolon separators both work.
- Oura API v2 JSON documents with a `data` list of heart-rate or readiness records.
- The existing Varc Watch JSON and Oura JSON files.
- Apple Health **Export All Health Data**. Apple documents that export as XML. Varc accepts the XML file, or a zip that contains the XML. A published Apple Health export names heart rate as `Record` `type="HKQuantityTypeIdentifierHeartRate"` with `startDate` and `value`, and names a workout route as `WorkoutRoute` with `FileReference` `path`. Varc reads those fields and loads the referenced GPX route. The sample zip is a Varc fixture of that container. It is not a real iPhone export.

Watch JSON still works. A GPX track can still be imported as a ski track.

Imported files do not change the run score.

## Hardware that was not verified

This version was not run on a real iPhone 15 Pro, Apple Watch Ultra 2, or Oura Ring 4. Live Core Motion, the iPhone barometer, Watch sensors, Oura sensors, a live second-phone camera, and live multi-phone location sharing were not measured on those devices.

Cheap boot sensors are out of scope.

## Match, approximate, and out of scope

Match: record a day, split runs and lifts, speed, vertical, distance, top speed, track, friends on the mountain, video coach from a second phone camera, coarse ski detection, end-of-day story.

Approximate: turn count, custom run score, left versus right body turns, G-force, turn radius and corridor, slope pitch, terrain roughness, air events, chairlift tips.

Out of scope: edge angle, edging similarity, parallel skis, Carv Ski:IQ, boot-sensor metric graphs, Turn Monitor, Skills Training, Active Coach.
