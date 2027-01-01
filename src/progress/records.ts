import { allLessons, allPlans, allRuns, saveRun, storedSongs } from "../karaoke/takes-db";
import { getPrefs, type Prefs } from "../prefs";
import { createStore, useStore } from "../store";
import type { Backup } from "./backup";
import type { Help, Mark, Run } from "./marks";

/** Older runs stay stored, but are not looked at any more. */
const LOOK_BACK_DAYS = 180;

interface Records {
  /** Null until they are read. */
  runs: Run[] | null;
  error: string;
}
const records = createStore<Records>({ runs: null, error: "" });
export const useRecords = () => useStore(records);
export const getRuns = () => records.get().runs ?? [];

/** Reads the runs; those of this visit that were not stored yet stay. */
export async function loadRecords() {
  try {
    const since = new Date(Date.now() - LOOK_BACK_DAYS * 86400_000).toISOString();
    const read = await allRuns(since);
    const own = new Map([...read, ...(records.get().runs ?? [])].map((r) => [r.id, r]));
    records.set({ runs: [...own.values()] });
  } catch (e) {
    console.error(e);
    records.set({ runs: records.get().runs ?? [], error: "これまでの記録を読み込めませんでした" });
  }
}

/** Whether singing with a song can be judged: only when it is known that the microphone does not hear the song. */
export const judgesSongs = (p: Pick<Prefs, "ready" | "headphones">) => p.ready && p.headphones;
export const hearing = () => ({ alone: judgesSongs(getPrefs()), latencyMs: getPrefs().latencyMs });

let asked = false;

/** Otherwise the browser may clear everything when it needs room. */
export function askToPersist() {
  if (!asked) void navigator.storage?.persist?.().catch(() => {});
  asked = true;
}

/** Keeps a run, or a longer version of it. */
export function recordRun(run: Run) {
  const { runs } = records.get();
  records.set({ runs: [...(runs ?? []).filter((r) => r.id !== run.id), run] });
  askToPersist();
  saveRun(run).catch((e) => {
    console.error(e);
    records.set({ error: "歌った記録をこの端末に保存できませんでした" });
  });
}

/** Collects the notes of a drill, one run for each amount of help. */
export function drillLog(more: Pick<Run, "aside" | "kind"> = {}): (mark: Mark, help: Help) => void {
  const open = new Map<Help, Run>();
  return (mark, help) => {
    const run: Run = open.get(help) ?? { id: crypto.randomUUID(), at: new Date().toISOString(), source: "drill", speed: 1, help, marks: [], ...more };
    const longer = { ...run, marks: [...run.marks, mark] };
    open.set(help, longer);
    recordRun(longer); // every time, as the page may be closed at any moment
  };
}

export async function makeBackup(): Promise<Backup> {
  const [songs, plans, runs, lessons] = await Promise.all([storedSongs(), allPlans(), allRuns(), allLessons()]);
  return {
    format: "domiso-backup",
    version: 1,
    created: new Date().toISOString(),
    songs: songs.map(({ key, opened, song }) => ({ key, opened, song })),
    plans,
    runs,
    lessons,
  };
}
