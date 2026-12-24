import { it, expect, vi, afterEach } from "vitest";
import { SessionRecorder } from "../src/record.ts";

afterEach(() => vi.unstubAllGlobals());

function fakeGps() {
  const fixes: ((p: unknown) => void)[] = [];
  const geo = { clearWatch: vi.fn(), watchPosition: (cb: (p: unknown) => void) => fixes.push(cb) };
  vi.stubGlobal("navigator", { geolocation: geo });
  vi.stubGlobal("window", new EventTarget());
  const point = (timestamp: number, index = fixes.length - 1) =>
    fixes[index]({
      timestamp,
      coords: {
        latitude: 40,
        longitude: -105,
        altitude: 3500 - timestamp / 1000,
        speed: 4,
        accuracy: 6,
      },
    });
  return { point, geo };
}

it("keeps both parts of a recording and marks a break even on a short pause", async () => {
  const { point, geo } = fakeGps();
  const recorder = new SessionRecorder();
  await recorder.start();
  point(1);
  point(1001);
  recorder.pause();
  point(1500);
  expect(geo.clearWatch).toHaveBeenCalledOnce();
  expect(recorder.liveStats().paused).toBe(true);
  expect(recorder.draft().geo).toHaveLength(2);
  recorder.resume();
  point(2001, 0);
  point(3001);
  point(4001);
  const result = recorder.stop();
  point(5001);
  expect(result.geo.map((p) => p.t)).toEqual([1, 1001, 3001, 4001]);
  expect(result.geo[2]).toMatchObject({ breakBefore: true });
  expect(result.geo[3]).not.toHaveProperty("breakBefore");
  expect(recorder.liveStats().points).toBe(4);
});

it("keeps GPS-only data when gravity-free motion is unavailable", async () => {
  const { point } = fakeGps();
  vi.stubGlobal("DeviceMotionEvent", class {});
  const recorder = new SessionRecorder();
  await recorder.start();
  point(1);
  point(1001);
  window.dispatchEvent(
    Object.assign(new Event("devicemotion"), {
      acceleration: null,
      accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
    }),
  );
  expect(recorder.stop().motion).toEqual([]);
});

it("can stop while paused and begin another day", async () => {
  const { point } = fakeGps();
  const recorder = new SessionRecorder();
  await recorder.start();
  point(1);
  point(1001);
  recorder.pause();
  expect(recorder.stop().geo).toHaveLength(2);
  await recorder.start();
  point(1);
  point(1001);
  expect(recorder.stop().geo[0]).not.toHaveProperty("breakBefore");
});
