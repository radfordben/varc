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

const HEART_UNREAD =
  "Heart rate XML fields were not confirmed on an Apple page, so this import does not read heart rate from the Health export.";
const ROUTE_XML_UNREAD =
  "Workout route XML fields were not confirmed on an Apple page. A route is read only when the export includes a GPX file.";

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

export async function parseAppleHealthExport(
  bytes: Uint8Array,
  filename: string,
): Promise<AppleHealthImport> {
  const xmlFiles: string[] = [];
  const routeFiles: string[] = [];
  const track: GeoSample[] = [];
  const unread = [HEART_UNREAD, ROUTE_XML_UNREAD];

  const files = isZip(bytes)
    ? await readZip(bytes)
    : [{ name: filename, data: bytes }];

  for (const file of files) {
    const text = decodeText(file.data);
    const name = baseName(file.name);
    if (looksLikeGpx(name, text)) {
      const parsed = parseGpx(text, name);
      track.push(...parsed.geo);
      routeFiles.push(file.name);
      continue;
    }
    if (name.toLowerCase().endsWith(".xml") || looksLikeXml(text)) {
      if (!looksLikeXml(text)) {
        throw new Error(`${file.name} is not XML`);
      }
      xmlFiles.push(file.name);
    }
  }

  if (xmlFiles.length === 0) {
    throw new Error("Apple Health export needs an XML file");
  }

  track.sort((a, b) => a.t - b.t);
  return {
    heart: [],
    track,
    xmlFiles,
    routeFiles,
    unread,
  };
}
