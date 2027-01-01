import { clock } from "../controls";
import { createStore, useStore } from "../store";
import { AudioFiles, forgetUnsaved, isUnsaved, plainName, trackNames } from "./files";
import { ANALYSIS_RATE, analyzeInWorker, decodeForAnalysis, type AnalysisJob } from "./load";
import { parsePlan } from "./plan";
import { parseSong, type Song } from "./song";
import { parseTakeFile, songKey } from "./take";
import { savePlan, saveTake } from "./takes-db";
import { soundRange } from "./trim";

// The song that is open for karaoke: opened from files, or made from a recording of a voice.

interface Library {
  song: Song | null;
  files: AudioFiles;
  status: string;
  error: string;
  /** Goes up whenever takes or plans were stored or deleted, for lists of them to be read again. */
  stored: number;
}

const library = createStore<Library>({ song: null, files: new AudioFiles(), status: "", error: "", stored: 0 });
export const getLibrary = library.get;
export const useLibrary = () => useStore(library);
export const setError = (error: string) => library.set({ error });
export const storedChanged = () => library.set({ stored: library.get().stored + 1 });

let job: AnalysisJob | null = null;

/** Asks first when that would lose corrections. */
const mayReplace = () => !isUnsaved("karaokeSetup") || confirm("カラオケで開いている曲の、手で直した音符はまだ保存していません。別の曲を開くと消えます。続けますか？");

/** Opens another song, without its audio unless `files` has it. */
function replace(song: Song | null, files = new AudioFiles()) {
  job?.cancel();
  job = null;
  library.get().files.release();
  forgetUnsaved("karaokeSetup");
  library.set({ song, files });
}

const status = (text: string) => library.set({ status: text });

/** Goes on with a changed version of the song that is open. */
export const updateSong = (song: Song) => library.set({ song, status: describe(song) });

/** Takes over a song made on the 採譜 screen, with its audio; false if the song that is open is to stay. */
export function openTranscribed(song: Song, files: AudioFiles): boolean {
  if (!mayReplace()) return false;
  replace(song, files);
  library.set({ error: "", status: describe(song) });
  return true;
}

/** The files that are tracks of the song, and the rest. */
export function sortTracks<F extends { name: string }>(song: Song | null, files: F[]): { own: F[]; others: F[] } {
  const names = new Set(song ? trackNames(song).map(plainName) : []);
  const isOwn = (f: F) => names.has(plainName(f.name));
  return { own: files.filter(isOwn), others: files.filter((f) => !isOwn(f)) };
}

const unused = (files: File[]) => (files.length ? `\n使わなかったファイル: ${files.map((f) => f.name).join("、")}` : "");

const isSongFile = (f: File) => /\.json$/i.test(f.name);
/** Read at once: a picked file may not be readable later. */
const keep = async (f: File) => library.get().files.add(f.name, new Blob([await f.arrayBuffer()]));

/**
 * Accepts either one plain audio file (analyzed here), or analysis data (.domiso.json, e.g. from the CLI)
 * together with the audio files it names.
 */
export async function openFiles(files: File[]) {
  setError("");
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
        replace(plan.song);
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
    if (!jsons.length) {
      const song = open();
      // Audio picked with a plan or take belongs to the song now loaded.
      const { own, others } = sortTracks(song, audios);
      for (const f of own) await keep(f);
      // Next to a plan, a take or tracks of the open song, the others are not meant to replace it.
      const extra = own.length > 0 || files.some(isSongFile);
      audios = extra ? [] : others;
      if (song) status(describe(song) + (extra ? unused(others) : ""));
      if (!audios.length) {
        storedChanged();
        return;
      }
    }
    if (jsons.length > 1) throw new Error("解析データは1つだけ選んでください");
    if (jsons.length) {
      const made = parseSong(await jsons[0].text());
      if (!mayReplace()) return;
      replace(made);
    }
    const song = open();
    if (song && jsons.length) {
      // Others may come along when a whole folder is picked, such as the guide melody.
      const { own, others } = sortTracks(song, audios);
      for (const f of own) await keep(f);
      status(describe(song) + unused(others));
    } else if (audios.length === 1) {
      if (!mayReplace()) return;
      await analyzeAudio(audios[0]);
    } else {
      throw new Error("複数の音声は、解析データ (.domiso.json) と一緒に選んでください");
    }
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e));
  }
  storedChanged();
}

async function analyzeAudio(file: File) {
  const data = await file.arrayBuffer();
  const files = new AudioFiles();
  files.add(file.name, new Blob([data]));
  replace(null, files);
  try {
    status("読み込み中…");
    const decodedAudio = await decodeForAnalysis(data);
    if (library.get().files !== files) return; // another song was opened meanwhile
    // Skip silence at either end; playback then starts the file at `audioStart`.
    const { start, end } = soundRange(decodedAudio.samples, ANALYSIS_RATE);
    const samples = decodedAudio.samples.slice(Math.round(start * ANALYSIS_RATE), Math.round(end * ANALYSIS_RATE));
    const own = (job = analyzeInWorker(samples, (r) => status(`解析中… ${Math.round(r * 100)}%`)));
    const result = await own.promise;
    job = null;
    if (!result.notes.length) {
      status("声が見つかりませんでした。声だけの音声か確認してください。");
      return;
    }
    const song: Song = {
      format: "domiso-karaoke",
      version: 1,
      title: file.name.replace(/\.[^.]+$/, ""),
      audioName: file.name,
      ...(start > 0 ? { audioStart: Math.round(start * 1000) / 1000 } : {}),
      duration: end - start,
      hop: result.hop,
      offsetCents: result.offsetCents,
      ...(result.tempo ? { tempo: result.tempo } : {}),
      notes: result.notes,
      contour: result.contour,
    };
    const cut = [start > 0.05 && `前 ${start.toFixed(1)}秒`, decodedAudio.duration - end > 0.05 && `後ろ ${(decodedAudio.duration - end).toFixed(1)}秒`].filter(Boolean);
    library.set({ song });
    status(describe(song) + (cut.length ? `\n無音をカットしました（${cut.join("・")}）` : ""));
  } catch (e) {
    if (e instanceof Error && e.message === "cancelled") return;
    status("");
    setError(`解析できませんでした: ${e instanceof Error ? e.message : e}`);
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
  // The original is optional; only missing voice or backing is worth a note.
  const missing = trackNames(s).filter((n) => n !== s.originalFile && !files.has(n));
  if (missing.length) lines.push("お手本の声がない間は、代わりにガイドメロディを鳴らします。まとめて選び直すと読み込めます。");
  return lines.join("\n");
}

function summary(s: Song): string {
  const off = s.offsetCents ? `・全体のずれ ${s.offsetCents > 0 ? "+" : ""}${s.offsetCents}¢` : "";
  return `「${s.title}」 音符 ${s.notes.length} 個・${clock(s.duration)}${off}`;
}
