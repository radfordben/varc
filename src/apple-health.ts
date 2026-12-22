import type { GeoSample, HeartSample } from "./domain.ts";
import { parseGpx } from "./parse.ts";
import { isZip, readZip } from "./zip.ts";

export interface AppleHealthImport {
  heart: HeartSample[];
  track: GeoSample[];
  xmlFiles: string[];
  routeFiles: string[];
  unread: string[];
}

const HEART_TYPE = "HKQuantityTypeIdentifierHeartRate";

function decodeText(data: Uint8Array): string {
  return new TextDecoder().decode(data);
}

function looksLikeXml(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith("<?xml") || trimmed.startsWith("<");
}

function looksLikeGpx(name: string, text: string): boolean {
  return name.toLowerCase().endsWith(".gpx") || /<gpx[\s>]/.test(text);
}

function baseName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

function bodyAfterDtd(xml: string): string {
  const end = xml.indexOf("]>");
  return end >= 0 ? xml.slice(end + 2) : xml;
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function readAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? decodeXml(match[1]) : null;
}

function parseHealthDate(value: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(value.trim());
  const iso = match ? `${match[1]}T${match[2]}${match[3]}:${match[4]}` : value;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function readHeart(xml: string): HeartSample[] {
  const heart: HeartSample[] = [];
  const records = bodyAfterDtd(xml).match(/<Record\b[^>]*\/?>/g) ?? [];
  for (const tag of records) {
    if (readAttr(tag, "type") !== HEART_TYPE) continue;
    const start = readAttr(tag, "startDate");
    const value = readAttr(tag, "value");
    if (!start || value === null) continue;
    const t = parseHealthDate(start);
    const bpm = Number(value);
    if (t === null || !Number.isFinite(bpm)) continue;
    heart.push({ t, bpm });
  }
  heart.sort((a, b) => a.t - b.t);
  return heart;
}

function routePaths(xml: string): string[] {
  const paths: string[] = [];
  const refs = bodyAfterDtd(xml).match(/<FileReference\b[^>]*\/?>/g) ?? [];
  for (const tag of refs) {
    const path = readAttr(tag, "path");
    if (path) paths.push(path.replace(/^\/+/, ""));
  }
  return paths;
}

function findRouteFile(
  files: { name: string; data: Uint8Array }[],
  path: string,
): { name: string; data: Uint8Array } | undefined {
  const wanted = path.replace(/^\/+/, "");
  return files.find((file) => {
    const name = file.name.replace(/^\/+/, "");
    return name === wanted || name.endsWith(`/${wanted}`);
  });
}

export async function parseAppleHealthExport(
  bytes: Uint8Array,
  filename: string,
): Promise<AppleHealthImport> {
  const xmlFiles: string[] = [];
  const routeFiles: string[] = [];
  const track: GeoSample[] = [];
  const heart: HeartSample[] = [];
  const unread: string[] = [];
  const loadedRoutes = new Set<string>();

  const files = isZip(bytes)
    ? await readZip(bytes)
    : [{ name: filename, data: bytes }];

  const xmlTexts: string[] = [];
  for (const file of files) {
    const text = decodeText(file.data);
    const name = baseName(file.name);
    if (name.toLowerCase().endsWith(".xml") || looksLikeXml(text)) {
      if (!looksLikeXml(text)) {
        throw new Error(`${file.name} is not XML`);
      }
      if (looksLikeGpx(name, text)) continue;
      xmlFiles.push(file.name);
      xmlTexts.push(text);
      heart.push(...readHeart(text));
    }
  }

  if (xmlFiles.length === 0) {
    throw new Error("Apple Health export needs an XML file");
  }

  const referenced = xmlTexts.flatMap(routePaths);
  for (const path of referenced) {
    const file = findRouteFile(files, path);
    if (!file) {
      unread.push(`Workout route file ${path} was named in the export and was not in the archive.`);
      continue;
    }
    if (loadedRoutes.has(file.name)) continue;
    const parsed = parseGpx(decodeText(file.data), baseName(file.name));
    track.push(...parsed.geo);
    routeFiles.push(file.name);
    loadedRoutes.add(file.name);
  }

  heart.sort((a, b) => a.t - b.t);
  track.sort((a, b) => a.t - b.t);
  return {
    heart,
    track,
    xmlFiles,
    routeFiles,
    unread,
  };
}
