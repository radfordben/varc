# Varc

Varc is a phone-first ski day log and coaching approximation. It records or replays a ski session, splits runs and lifts, and shows speed, vertical, distance, a track, and the coaching metrics that an iPhone can match or approximate.

Varc is not Carv. A phone score is a custom approximation, not Ski:IQ. This build does not claim edge angle, ski-to-ski similarity, or Carv Ski:IQ.

## Run the demo

```bash
npm install
npm run generate-sample
npm run demo
npm run dev
```

Open the local URL from `npm run dev`. Click **Replay sample day**. That path replays `public/fixtures/sample-day.json` through the same analysis used for a live recording.

`npm run demo` prints the sample-day summary in the terminal.

## Checks

```bash
npm run check
```

This regenerates the sample fixtures, runs the tests, and fails if the demo replay cannot split the sample day, show day stats, draw a track, or label the phone score as a custom approximation.

## What you can do

- Replay the sample day, including phone-like GPS, barometer, and motion.
- Replay or import a Slopes-style GPX file.
- Record a session from the browser GPS and motion sensors.
- Add optional Watch and Oura JSON files as context. Those files do not change the run score.

## Hardware that was not verified

This version was not run on a real iPhone 15 Pro, Apple Watch Ultra 2, or Oura Ring 4. Live Core Motion, the iPhone barometer, Watch GPS, Watch heart rate, and Oura recovery were not measured on those devices. Browser recording uses Geolocation and DeviceMotion. Browser altitude is GPS altitude.

Cheap boot sensors are out of scope.

## Match, approximate, and out of scope

Match: record a day, split runs and lifts, speed, vertical, distance, top speed, track, coarse ski detection, chairlift tip shell, end-of-day story.

Approximate: turn count, custom run score, left versus right body turns, G-force, turn radius and corridor, slope pitch, terrain roughness, air events.

Out of scope: edge angle, edging similarity, parallel skis, Carv Ski:IQ, boot-sensor metric graphs, Turn Monitor, Skills Training, Active Coach, friends on the mountain, video coach.
