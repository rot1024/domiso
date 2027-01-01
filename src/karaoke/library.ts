import { clock } from "../controls";
import { createStore, useStore } from "../store";
import { parseBackup } from "../progress/backup";
import { loadNotebook } from "../progress/notebook";
import { askToPersist, loadRecords } from "../progress/records";
import { AudioFiles, forgetUnsaved, isUnsaved, plainName, trackNames } from "./files";
import { parsePlan } from "./plan";
import { parseSong, serializeSong, type Song } from "./song";
import { parseTakeFile, songKey } from "./take";
import { addMissing, audioFor, deleteSong, savePlan, saveAudio, saveStoredSong, saveTake, storedSong, storedSongs } from "./takes-db";

// The song that is open, and how songs get onto this device.

interface Library {
  song: Song | null;
  files: AudioFiles;
  status: string;
  error: string;
  /** What else to know about the files opened last. */
  notice: string;
  /** Goes up whenever songs, takes or plans were stored or deleted, for lists of them to be read again. */
  stored: number;
}

const library = createStore<Library>({ song: null, files: new AudioFiles(), status: "", error: "", notice: "", stored: 0 });
export const getLibrary = library.get;
export const useLibrary = () => useStore(library);
export const setError = (error: string) => library.set({ error });
export const storedChanged = () => library.set({ stored: library.get().stored + 1 });

/** Asks first when that would lose corrections. */
const mayReplace = () => !isUnsaved("karaokeSetup") || confirm("開いている曲の、手で直した音符を保存できていません。別の曲を開くと消えます。続けますか？");

/** Opens another song, without its audio unless `files` has it. */
function replace(song: Song | null, files = new AudioFiles()) {
  library.get().files.release();
  forgetUnsaved("karaokeSetup");
  library.set({ song, files, notice: "" });
}

/** Goes on with a changed version of a song, normally of the one that is open. */
export function updateSong(song: Song) {
  const { song: open, files } = library.get();
  if (!open || songKey(open) !== songKey(song)) return void keepSong(song, new AudioFiles());
  library.set({ song, status: describe(song) });
  void keepSong(song, files);
}

/** Writes and deletions, one after the other; reading waits for them. */
let keeping = Promise.resolve();
/** Audio that is stored already. */
const keptAudio = new WeakSet<Blob>();

/** Stores a song, and audio that is not stored yet, to be there on the next visit. */
function keepSong(song: Song, files: AudioFiles): Promise<void> {
  return (keeping = keeping.then(async () => {
    try {
      const key = songKey(song);
      await saveStoredSong({ key, opened: new Date().toISOString(), song });
      if (library.get().song === song) forgetUnsaved("karaokeSetup");
      for (const { name, data } of files.entries()) {
        if (keptAudio.has(data)) continue;
        await saveAudio(key, name, data);
        keptAudio.add(data);
      }
      askToPersist();
    } catch (e) {
      console.error(e);
      setError("曲をこの端末に保存できませんでした。閉じる前に、解析データをファイルに保存してください");
    }
    storedChanged();
  }));
}

/** A song as it is on this device, with its audio. */
async function fromStore(key: string): Promise<{ song: Song; files: AudioFiles } | null> {
  await keeping;
  const s = await storedSong(key);
  if (!s) return null;
  const files = new AudioFiles();
  for (const { name, data } of await audioFor(key)) {
    keptAudio.add(data);
    files.add(name, data);
  }
  return { song: s.song, files };
}

/** Opens a version of a song that may be here already, maybe corrected by hand: then asks which one is to stay. */
async function adopt(made: Song, tracks: { name: string; data: Blob }[] = []) {
  const here = await fromStore(songKey(made));
  const other = here && serializeSong(here.song) !== serializeSong(made);
  const stay = other && !confirm(`「${made.title}」は、この端末に別の版があります。新しいほうの音符と歌詞に置き換えますか？\n（キャンセルすると、この端末の版をそのまま使います）`);
  const files = here?.files ?? new AudioFiles();
  for (const t of tracks) files.add(t.name, t.data);
  show(stay ? here.song : made, files);
}

function show(song: Song, files: AudioFiles) {
  replace(song, files);
  library.set({ error: "", status: describe(song) });
}

let opening = 0;

/** Opens a song of the list; false if the one that is open is to stay. */
export async function openStored(key: string): Promise<boolean> {
  const { song } = library.get();
  if (song && songKey(song) === key) return true;
  if (!mayReplace()) return false;
  const own = ++opening;
  const s = await fromStore(key);
  if (!s || own !== opening) return false; // another one was chosen meanwhile
  show(s.song, s.files);
  void keepSong(s.song, s.files); // now it is the one opened last
  return true;
}

/** Opens the song that was open last, when none is. */
export async function openLast() {
  try {
    await keeping;
    const [last] = await storedSongs();
    const s = last && (await fromStore(last.key));
    if (s && !library.get().song) show(s.song, s.files);
  } catch (e) {
    console.error(e);
    setError(e instanceof Error ? e.message : String(e));
  }
}

/** Deletes the song that is open from this device, with its takes and plans. */
export async function removeSong(song: Song) {
  keeping = keeping.then(() => deleteSong(songKey(song)));
  const done = keeping;
  keeping = keeping.catch(() => {}); // told to the one who asked; what comes later goes on
  await done;
  replace(null);
  library.set({ status: "", error: "" });
  storedChanged();
  await openLast();
}

