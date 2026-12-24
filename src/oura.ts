import type { HeartSample, RecoveryContext } from "./domain.ts";

export interface OuraImport {
  heart: HeartSample[];
  recovery: RecoveryContext | null;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === delimiter && !quoted) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(header: string): string {
  const commas = (header.match(/,/g) ?? []).length;
  const semis = (header.match(/;/g) ?? []).length;
  return semis > commas ? ";" : ",";
}

function headerIndex(headers: string[], names: string[]): number {
  return headers.findIndex((header) => names.includes(header.toLowerCase()));
}

function parseTime(value: string, label: string): number {
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && value.trim() !== "") {
    return asNumber > 1e12 ? asNumber : asNumber * 1000;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Oura ${label} has an invalid time`);
  }
  return parsed;
}

function parseCsv(text: string, day?: string): OuraImport {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) {
    throw new Error("Oura CSV needs a header and at least one row");
  }
  const delimiter = detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delimiter).map((header) => header.toLowerCase());
  const bpmIndex = headerIndex(headers, ["bpm"]);
  const timeIndex = headerIndex(headers, ["timestamp", "timestamp_unix"]);
  const scoreIndex = headerIndex(headers, ["score"]);
  const dayIndex = headers.includes("day") ? headers.indexOf("day") : headers.indexOf("timestamp");

  if (bpmIndex >= 0 && timeIndex >= 0) {
    const heart = lines.slice(1).map((line, index) => {
      const cells = splitCsvLine(line, delimiter);
      const bpm = Number(cells[bpmIndex]);
      if (!Number.isFinite(bpm)) {
        throw new Error(`Oura heart-rate row ${index + 1} has an invalid bpm`);
      }
      return { t: parseTime(cells[timeIndex] ?? "", `heart-rate row ${index + 1}`), bpm };
    });
    return { heart, recovery: null };
  }

  if (scoreIndex >= 0 && dayIndex >= 0) {
    const cells = lines
      .slice(1)
      .map((line) => splitCsvLine(line, delimiter))
      .find((row) => !day || row[dayIndex]?.slice(0, 10) === day);
    if (!cells) throw new Error(`No Oura readiness found for ${day}`);
    const score = Number(cells[scoreIndex]);
    if (!Number.isFinite(score)) {
      throw new Error("Oura readiness CSV has an invalid score");
    }
    return {
      heart: [],
      recovery: {
        source: "oura",
        readiness: score,
        sleepScore: null,
        hrvMs: null,
      },
    };
  }

  throw new Error(
    "Oura CSV needs API v2 heart-rate fields bpm and timestamp, or readiness fields score and day",
  );
}

function parseApiJson(value: unknown, day?: string): OuraImport | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.data) || row.data.length === 0) return null;
  const first = row.data[0];
  if (!first || typeof first !== "object") return null;
  const sample = first as Record<string, unknown>;

  if (
    typeof sample.bpm === "number" &&
    (typeof sample.timestamp === "string" || typeof sample.timestamp_unix === "number")
  ) {
    const heart = row.data.map((item, index) => {
      if (!item || typeof item !== "object") {
        throw new Error(`Oura API heart-rate item ${index} is not an object`);
      }
      const entry = item as Record<string, unknown>;
      if (typeof entry.bpm !== "number") {
        throw new Error(`Oura API heart-rate item ${index} is missing bpm`);
      }
      const timeValue =
        typeof entry.timestamp === "string"
          ? entry.timestamp
          : typeof entry.timestamp_unix === "number"
            ? String(entry.timestamp_unix)
            : "";
      return { t: parseTime(timeValue, `API heart-rate item ${index}`), bpm: entry.bpm };
    });
    return { heart, recovery: null };
  }

  if (
    typeof sample.score === "number" &&
    (typeof sample.day === "string" || typeof sample.timestamp === "string")
  ) {
    const match = row.data.find(
      (item) =>
        item &&
        typeof item.score === "number" &&
        (!day || String(item.day ?? item.timestamp).slice(0, 10) === day),
    );
    if (!match) throw new Error(`No Oura readiness found for ${day}`);
    return {
      heart: [],
      recovery: {
        source: "oura",
        readiness: match.score,
        sleepScore: null,
        hrvMs: null,
      },
    };
  }

  return null;
}

export function parseOuraExport(text: string, filename = "", day?: string): OuraImport {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const json = JSON.parse(trimmed) as unknown;
    const api = parseApiJson(json, day);
    if (api) return api;
    if (json && typeof json === "object" && "source" in (json as Record<string, unknown>)) {
      const row = json as Record<string, unknown>;
      if (row.source !== "oura") throw new Error("Recovery context must come from Oura");
      return {
        heart: [],
        recovery: {
          source: "oura",
          readiness: typeof row.readiness === "number" ? row.readiness : null,
          sleepScore: typeof row.sleepScore === "number" ? row.sleepScore : null,
          hrvMs: typeof row.hrvMs === "number" ? row.hrvMs : null,
        },
      };
    }
    throw new Error(
      "Oura JSON is not a Varc recovery file or an API v2 heart-rate or readiness document",
    );
  }
  if (filename.toLowerCase().endsWith(".csv") || trimmed.includes("bpm") || trimmed.includes("score")) {
    return parseCsv(trimmed, day);
  }
  throw new Error("Oura file is not CSV or JSON");
}
