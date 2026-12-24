import { copyFile, mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseGpx } from "../src/parse.ts";

const root = await mkdtemp(join(tmpdir(), "varc-"));
const folder = join(root, "exports");
const client = new Client({ name: "varc-test", version: "1.0.0" });
const analyze = (file: string) =>
  client.callTool({ name: "analyze_slopes_gpx", arguments: { file } });

describe("Slopes stdio MCP", () => {
  beforeAll(async () => {
    await mkdir(folder);
    const fixture = resolve("public/fixtures/sample-day.gpx");
    await copyFile(fixture, join(folder, "Ski day.GPX"));
    await copyFile(fixture, join(root, "outside.gpx"));
    await symlink(join(root, "outside.gpx"), join(folder, "link.gpx"));
    await writeFile(join(folder, "notes.txt"), "private");
    await writeFile(join(folder, "bad.gpx"), "<gpx>private");
    await writeFile(join(folder, "large.gpx"), "");
    await truncate(join(folder, "large.gpx"), 16 * 1024 * 1024 + 1);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--import", "tsx", "scripts/slopes-mcp.ts", folder],
      }),
    );
  }, 15000);

  afterAll(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });

  it("discovers read-only tools and lists only GPX files", async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(2);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    const list = await client.callTool({ name: "list_slopes_exports", arguments: {} });
    expect(list.structuredContent).toEqual({
      items: ["Ski day.GPX", "bad.gpx", "large.gpx"],
      nextOffset: null,
    });
  });

  it("returns the GPS analysis without coordinates, times, or invented sensor data", async () => {
    const response = await analyze("Ski day.GPX");
    expect(response.structuredContent).toMatchObject({
      day: { runCount: 2, liftCount: 2 },
      motionUsed: false,
      score: { disclaimer: "Custom approximation, not Ski:IQ" },
      metrics: expect.arrayContaining([expect.objectContaining({ id: "gForce", value: null })]),
      segments: { items: expect.any(Array), nextOffset: null },
    });
    expect(JSON.stringify(response)).not.toMatch(/40\.651|111\.508|1768492800000/);
  });

  it.each([
    "../outside.gpx",
    "..\\outside.gpx",
    join(root, "outside.gpx"),
    "link.gpx",
    "notes.txt",
    "bad.gpx",
    "large.gpx",
    "missing.gpx",
  ])("refuses %s", async (file) => {
    const response = await analyze(file);
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain(root);
    expect(JSON.stringify(response)).not.toContain("private");
  });
});

it("reads prefixed XML with extensions and preserves browser fallback for untimed tracks", () => {
  const point =
    "<g:trkpt lat='1' lon='2'><g:ele>7</g:ele><g:extensions><time>bad</time></g:extensions></g:trkpt>";
  const xml = `<g:gpx xmlns:g="urn:gpx"><g:trk><g:trkseg>${point.repeat(2)}</g:trkseg></g:trk></g:gpx>`;
  expect(parseGpx(xml).geo[1]).toMatchObject({ t: 1000, altitudeM: 7 });
  expect(() => parseGpx(xml, "missing", true)).toThrow(/time and elevation/);
  expect(() => parseGpx(xml.replace("lat='1'", "lat='95'"))).toThrow(/coordinates/);
  expect(() => parseGpx("<!DOCTYPE gpx>" + xml)).toThrow(/well-formed/);
});
