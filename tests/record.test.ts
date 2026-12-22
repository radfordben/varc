import { describe, expect, it } from "vitest";
import { geolocationErrorMessage } from "../src/record.ts";

describe("geolocation recording errors", () => {
  it("keeps a browser message when one is present", () => {
    expect(
      geolocationErrorMessage({ code: 1, message: "User denied Geolocation" }),
    ).toBe("User denied Geolocation");
  });

  it("names a denied permission when the browser message is empty", () => {
    expect(geolocationErrorMessage({ code: 1, message: "" })).toBe(
      "Location permission was denied",
    );
  });

  it("names an unavailable position when the browser message is empty", () => {
    expect(geolocationErrorMessage({ code: 2, message: "   " })).toBe(
      "Location is unavailable",
    );
  });

  it("names a timeout when the browser message is empty", () => {
    expect(geolocationErrorMessage({ code: 3, message: "" })).toBe(
      "Location request timed out",
    );
  });
});
