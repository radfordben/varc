# Varc on iPhone • product and engineering review

[Open the app](https://radfordben.github.io/varc/) · [Setup and data formats](../README.md) · [Equipment notes](phone-coaching.md)

**Use Slopes on the Watch or iPhone to capture a full day.** Export raw GPX to Files, open it in Varc, and inspect one descent. The most useful question for the first day is whether the timing of a group of turns looks the same on a track and in a video. There is no reason to buy boot hardware for this test.

| Session | Run coach | Turn playback |
| --- | --- | --- |
| ![Slopes import and sample replay](screenshots/varc-session.png) | ![Timing chart with a suggested drill](screenshots/varc-coach.png) | ![Selected turn and speed on a route trace](screenshots/varc-replay.png) |

These are screenshots of the production build at 393 × 852 in Chromium. The ski day is synthetic. [See the full review screen](screenshots/varc-review.png).

## What changed and why

| Priority | Problem found | Change and check |
| --- | --- | --- |
| High | Missing altitude could create a fictitious descent. A synthetic track with just 158 m of drop reported over 2,500 m. Long gaps could add distance while the phone was asleep. | Interpolate brief altitude gaps, split bad jumps, and require timestamps and elevation on imported GPX. Regression cases include a ten-minute gap and a device speed of 9,999 m/s. |
| High | Closing the page lost the day. A GPS timeout could end a recording. | Save a GPS-only draft every 15 seconds when possible, on page hide and on stop. Retry temporary errors and ignore late or coarse fixes. The browser check simulates a timeout, reloads, recovers, saves and discards. The last few seconds can still be lost. |
| High | Scoring could include vibration from a lift or infer force with missing data. Feedback could describe a previous run. | Use motion on descents only. Force contributes to the score only with coverage on every detected turn and both directions. Suppress lift feedback after interruptions or too few turns. Leave airtime unavailable. |
| High | A full health archive was expensive to open and an unrelated import could overwrite useful context. | Read export XML incrementally, open relevant routes and limit samples to the session. Validate dates and preserve a matching route when adding pulse. Tests include 130,000 synthetic records. ZIP64 requires extracting the XML. Large files can still take time. |
| Medium | Sample friends occupied a primary tab on a public site with no live location service. | Give that tab to the logbook. Keep demo friends with the sample route. Prioritize Slopes import, move the unit switch into the header, and make replay and logging available without hunting through metrics. |
| Medium | A chart and a score were hard to connect to a specific turn. | Choose a run, play the track at 10×, scrub or step between estimated turns. Read elapsed time, speed, elevation, direction and turn duration. A north-up route trace works offline. It has no trail names or navigation. |
| Medium | Video required a camera or a solid-color demo. | Choose a clip from the phone, play it at ¼ or ½ speed and move 0.1 s at a time. Camera capture uses no microphone. Save before closing or replacing a clip. Analysis is manual. |
| Medium | A single pace suggestion ignored how the day felt. | Record perceived effort and notes, then compare similar runs. High effort changes the drill. Samples are excluded from totals. Save a private JSON backup, including the journal. |

## Lessons from other apps

This comparison uses public feature descriptions and help pages. It does not include hands-on tests of competing paid products.

| Reference | Useful design principle | Varc decision |
| --- | --- | --- |
| [Carv coaching](https://getcarv.com/coaching) · [boot sensors](https://getcarv.com/sensors) | Connect a measured turn to one thing to practise. Paired boot sensors capture movement on each side. | Compare time spent turning left and right. Offer a single next-run drill. GPS cannot establish edging, parallel skis, pressure distribution or Carv Ski:IQ. |
| [Slopes](https://getslopes.com/) · [Watch recording](https://slopes.helpscoutdocs.com/article/132-is-there-an-apple-watch-only-app) · [data export](https://slopes.helpscoutdocs.com/article/13-can-i-export-my-data) | Keep the focus on skiing during the day. Let the skier examine the route later. | Use the recording workflow already available on the Ultra 2. Recompute splits from raw track points. Results may differ from Slopes. |
| [Ski Tracks](https://apps.apple.com/us/app/ski-tracks/id365724094) | A day in the mountains should remain useful without reception. | Cache the app, local fonts and examples. Use local storage for the logbook. Check that the GPX in Files is downloaded before going offline. |
| [Runna Pace Insights](https://support.runna.com/en/articles/14656203-what-are-pace-insights-and-how-do-they-work) | Turn observed variation into a specific adjustment. | Compare consecutive runs with enough turns and show how the drill was chosen. No automatic long-term training plan. |
| [TrainingPeaks](https://www.trainingpeaks.com/learn/articles/what-are-rpe-and-subjective-feedback/) · [Strava](https://support.strava.com/en-us/articles/15401794-what-is-relative-effort-on-strava) | An athlete’s own effort rating adds context to sensor data. | Keep a 1–10 effort rating and a free-text note. At 8 or above, suggest rest before trying another drill. Health context stays separate from the ski score. |

## How to interpret the numbers

- Rhythm is the share of turns within 20% of the median duration for the selected run. At least eight are required. Compare runs on similar terrain with the same recording source. A deliberate change of tempo can lower rhythm.
- Left and right medians require four turns in each direction. A difference greater than 20% of the run median prompts another comparison on even terrain. These are GPS direction changes. One long traverse or a slow sampling rate can change the result.
- The custom 0–200 score covers the session. It combines timing variation and heading changes with optional pocket-motion terms. It has no calibrated conversion to ski proficiency. The rhythm percentage is easier to check against a clip.
- Splits use heuristics. A gap over 15 s, an apparent ground speed above 45 m/s, or vertical change above 30 m/s starts a new section. The phone recorder skips fixes with accuracy worse than 50 m. Dense trees, lift lines and switchbacks remain challenging.
- Apple Health and Watch exports add time-matched data. Oura readiness uses the local date of the first ski fix. The latest matching heart-rate import replaces previous heart-rate samples. A readiness-only import leaves pulse and route intact.

## Verification and remaining field work

Run the [repository checks](../README.md#checks). The synthetic day has two runs, two lifts, 60 estimated turns, 3.59 km of descent travel and 682 m of vertical. The browser checks cover offline reload, GPX, Apple Health, Oura, units, replay, logbook edits and removal, JSON restore, local video, GPS-only fallback and recovery. They run at 320, 393 and 1,280 CSS pixels. Updates wait for old app windows to close.

For a first on-snow check, keep the Slopes original. Count turns in a short clip filmed from a safe stationary position, then compare them one by one with Varc. Record discrepancies in the logbook. Compare lifts, vertical and distance separately. Test a locked screen only when there is another recording to fall back on. Check the phone while stopped.

Safari can suspend location and motion in the background. Wake lock is best effort. A Home Screen installation can have its own browser storage, and clearing site data can remove the logbook. Use the same icon each time and keep a backup. [Apple installation guide](https://support.apple.com/guide/iphone/iphea86e5236/ios).

There is no live HealthKit or Oura stream, live friend relay on GitHub Pages, turn-by-turn audio, automatic video assessment or paired boot telemetry. A physical iPhone 15 Pro, Watch Ultra 2, Ring 4 and real ski-day files remain unverified. If independent ski motion becomes essential, first validate synchronized left and right boot inertial readings against video. Snow-relative edge angle would still need a reference for the local surface.
