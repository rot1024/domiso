import { morae, type Heard } from "./align-lyrics";
import { ANALYSIS_RATE, analyzeInWorker, decodeForAnalysis, fitInWorker } from "./load";
import { HOP } from "./analyze";
import { voiceOffset } from "./files";
import { findModel, hearPhonemes, PHONEME_RATE } from "./phonemes";
import { openDictionary, readLines, unread } from "./reading";
import { firstFrame, type Stretch } from "./sheet";
import { withDoubts, type LyricLine, type Song, type SongNote } from "./song";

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
    return before.kana[same] || line;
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

const uneven = (text: string[], kana: string[]) => `歌詞は ${text.length} 行、読みは ${kana.length} 行です。行の数をそろえてください`;

function checkReading({ text, kana }: Sung) {
  if (kana.length !== text.length) throw new Error(uneven(text, kana));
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

const rowsOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim());
/** The rows of a reading that are for the lines of the lyrics, of which the empty ones are left out (`written` has them all). */
function rowsFor(text: string[], rows: string[], written: string[]): string[] {
  const kana = [...rows];
  while (kana.length > text.length && !kana[kana.length - 1]) kana.pop();
  if (kana.length === text.length || !kana.some(Boolean)) return kana;
  const filled = kana.filter(Boolean);
  if (filled.length === text.length) return filled;
  const beside = rows.filter((_, i) => lyricLines(written[i] ?? "").length);
  if (beside.length === text.length && rows.every((r, i) => !r || lyricLines(written[i] ?? "").length)) return beside;
  throw new Error(uneven(text, kana));
}
const sameLines = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

/**
 * The lyrics of a part with their reading, like lyricsToPlace. Lines whose reading is left empty get one from the
 * dictionary, and so do those whose lyrics were changed while the reading was left as it was.
 */
export async function partToPlace(lyrics: string, reading: string, paired: Sung, task: Task): Promise<Sung> {
  const text = lyricLines(lyrics);
  if (!text.length) throw new Error("歌詞を入れてください");
  await findModel(task.signal);
  const rows = rowsOf(reading);
  const asBefore = sameLines(rows, paired.kana);
  const kana = asBefore ? rows : rowsFor(text, rows, rowsOf(lyrics));
  const known = asBefore ? paired : { text, kana };
  if (sameLines(known.text, text) && known.kana.length === text.length && known.kana.every(Boolean)) return { text, kana };
  return readingFor(text, task, known);
}

/** What was heard last, as the reading is often corrected after the first try. */
let heardPart: { voice: Blob; start: number; end: number; heard: Heard } | null = null;
/** Of what the model hears, in seconds. */
const STEP = 0.02;
/** Seconds of the song around a part that the model hears along with it. */
const AROUND = 1;

/** Places lyrics in a part of a song, whose notes are left as they are. */
export async function fitPart(song: Song, voice: Blob, at: Stretch, lyrics: Sung, { status, signal }: Task): Promise<{ notes: SongNote[]; lines: LyricLine[]; contour: Song["contour"] }> {
  checkReading(lyrics);
  if (Math.abs(song.hop - Math.round(ANALYSIS_RATE * HOP) / ANALYSIS_RATE) > 1e-7) throw new Error("この解析データは形式が違うので、当てはめ直せません");
  const first = firstFrame(at, song);
  const frames = Math.floor(Math.min(at.end, song.duration) / song.hop + 1e-6) - first;
  if (frames <= 0) throw new Error("前後の音符とのあいだに、歌詞を入れるすき間がありません。前後の行も含めてください");
  const [start, end] = [first * song.hop, (first + frames) * song.hop];
  status("音声を読み込み中…");
  const data = await orAbort(voice.arrayBuffer(), signal);
  const heard =
    heardPart?.voice === voice && heardPart.start === start && heardPart.end === end
      ? heardPart.heard
      : await (async () => {
          const { samples } = await orAbort(decodeForAnalysis(data, PHONEME_RATE), signal);
          const skip = Math.floor(Math.min(AROUND, start) / STEP);
          const from = Math.round((voiceOffset(song) + start - skip * STEP) * PHONEME_RATE);
          const around = await hearPhonemes(samples.slice(from, from + Math.ceil((skip * STEP + end - start + AROUND) * PHONEME_RATE)), status, signal);
          const width = around.names.length;
          return { ...around, likely: around.likely.slice(skip * width, (skip + Math.ceil((end - start) / STEP)) * width) };
        })();
  heardPart = { voice, start, end, heard };
  const { samples } = await orAbort(decodeForAnalysis(data), signal);
  signal.throwIfAborted();
  const job = fitInWorker(samples.slice(Math.round(voiceOffset(song) * ANALYSIS_RATE)), { lyrics, heard, first, frames, offsetCents: song.offsetCents }, (r) => status(`音程を解析中… ${Math.round(r * 100)}%`));
  signal.addEventListener("abort", job.cancel, { once: true });
  const { notes, lines, contour, doubts } = await job.promise;
  return { notes: withDoubts(notes, doubts), lines, contour };
}