/** What was restored, or null if the file is no backup. What is already here stays as it is, as it may be newer. */
export async function openBackup(file: File): Promise<string | null> {
  const b = parseBackup(await file.text());
  if (!b) return null;
  await keeping;
  const [songs, plans, runs, lessons] = await addMissing(b.songs, b.plans, b.runs, b.lessons ?? []);
  await Promise.all([loadRecords(), loadNotebook()]);
  storedChanged();
  await openLast();
  return `戻しました（曲 ${songs}・練習プラン ${plans}・歌った記録 ${runs}・レッスン ${lessons}）`;
}

/** Takes over a song made on the 採譜 screen, with its audio; false if the song that is open is to stay. */
export async function openTranscribed(made: Song, files: AudioFiles): Promise<boolean> {
  if (!mayReplace()) return false;
  await adopt(made, files.entries());
  const { song, files: all } = library.get();
  void keepSong(song!, all);
  return true;
}

/** The files that are tracks of the song, and the rest. */
export function sortTracks<F extends { name: string }>(song: Song | null, files: F[]): { own: F[]; others: F[] } {
  const names = new Set(song ? trackNames(song).map(plainName) : []);
  const isOwn = (f: F) => names.has(plainName(f.name));
  return { own: files.filter(isOwn), others: files.filter((f) => !isOwn(f)) };
}

const unused = (files: File[]) => (files.length ? `使わなかったファイル: ${files.map((f) => f.name).join("、")}` : "");

const isSongFile = (f: File) => /\.json$/i.test(f.name);

/** Read at once: a picked file may not be readable later. */
const read = (files: File[]) => Promise.all(files.map(async (f) => ({ name: f.name, data: new Blob([await f.arrayBuffer()]) })));

/**
 * Opens analysis data (.domiso.json), practice plans and takes, with the audio they name; or adds tracks to the song
 * that is open.
 */
export async function openFiles(files: File[]) {
  library.set({ error: "", notice: "" });
  const open = () => library.get().song;
  let jsons = files.filter(isSongFile);
  let audios = files.filter((f) => !isSongFile(f));
  try {
    // A practice plan carries its song: opening one opens the song too.
    for (const j of [...jsons]) {
      const plan = parsePlan(await j.text());
      if (!plan) continue;
      const song = open();
      if (!song || songKey(song) !== songKey(plan.song)) {
        if (!mayReplace()) return;
        // The one here may have been corrected since.
        const here = await fromStore(songKey(plan.song));
        show(here?.song ?? plan.song, here?.files ?? new AudioFiles());
      }
      await savePlan(plan);
      jsons = jsons.filter((x) => x !== j);
    }
    // Downloaded takes come back as their .domiso-take.json plus audio.
    for (const j of [...jsons]) {
      const t = parseTakeFile(await j.text());
      if (!t) continue;
      const song = open();
      if (!song || t.songKey !== songKey(song)) throw new Error(`テイク「${j.name}」の曲の解析データを先に開いてください`);
      const audio = audios.find((f) => plainName(f.name) === plainName(t.audioFile));
      if (!audio) throw new Error(`テイクの音声「${t.audioFile}」も一緒に選んでください`);
      await saveTake({
        id: crypto.randomUUID(),
        songKey: t.songKey,
        title: t.title,
        created: t.created,
        mime: t.mime,
        audio,
        points: t.points,
        score: t.score,
      });
      jsons = jsons.filter((x) => x !== j);
      audios = audios.filter((x) => x !== audio);
    }
    if (jsons.length > 1) throw new Error("解析データは1つだけ選んでください");
    if (jsons.length) {
      const made = parseSong(await jsons[0].text());
      if (!mayReplace()) return;
      await adopt(made);
    }
    const { song, files: into } = library.get();
    if (!song) throw new Error("曲の解析データ (.domiso.json) も一緒に選んでください");
    // Others may come along when a whole folder is picked, such as the guide melody.
    const { own, others } = sortTracks(song, audios);
    if (others.length && !own.length && !files.some(isSongFile)) {
      throw new Error(`「${others[0].name}」は、この曲の音声の名前と違います。ファイル名を次のどれかに合わせてください: ${trackNames(song).join("、")}`);
    }
    for (const t of await read(own)) into.add(t.name, t.data);
    const now = library.get();
    // Meanwhile the song may have been corrected, or another one opened.
    if (now.files === into && now.song) library.set({ status: describe(now.song), notice: unused(others) });
    await keepSong(now.files === into && now.song ? now.song : song, into);
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e));
    storedChanged(); // a plan or take may have been stored before that
  }
}

/** Summary plus which tracks are loaded, and the names of the ones still missing. */
function describe(s: Song): string {
  const { files } = library.get();
  const voiceName = s.vocalsFile ?? s.audioName;
  const lines = [summary(s)];
  const mark = (name: string) => (files.has(name) ? "○" : `× (${name})`);
  lines.push(
    `声: ${mark(voiceName)}` +
      (s.instFile ? `　伴奏: ${mark(s.instFile)}` : "") +
      (s.originalFile ? `　原曲: ${files.has(s.originalFile) ? "○" : "×"}` : ""),
  );
  if (!files.has(voiceName)) lines.push("お手本の声がない間は、代わりにガイドメロディを鳴らします。声の音声を追加すると読み込めます。");
  return lines.join("\n");
}

function summary(s: Song): string {
  const off = s.offsetCents ? `・全体のずれ ${s.offsetCents > 0 ? "+" : ""}${s.offsetCents}¢` : "";
  return `「${s.title}」 音符 ${s.notes.length} 個・${clock(s.duration)}${off}`;
}
