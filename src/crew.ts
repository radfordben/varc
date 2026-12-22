export interface CrewMember {
  id: string;
  name: string;
  lat: number;
  lon: number;
  t: number;
}

export interface CrewSnapshot {
  friends: CrewMember[];
}

function asNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Expected a number for ${label}`);
  }
  return value;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected a string for ${label}`);
  }
  return value;
}

export function parseCrewMember(value: unknown, index = 0): CrewMember {
  if (!value || typeof value !== "object") {
    throw new Error(`Crew member ${index} is not an object`);
  }
  const row = value as Record<string, unknown>;
  return {
    id: asString(row.id, `friends[${index}].id`),
    name: asString(row.name, `friends[${index}].name`),
    lat: asNumber(row.lat, `friends[${index}].lat`),
    lon: asNumber(row.lon, `friends[${index}].lon`),
    t: asNumber(row.t, `friends[${index}].t`),
  };
}

export function parseCrewSnapshot(value: unknown): CrewSnapshot {
  if (!value || typeof value !== "object") {
    throw new Error("Crew file is not an object");
  }
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.friends)) {
    throw new Error("Crew file needs a friends list");
  }
  return { friends: row.friends.map((friend, index) => parseCrewMember(friend, index)) };
}
