import type { Run } from "../progress/marks";
import type { LessonNote } from "../progress/notebook";
import type { Plan } from "./plan";
import type { Song } from "./song";
import { songKey, type Take } from "./take";

/** Songs, takes, practice plans and the record of how notes were sung live in IndexedDB on the device. */
const DB = "domiso";
const TAKES = "takes";
const PLANS = "plans";
const SONGS = "songs";
const AUDIO = "audio";
const RUNS = "runs";
const LESSONS = "lessons";

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 5);
    req.onupgradeneeded = () => {
      const db = req.result;
      const add = (name: string, keyPath: string, index?: string) => {
        if (db.objectStoreNames.contains(name)) return;
        const store = db.createObjectStore(name, { keyPath });
        if (index) store.createIndex(index, index);
      };
      add(TAKES, "id", "songKey");
      add(PLANS, "id", "songKey");
      add(SONGS, "key");
      add(AUDIO, "id", "songKey");
      add(RUNS, "id", "at");
      add(LESSONS, "id");
    };
    req.onsuccess = () => {
      // Lets a newer version of the app in another tab go on.
      req.result.onversionchange = () => {
        req.result.close();
        opened = null;
      };
      req.result.onclose = () => (opened = null);
      resolve(req.result);
    };
    req.onerror = () => {
      opened = null;
      reject(req.error);
    };
    // Kept as the answer to all that ask later: another request would only wait behind this one.
    req.onblocked = () => reject(new Error("domiso を開いているほかのタブを閉じて、読み込み直してください"));
  });
  return opened;
}

/** Done once it is really stored: a request may succeed and still be undone for lack of room. */
async function run<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = f(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error ?? req.error);
  });
}

export const saveTake = (take: Take) => run(TAKES, "readwrite", (s) => s.put(take)).then(() => {});
export const deleteTake = (id: string) => run(TAKES, "readwrite", (s) => s.delete(id)).then(() => {});

/** Takes of one song, newest first. */
export async function takesFor(key: string): Promise<Take[]> {
  const all = await run<Take[]>(TAKES, "readonly", (s) => s.index("songKey").getAll(key));
  return all.sort((a, b) => b.created.localeCompare(a.created));
}

/** Plans are stored with their song's key so they can be listed per song. */
export const savePlan = (plan: Plan) =>
  run(PLANS, "readwrite", (s) => s.put({ ...plan, songKey: songKey(plan.song) })).then(() => {});
export const deletePlan = (id: string) => run(PLANS, "readwrite", (s) => s.delete(id)).then(() => {});

/** Plans of one song, newest first. */
export async function plansFor(key: string): Promise<Plan[]> {
  const all = await run<(Plan & { songKey: string })[]>(PLANS, "readonly", (s) => s.index("songKey").getAll(key));
  return all
    .map(({ songKey: _k, ...p }) => p as Plan)
    .sort((a, b) => b.created.localeCompare(a.created));
}

export async function allPlans(): Promise<Plan[]> {
  const all = await run<(Plan & { songKey: string })[]>(PLANS, "readonly", (s) => s.getAll());
  return all.map(({ songKey: _k, ...p }) => p as Plan);
}

/** A song that was opened before. */
export interface StoredSong {
  /** See songKey. */
  key: string;
  /** When it was last opened (ISO time). */
  opened: string;
  song: Song;
}

/** Apart from the song, so that correcting a note does not write all of its audio again. */
interface StoredAudio {
  id: string;
  songKey: string;
  name: string;
  data: Blob;
}

export const saveStoredSong = (s: StoredSong) => run(SONGS, "readwrite", (x) => x.put(s)).then(() => {});
export const storedSong = (key: string) => run<StoredSong | undefined>(SONGS, "readonly", (s) => s.get(key));

/** Last opened first. */
export async function storedSongs(): Promise<StoredSong[]> {
  const all = await run<StoredSong[]>(SONGS, "readonly", (s) => s.getAll());
  return all.sort((a, b) => b.opened.localeCompare(a.opened));
}

export const saveAudio = (songKey: string, name: string, data: Blob) =>
  run(AUDIO, "readwrite", (s) => s.put({ id: `${songKey}|${name}`, songKey, name, data } satisfies StoredAudio)).then(() => {});
export const audioFor = (songKey: string) => run<StoredAudio[]>(AUDIO, "readonly", (s) => s.index("songKey").getAll(songKey));

/** Deletes a song with its audio, takes and plans. How its notes were sung stays, as it tells about the singer. */
export async function deleteSong(key: string) {
  for (const t of await takesFor(key)) await deleteTake(t.id);
  for (const p of await plansFor(key)) await deletePlan(p.id);
  for (const a of await audioFor(key)) await run(AUDIO, "readwrite", (s) => s.delete(a.id));
  await run(SONGS, "readwrite", (s) => s.delete(key));
}

/** Stores what is not here yet, all of it or nothing. Returns how many of each were new. */
export async function addMissing(songs: StoredSong[], plans: Plan[], runs: Run[], lessons: LessonNote[]): Promise<number[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([SONGS, PLANS, RUNS, LESSONS], "readwrite");
    const added = [0, 0, 0, 0];
    const add = (i: number, name: string, key: string, value: unknown) => {
      const store = tx.objectStore(name);
      store.getKey(key).onsuccess = (e) => {
        if ((e.target as IDBRequest).result !== undefined) return;
        store.put(value);
        added[i]++;
      };
    };
    for (const s of songs) add(0, SONGS, s.key, s);
    for (const p of plans) add(1, PLANS, p.id, { ...p, songKey: songKey(p.song) });
    for (const r of runs) add(2, RUNS, r.id, r);
    for (const l of lessons) add(3, LESSONS, l.id, l);
    tx.oncomplete = () => resolve(added);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

export const saveRun = (r: Run) => run(RUNS, "readwrite", (s) => s.put(r)).then(() => {});
export const allRuns = (since = "") => run<Run[]>(RUNS, "readonly", (s) => s.index("at").getAll(IDBKeyRange.lowerBound(since)));

export const saveLesson = (l: LessonNote) => run(LESSONS, "readwrite", (s) => s.put(l)).then(() => {});
export const deleteLesson = (id: string) => run(LESSONS, "readwrite", (s) => s.delete(id)).then(() => {});
export const allLessons = () => run<LessonNote[]>(LESSONS, "readonly", (s) => s.getAll());
