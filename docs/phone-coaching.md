# Varc on your existing gear

Use Slopes as the recorder for a full day. In the [Slopes Logbook](https://slopes.helpscoutdocs.com/article/13-can-i-export-my-data), open the day and choose **… → Export As → GPX File → Raw GPS Data**. In Varc, tap **Import Slopes GPX**. For live feedback on the lift, try one short foreground phone recording before relying on it. A locked screen or suspended tab can interrupt browser sampling.

| Input | What Varc uses | Limit |
| --- | --- | --- |
| iPhone 15 Pro | GPS track, altitude, optional pocket motion sampled at up to 10 Hz | No independent measurement of each ski. Browser background recording is unreliable. |
| Apple Watch Ultra 2 | Start from a linked route in a Health ZIP or Watch JSON. Add pulse from a Health ZIP, XML or Watch JSON. | Live workout access would require a native [HealthKit workout session](https://developer.apple.com/documentation/HealthKit/HKWorkoutSession). Large exports may exceed a phone browser’s memory. |
| Oura Ring 4 | [Membership Hub](https://support.ouraring.com/hc/en-us/articles/4415266939155-The-Oura-API) heart rate and readiness exports, or API v2 JSON | No live ring connection or effect on the run score. |
| Slopes | Exported GPS points for distance, descent, speed, run splits and approximate rhythm | No account connection. The app recomputes the splits and may disagree with Slopes. |

## How this compares with Carv

[Carv’s coaching](https://getcarv.com/coaching) adapts feedback to runs, lifts and turns. Varc compares runs of similar length and pitch, then offers a drill for rhythm, left/right timing or consistency of direction changes. During a foreground recording, enable **Speak drills on lifts** while stopped. The app plays a preview and can play one cue on a sustained lift after a qualifying run. For recordings imported later, use **Listen** in Coach. The six clips work offline. Varc cannot identify ski technique or deliver turn-by-turn feedback.

[Carv’s sensors](https://getcarv.com/sensors) measure acceleration and rotation on each boot. A phone, watch and ring travel with the body. None measures independent left and right boot movement. Skip extra hardware for now. If the goal becomes ski-specific timing or relative roll, the next experiment would be synchronized, calibrated inertial sensors on both boots, validated against video. Even that would not directly measure edge angle relative to the local snow surface or reproduce a proprietary score.

## Field check

1. Compare a familiar Slopes recording with Varc’s runs, lifts, distance and descent. Check for missing altitude or long GPS gaps before interpreting the score.
2. Slide across the turn chart and tap **Replay turn**. In **Video**, mark the start and end of the same section in a separate clip. Count visible turns and compare the timing, especially in traverses and stops. The chart measures tempo, not whether technique is correct.
3. Try another similar run. Compare rhythm only on comparable terrain and with the same recording source. Varying tempo can be intentional.
4. Save a session privately and reload it in Imports. Check the heart rate time window and the date used for readiness.

The screenshots use a generated fixture and a mobile browser viewport. Physical devices and field accuracy remain unverified.
