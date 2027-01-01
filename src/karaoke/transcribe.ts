import { morae, type Heard } from "./align-lyrics";
import { analyzeInWorker, decodeForAnalysis } from "./load";
import { findModel, hearPhonemes, PHONEME_RATE } from "./phonemes";
import { openDictionary, readLines, unread } from "./reading";
import { withDoubts, type Song } from "./song";

// Makes notes (and places lyrics) from vocals that are already separated.

const dictionary = import.meta.glob<string>("/node_modules/@patdx/kuromoji/dict/*.dat.gz", { query: "?url", import: "default" });

/** Lyrics and how they are read, line by line. */
export interface Sung {
  text: string[];
  kana: string[];
}

/** How a task tells what it is doing, and learns that it should stop. */
export interface Task {
  status: (text: string) => void;
  signal: AbortSignal;
}

export const linesOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
/** Without lines of nothing but ♪ or …, which have no reading. */
export const lyricLines = (text: string) => linesOf(text).filter((l) => /[\p{L}\p{N}]/u.test(l));

/** Whether a file name says it is the backing, as separators name it: no_vocals, accompaniment, (Instrumental), … */
export function isVoice(fileName: string): boolean {
  const name = fileName.normalize("NFC");
  return !/(no|minus|off)[ _-]?vocals?/i.test(name) && /vocals?|ボーカル|(^|[^歌])声/i.test(name);
}

export function isBacking(fileName: string): boolean {
  const name = fileName.normalize("NFC");
  if (/(no|minus|off)[ _-]?vocals?/i.test(name)) return true;
  if (isVoice(name)) return false; // also when the name of the model has "Inst" in it
  return /(^|[^a-z])inst(rumental)?s?([^a-z]|$)|backing|karaoke|accompaniment|伴奏|カラオケ/i.test(name);
}

/** Lets go of what can't be stopped itself. */
function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    work.then(resolve, reject);
  });
}

/** How the lyrics are read, but as in `before` for lines whose lyrics are the same. */
export async function readingFor(text: string[], { status, signal }: Task, before: Sung = { text: [], kana: [] }): Promise<Sung> {
  if (!text.length) throw new Error("歌詞を入れてください");
  status("辞書を読み込み中…（初回は17MBのダウンロード）");
  const tokenizer = await orAbort(openDictionary({ loadArrayBuffer: loadDictionary }), signal);
  const kana = readLines(tokenizer, text).map((line, i) => {
    // A line sung more than once may be read in different ways: its own place comes first.
    const same = before.text[i] === text[i] ? i : before.text.indexOf(text[i]);
    return before.kana[same] ?? line;
  });
  return { text, kana };
}

/** Some servers send .gz files to be unpacked by the browser, others as they are. */
async function loadDictionary(name: string): Promise<ArrayBuffer> {
  const res = await fetch(await dictionary[`/node_modules/@patdx/kuromoji/dict/${name}`]());
  if (!res.ok) throw new Error(`辞書をダウンロードできませんでした (${res.status})`);
  const data = await res.arrayBuffer();
  const [a, b] = new Uint8Array(data, 0, 2);
  if (a !== 0x1f || b !== 0x8b) return data;
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/**
 * The lyrics with their reading, which is filled in where it is missing or was for other lyrics. `paired` is the
 * reading as last filled in or corrected, with the lyrics it was for.
 */
export async function lyricsToPlace(lyrics: string, reading: string, paired: Sung, task: Task): Promise<Sung | null> {
  const text = lyricLines(lyrics);
  if (!text.length) return null;
  await findModel(task.signal); // before the dictionary, as the reading would be of no use without it
  let sung: Sung = { text, kana: linesOf(reading) };
  if (!sung.kana.length) sung = await readingFor(text, task);
  else if (sung.kana.join("\n") === paired.kana.join("\n") && text.join("\n") !== paired.text.join("\n")) {
    sung = await readingFor(text, task, paired);
  }
  return sung;
}

function checkReading({ text, kana }: Sung) {
  if (kana.length !== text.length) throw new Error(`歌詞は ${text.length} 行、読みは ${kana.length} 行です。行の数をそろえてください`);
  kana.forEach((line, i) => {
    const left = unread(line);
    if (left.length) throw new Error(`読みの ${i + 1} 行目の「${left.join("」「")}」を、聞こえるとおりのかなに直してください`);
    if (!morae(line).length) throw new Error(`歌詞の ${i + 1} 行目に読みがありません: ${text[i]}`);
  });
}

/** What the model heard: with corrected lyrics or reading, it need not hear the same voice again. */
let heardIn: { voice: File; heard: Heard } | null = null;

export async function transcribe({ voice, inst }: { voice: File; inst: File | null }, lyrics: Sung | null, { status, signal }: Task): Promise<Song> {
  if (lyrics) checkReading(lyrics);
  const check = () => signal.throwIfAborted();
  check();
  status("音声を読み込み中…");
  const data = await voice.arrayBuffer();
  let heard = heardIn?.voice === voice ? heardIn.heard : null;
  if (lyrics && !heard) {
    const { samples } = await decodeForAnalysis(data, PHONEME_RATE);
    heard = await hearPhonemes(samples, status, signal);
    heardIn = { voice, heard };
  }
  check();
  const { samples, duration } = await decodeForAnalysis(data);
  const backing = inst ? (await decodeForAnalysis(await inst.arrayBuffer())).samples : undefined;
  check();
  const job = analyzeInWorker(samples, (r) => status(r < 1 ? `音程を解析中… ${Math.round(r * 100)}%` : "音符を作り、ハモリを探しています…"), {
    backing,
    ...(lyrics && heard ? { sung: { lyrics, heard } } : {}),
  });
  signal.addEventListener("abort", job.cancel, { once: true });
  const made = await job.promise;
  check();
  if (!made.notes.length) throw new Error("声が見つかりませんでした。声だけの音声か確認してください");
  return {
    format: "domiso-karaoke",
    version: 1,
    title: voice.name.replace(/\.[^.]+$/, "").replace(/[._ -]?(vocals?|声)$/i, "") || voice.name,
    audioName: voice.name,
    vocalsFile: voice.name,
    ...(inst ? { instFile: inst.name } : {}),
    duration,
    hop: made.hop,
    offsetCents: made.offsetCents,
    ...(made.tempo ? { tempo: made.tempo } : {}),
    ...(made.lines ? { lyrics: made.lines } : {}),
    notes: withDoubts(made.notes, made.doubts),
    contour: made.contour,
  };
}
