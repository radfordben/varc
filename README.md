# Varc

[Open Varc](https://www.benradford.xyz/varc/) to review ski runs, compare turn timing, and choose a drill. The web app works on a phone with no account or paid developer membership.

## Start on iPhone

1. Open the site in Safari. Tap **Share → Add to Home Screen**. Turn on **Open as Web App**, then tap **Add**.
2. Launch Varc from its icon while connected and wait for **Offline ready**. Tap **Replay sample day** to try it. The **KM / MI** button changes units.
3. Record your day with Slopes. In the Logbook choose the day, then **… → Export As → GPX File → Raw GPS Data**. Save to Files. Tap **Import Slopes GPX** in Varc.
4. **Coach** opens on your last run. Keep **Auto** or choose **Rhythm**, **Left / right** or **Turn shape**. Tap **Listen** to hear the drill. Drag across the chart and tap **Replay turn** for the corresponding section of track.
5. **Replay** lets you step between turns, scrub the elevation profile or play at 10×. **Follow skier** zooms in. Use **Day log** to save the session, focus, effort and notes. Add Watch or Oura exports in **Imports**, then save the updated day.
6. To start with the Watch alone, tap **Apple Watch workout → Choose Health ZIP** and pick a workout with a route. A Watch JSON file with a track also works. If the workout has no exported route, use Slopes GPX.

The logbook lives in the browser or Home Screen app you used. Site data can be cleared or evicted. **Save session JSON** creates a private backup that includes location, notes, and any imported health data. Choose **Imports → Import session JSON** to restore it. Clips require a separate save.

[Review, screenshots and field checks](docs/iphone-review.md) · [Gear and sensor limits](docs/phone-coaching.md)

## Run the demo

```bash
npm install
npm run generate-sample
npm run demo
npm run dev
```

Open the local URL from `npm run dev`. Click **Replay sample day** to verify without a ski day. That path loads the sample track, sample friends, and the same analysis used for a live recording. Use **Video → Choose video** to inspect a local clip. After the sample day is loaded, open Imports and click **Load sample Apple Health export**, **Load sample Oura heart rate**, or **Load sample Oura readiness**.

`npm run demo` prints the sample-day summary in the terminal.

## GitHub Pages

The project site is [Varc](https://www.benradford.xyz/varc/). The Pages build sets Vite `base` to `/varc/` so sample fixtures load under that path. A push to `main` publishes the built app. When an update is ready, close all Varc windows and reopen the app.

```bash
VARC_PAGES=1 npm run build
```

## Live phone path

On a phone, open the site over HTTPS. Tap **Record session**, grant location and optional motion access, and keep the browser in the foreground with the screen awake. If motion permission is denied, choose **Record with GPS only**. Browser altitude comes from GPS. Keep the screen on. Varc periodically saves a GPS-only draft on the device. After an interruption, review the last draft and save or discard it. Browser background capture is unreliable.

**Pause** stops GPS and motion capture. **Resume** starts a new section so the gap adds no distance. The clock shows elapsed time including pauses. The phone checks the latest 1,800 fixes for a lift roughly every ten seconds. Choose **Speak drills on lifts** while stopped to hear a preview. After an eligible run and a sustained lift, Varc shows a drill and tries to play it once. Keep the app visible. Browser playback permissions, reception and GPS quality can affect this feature.

**Coach** offers one drill at a time. Rhythm is the share of estimated turns within 20% of the run’s median duration. The other two focuses check linked turn times and changes in heading. The 75% target is a practice goal. See [how the measurements work](docs/iphone-review.md#how-to-interpret-the-numbers). A local rhythm trend appears after two saved sessions with enough turns. Sample days stay out of totals.

**Friends** shares a single point per tap on a local dev or preview server. Everyone on that server can read the point until it is overwritten or the server restarts. This relay has no authentication. Use it only with trusted people on a private network. Pages and static builds show sample friends only. Set `VITE_STATIC=1` if serving a static build at the origin root.

**Video** uses the camera without a microphone or opens a local clip. Review at normal, half or quarter speed, and move in 0.1-second steps. Choose **Set start**, move ahead, then **Set end** to repeat a section. Tap **Clear** to release the loop. The bundled test video is a decoder fixture.

**Imports** keeps heart rate and Watch route samples within the ski session. Dated Oura readiness rows are matched to the start date in the browser’s time zone. These inputs provide context only.

See [device capabilities and test notes](docs/phone-coaching.md).

## Checks

```bash
npm run check
VARC_PAGES=1 npm run build
# Optional browser checks require Python Playwright with Chromium installed.
python scripts/check-offline.py
python scripts/check-phone.py
```

The first command regenerates the sample fixtures, runs the tests, and fails if the demo replay cannot split the sample day, show friends, find the sample coach clip, parse the Oura CSV fixtures, parse the Apple Health export fixture, or keep the honesty labels.

## Watch and Oura

This phone browser cannot read the Apple Watch Ultra 2 or the Oura Ring 4. Varc does not stream Watch or Oura data. It cannot read Watch live GPS, Watch altitude, Watch wrist motion, Watch heart rate, Oura live accelerometer, Oura heart rate, or Oura ski-day detection.

Formats that work:

- Slopes GPX, including the documented raw GPS export.
- Oura Membership Hub CSV. Oura documents CSV export and says the data models match Oura API v2. Varc reads heart-rate fields `timestamp` and `bpm`, and readiness fields `day` and `score`. Comma and semicolon separators both work.
- Oura API v2 JSON documents with a `data` list of heart-rate or readiness records.
- The existing Varc Watch JSON and Oura JSON files.
- Apple Health **Export All Health Data**. Apple documents that export as XML. Varc accepts the XML file, or a zip that contains the XML. A published Apple Health export names heart rate as `Record` `type="HKQuantityTypeIdentifierHeartRate"` with `startDate` and `value`, and names a workout route as `WorkoutRoute` with `FileReference` `path`. Varc reads those fields and loads the referenced GPX route. The sample zip is a Varc fixture of that container. It is not a real iPhone export.

Watch JSON still works. A GPX track can still be imported as a ski track.

Imported health context does not change the run score. If Apple supplies a ZIP64 archive, extract export.xml for heart rate.

## Hardware that was not verified

This version was not run on a real iPhone 15 Pro, Apple Watch Ultra 2, or Oura Ring 4. Live Core Motion, the iPhone barometer, Watch sensors, Oura sensors, a live second-phone camera, and live multi-phone location sharing were not measured on those devices.

## Measurement limits

GPS can estimate a ski track, run and lift splits, distance, vertical, speed and changes of direction. Turn timing, pitch, radius, corridor, pocket acceleration, terrain roughness and tips are approximations. Compare like recording sources and similar terrain. Varc’s custom score cannot measure ski edge angle, parallel skis, independent boot movement, airtime or Carv Ski:IQ. See the [review](docs/iphone-review.md) before comparing readings.

## Local Slopes MCP

Use a desktop MCP client and Node 22. Install with `npm ci`. In the Slopes Logbook, open a day and select **… → Export As → GPX File → Raw GPS Data** ([Slopes instructions](https://slopes.helpscoutdocs.com/article/13-can-i-export-my-data)). Save the file to a dedicated folder outside the repository. Use one ski day per file. There is no account login or automatic sync.

For a smoke test, point the client at the sample directory. Replace both absolute paths with your own. For real sessions, change the final argument to the folder containing your exports.

```json
{
  "mcpServers": {
    "varc-slopes": {
      "command": "npm",
      "args": ["--silent", "--prefix", "/absolute/path/to/varc", "run", "mcp:slopes", "--", "/absolute/path/to/varc/public/fixtures"]
    }
  }
}
```

The server uses stdio. Running `npm run --silent mcp:slopes -- public/fixtures` directly waits for an MCP client. Ask the client to list exports, then analyze `sample-day.gpx`. Expect two runs, two lifts and no measured G-force.

- `list_slopes_exports` lists GPX filenames directly in the chosen directory.
- `analyze_slopes_gpx` takes a listed `file` and returns day totals, runs, lifts, score, metrics and a coaching cue. Both tools return up to 50 items per page. Pass the returned `nextOffset` as `offset` to continue.
- Only regular, non-hidden GPX exports up to 16 MiB are supported. Use distinct times, coordinates and elevations for every point. Varc analyzes the time-sorted track as one timeline. Gaps and noisy GPS may distort speed and splits.
- Results go to your MCP client, which may send them to its model provider. Filenames can reveal locations. The server returns no raw route, absolute timestamps or file contents. It has no network listener or write tools.
- The GPS-only score uses turn timing and heading changes. Phone motion can add acceleration terms. Compare scores from like sources only. Neither estimates ski edge angles or reproduces Ski:IQ.
