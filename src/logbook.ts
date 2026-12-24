import { focusLabels, type Focus } from "./practice.ts";
import { coachRuns } from "./coach.ts";
import { MIN_TURN_COVERAGE } from "./domain.ts";
import type {
  GeoSample,
  HeartSample,
  RecoveryContext,
  SessionAnalysis,
  SessionInput,
} from "./domain.ts";

export type Journal = { effort: number | null; note: string; focus?: Focus };
export interface Summary extends Journal {
  key: string;
  name: string;
  time: number;
  runs: number;
  vertical: number;
  distance: number;
  sample: boolean;
  rhythm?: number | null;
}
export interface Entry {
  session: SessionInput;
  summary: Summary;
}

export function entryFor(
  session: SessionInput,
  a: SessionAnalysis,
  journal: Journal,
  sample: boolean,
): Entry {
  const time = session.slopes?.startT ?? session.geo[0].t;
  const totals = coachRuns(a).reduce(
    (r, run) => {
      if (run.rhythm && (run.coverage ?? 1) >= MIN_TURN_COVERAGE) {
        r.steady += run.rhythm.steady;
        r.total += run.turns.length;
      }
      return r;
    },
    { steady: 0, total: 0 },
  );
  const summary = {
    rhythm: totals.total ? Math.round((100 * totals.steady) / totals.total) : null,
    key: session.slopes
      ? JSON.stringify(["slopes", time])
      : JSON.stringify([sample, session.id, time, session.name]),
    name: session.name,
    time,
    runs: a.day.runCount,
    vertical: a.day.verticalM,
    distance: a.day.distanceM,
    ...journal,
    sample,
  };
  return { summary, session };
}

export function summaryFor(items: Summary[]) {
  const real = items.filter((item) => !item.sample);
  return {
    days: new Set(real.map((item) => new Date(item.time).toDateString())).size,
    runs: real.reduce((n, item) => n + item.runs, 0),
    vertical: real.reduce((n, item) => n + item.vertical, 0),
  };
}

export function withContext(
  session: SessionInput,
  data: { heart?: HeartSample[]; track?: GeoSample[]; recovery?: RecoveryContext | null },
): SessionInput {
  const end = session.geo.at(-1)!.t;
  const during = ({ t }: { t: number }) => t >= session.geo[0].t && t <= end;
  const heart = data.heart?.filter(during);
  const track = data.track?.filter(during);
  if (!heart?.length && !track?.length && !data.recovery)
    throw new Error("No matching data. Check that the file and the ski session overlap.");
  return {
    ...session,
    heart: heart?.length ? heart : session.heart,
    watchTrack: track?.length ? track : session.watchTrack,
    recovery: data.recovery ?? session.recovery,
  };
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("varc-logbook", 1);
    request.onupgradeneeded = () => {
      for (const name of ["sessions", "summaries", "drafts"]) request.result.createObjectStore(name);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function run<T>(
  stores: string[],
  mode: IDBTransactionMode,
  action: (tx: IDBTransaction) => { readonly result: T },
) {
  const db = await openDB();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onabort = () => reject(tx.error ?? new Error("Local storage unavailable."));
      const request = action(tx);
      tx.oncomplete = () => resolve(request.result);
    });
  } finally {
    db.close();
  }
}

export const logbook = {
  async list(): Promise<Summary[]> {
    const rows: Summary[] = await run(["summaries"], "readonly", (tx) =>
      tx.objectStore("summaries").getAll(),
    );
    return rows.sort((a, b) => b.time - a.time);
  },
  read(key: string): Promise<SessionInput | undefined> {
    return run(["sessions"], "readonly", (tx) => tx.objectStore("sessions").get(key));
  },
  addIfMissing({ session, summary }: Entry) {
    return run(["sessions", "summaries"], "readwrite", (tx) => {
      const summaries = tx.objectStore("summaries");
      const existing = summaries.getKey(summary.key);
      existing.onsuccess = () => {
        if (existing.result !== undefined) return;
        tx.objectStore("sessions").add(session, summary.key);
        summaries.add(summary, summary.key);
      };
      return {
        get result() {
          return existing.result === undefined;
        },
      };
    });
  },
  save({ session, summary }: Entry) {
    return run(["sessions", "summaries"], "readwrite", (tx) => {
      tx.objectStore("sessions").put(session, summary.key);
      return tx.objectStore("summaries").put(summary, summary.key);
    });
  },
  remove(key: string) {
    return run(["sessions", "summaries"], "readwrite", (tx) => {
      tx.objectStore("sessions").delete(key);
      return tx.objectStore("summaries").delete(key);
    });
  },
  recover(): Promise<SessionInput | undefined> {
    return run(["drafts"], "readonly", (tx) => tx.objectStore("drafts").get("recording"));
  },
  checkpoint(input: SessionInput | null) {
    return run(["drafts"], "readwrite", (tx) => {
      const drafts = tx.objectStore("drafts");
      return input ? drafts.put(input, "recording") : drafts.delete("recording");
    });
  },
};

export function readJournal(input: unknown): Journal & { sample: boolean } {
  const value = (input as { journal?: Partial<Journal> & { sample?: boolean } } | null)?.journal;
  const effort = value?.effort;
  return {
    effort:
      typeof effort === "number" && Number.isInteger(effort) && effort >= 1 && effort <= 10
        ? effort
        : null,
    note: typeof value?.note === "string" ? value.note.slice(0, 800) : "",
    ...(typeof value?.focus === "string" && Object.hasOwn(focusLabels, value.focus)
      ? { focus: value.focus }
      : {}),
    sample: value?.sample === true,
  };
}
