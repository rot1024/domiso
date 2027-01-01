import { isUnsure, keptSinging, piecesOf, semitoneSteps } from "./listen";
import type { LyricLine, SongNote } from "./song";

// Lyrics onto a singing: which notes each syllable is sung on, from what a phoneme model heard
// (cli/lyrics/phonemes.py).

/** What a phoneme model heard: per step, the logarithm of how likely each of `names` is. */
export interface Heard {
  names: string[];
  /** steps × names.length values. */
  likely: Float32Array;
  stepSec: number;
}

export interface Lyrics {
  /** The lines as displayed. */
  text: string[];
  /** The same lines in kana as they are sung, ー where a vowel is only drawn out. */
  kana: string[];
}

/** What the model says between two sounds. */
const QUIET = ["PAD", "pau", "sil"];
/** What a sound costs where there seems to be no singing; much more pushes quiet lines away. */
const NOT_SUNG = -2;
/** A mora is doubtful when the model finds its sound less likely than this where it is placed... */
const UNSURE = 0.1;
/** ...or when the singer would rest this long (seconds) within a line. */
const LONG_SEC = 1.5;
/** Two syllables never start closer than this. */
const CLOSEST_SEC = 0.06;
/** A silence shorter than this before the next syllable belongs to the one before. */
const LONGEST_JOIN = 0.16;
const SOUNDING_DB = -24;
/** How long a syllable without any voice (a whispered す, say) lasts at most; the next may be an interlude away. */
const VOICELESS_SEC = 0.2;
/** A voice that comes in later than this after the start of a syllable is not that syllable. */
const LATEST_VOICE_SEC = 0.5;
const TOO_SHORT = "歌詞に対して、歌の長さが短すぎます";

const SMALL = "ゃゅょぁぃぅぇぉゎ";
const ROWS: Record<string, string> = {
  a: "あかさたなはまやらわがざだばぱゃぁゎ",
  i: "いきしちにひみりぎじぢびぴぃ",
  u: "うくすつぬふむゆるぐずづぶぷゅぅゔ",
  e: "えけせてねへめれげぜでべぺぇ",
  o: "おこそとのほもよろをごぞどぼぽょぉ",
};
const KANA_OF: Record<string, string> = { a: "あ", i: "い", u: "う", e: "え", o: "お" };
const CONSONANTS: Record<string, string> = {
  k: "かきくけこ", s: "さすせそ", sh: "し", t: "たてと", ch: "ち", ts: "つ", n: "なにぬねの", h: "はひへほ", f: "ふ",
  m: "まみむめも", y: "やゆよ", r: "らりるれろ", w: "わ", g: "がぎぐげご", z: "ざずぜぞづ", j: "じぢ", d: "だでど",
  b: "ばびぶべぼ", v: "ゔ", p: "ぱぴぷぺぽ",
};
const WITH_Y = ["k", "g", "n", "h", "b", "p", "m", "r", "d", "t", "f"];

const vowelOf = (c: string) => Object.keys(ROWS).find((v) => ROWS[v].includes(c));

function hiragana(text: string): string {
  return text.replace(/[ァ-ヴ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** The morae of a text in kana; everything else is left out. ー stays where it draws out a vowel. */
export function morae(kana: string): string[] {
  const out: string[] = [];
  for (const c of hiragana(kana)) {
    const last = out[out.length - 1];
    if (c === "ー") {
      if (last && (last === "ー" || vowelOf(last.slice(-1)))) out.push(c);
    } else if (SMALL.includes(c) && last && !(SMALL + "っんー").includes(last.slice(-1))) {
      out[out.length - 1] += c;
    } else if (vowelOf(c) || c === "っ" || c === "ん") {
      out.push(c);
    }
  }
  return out;
}

/** The sounds of one mora by the names of the model, the vowel last. */
export function phones(mora: string): string[] {
  if (mora === "っ") return ["cl"];
  if (mora === "ん") return ["N"];
  const vowel = vowelOf(mora.slice(-1))!;
  let first = Object.keys(CONSONANTS).find((c) => CONSONANTS[c].includes(mora[0]));
  if (mora.length > 1) {
    if (mora[0] === "う") first = "w";
    if (first && "ゃゅょ".includes(mora.slice(-1)) && WITH_Y.includes(first)) first += "y";
  }
  return first ? [first, vowel] : [vowel];
}

/** Drawn-out marks as the vowel they draw out, which is how they sound. */
function sounded(line: string[]): string[] {
  let vowel = "";
  return line.map((m) => {
    if (m === "ー") return vowel;
    vowel = KANA_OF[vowelOf(m.slice(-1)) ?? ""] ?? "";
    return m;
  });
}

/**
 * When the vowel of every mora begins, in seconds, and how sure the model is of having heard it there
 * (0 to 1). `sung`: per step, whether there is singing. Every sound is heard once or longer, in the order
 * of the lyrics, with anything but a sound between them.
 */
export function placeMorae(heard: Heard, line: string[], sung?: boolean[]): { begins: number[]; sure: number[] } {
  const width = heard.names.length;
  const steps = Math.floor(heard.likely.length / width);
  const index = (name: string) => {
    const k = heard.names.indexOf(name);
    if (k < 0) throw new Error(`音素のモデルに ${name} の音がありません`);
    return k;
  };
  const sounds = line.flatMap((m, k) => phones(m).map((p) => ({ at: index(p), mora: k })));
  const count = sounds.length;
  // The same sound twice needs something between.
  const twice = sounds.map((s, i) => i > 0 && s.at === sounds[i - 1].at);
  if (count + twice.filter(Boolean).length > steps) throw new Error(TOO_SHORT);
  const quiets = QUIET.map((q) => heard.names.indexOf(q)).filter((k) => k >= 0);

  // State 2k + 1 is sound k; 2k is what comes before it.
  const states = 2 * count + 1;
  let best = new Float64Array(states).fill(-Infinity);
  const came = new Uint8Array(steps * states);
  const add = (to: Float64Array, t: number) => {
    const row = t * width;
    let p = 0;
    for (const q of quiets) p += Math.exp(heard.likely[row + q]);
    const quiet = Math.log(p + 1e-300);
    const cost = sung && !sung[t] ? NOT_SUNG : 0;
    for (let s = 0; s < states; s++) to[s] += s % 2 ? heard.likely[row + sounds[s >> 1].at] + cost : quiet;
  };
  best[0] = best[1] = 0;
  add(best, 0);
  for (let t = 1; t < steps; t++) {
    const next = new Float64Array(states);
    for (let s = 0; s < states; s++) {
      let top = best[s];
      let from = 0;
      if (s >= 1 && best[s - 1] > top) [top, from] = [best[s - 1], 1];
      if (s >= 3 && s % 2 && !twice[s >> 1] && best[s - 2] > top) [top, from] = [best[s - 2], 2];
      next[s] = top;
      came[t * states + s] = from;
    }
    add(next, t);
    best = next;
  }
  const first = new Int32Array(count).fill(-1);
  const clearest = new Float64Array(count).fill(-Infinity);
  let s = best[states - 1] > best[states - 2] ? states - 1 : states - 2;
  for (let t = steps - 1; t >= 0; t--) {
    if (s % 2) {
      const k = s >> 1;
      first[k] = t;
      clearest[k] = Math.max(clearest[k], heard.likely[t * width + sounds[k].at]);
    }
    s -= came[t * states + s];
  }
  const begins: number[] = [];
  const sure: number[] = [];
  sounds.forEach(({ mora }, k) => {
    begins[mora] = first[k] * heard.stepSec;
    sure[mora] = Math.exp(clearest[k]);
  });
  return { begins, sure };
}

/** The starts moved as little as it takes to be CLOSEST_SEC from each other, and from the end. */
export function keepApart(starts: number[], end: number): number[] {
  const room = (starts.length - 1) * CLOSEST_SEC;
  if (room + CLOSEST_SEC > end) throw new Error(TOO_SHORT);
  const groups: [number, number][] = []; // mean and size of those that are pushed together
  starts.forEach((t, i) => {
    groups.push([t - i * CLOSEST_SEC, 1]);
    while (groups.length > 1 && groups[groups.length - 2][0] > groups[groups.length - 1][0]) {
      const [b, m] = groups.pop()!;
      const [a, n] = groups.pop()!;
      groups.push([(a * n + b * m) / (n + m), n + m]);
    }
  });
  return groups
    .flatMap(([mean, size]) => new Array<number>(size).fill(mean))
    .map((t, i) => Math.max(0, Math.min(end - CLOSEST_SEC - room, t)) + i * CLOSEST_SEC);
}

/** When each syllable ends: at the next one, or where the voice goes away before a rest. */
export function syllableEnds(starts: number[], contour: (number | null)[], level: ArrayLike<number>, hop: number): number[] {
  const n = contour.length;
  return starts.map((s, k) => {
    const after = starts[k + 1] ?? n * hop;
    const from = Math.round(s / hop);
    const to = Math.min(Math.round(after / hop), n);
    let last = -1;
    for (let i = from; i < to; i++) {
      if (contour[i] === null || level[i] <= SOUNDING_DB) continue;
      // What is heard after a longer silence is no longer this syllable.
      if (last >= 0 ? (i - last) * hop > 0.2 : (i - from) * hop > LATEST_VOICE_SEC) break;
      last = i;
    }
    if (last < 0) return Math.min(after, s + VOICELESS_SEC);
    const end = last + 1;
    return (to - end) * hop < LONGEST_JOIN && k + 1 < starts.length ? after : Math.min(n * hop, Math.max(end * hop, s + CLOSEST_SEC));
  });
}

/**
 * The notes of a singing with its lyrics. `contour` is free of the recording's tuning offset. A syllable
 * that goes on on another pitch gets further notes with the lyric ー.
 */
export function draftNotes(
  contour: (number | null)[],
  level: Float64Array,
  hop: number,
  lyrics: Lyrics,
  heard: Heard,
  below: number,
): { notes: SongNote[]; lines: LyricLine[]; doubts: { note: number; why: "time" | "pitch" }[]; singing: boolean[] } {
  const lines = lyrics.kana.map(morae);
  const bad = lines.findIndex((l) => !l.length);
  if (bad >= 0) throw new Error(`歌詞の ${bad + 1} 行目に、かなで読める所がありません: ${lyrics.text[bad]}`);
  if (!lines.length) throw new Error("歌詞がありません");
  const size = contour.length;

  // Where the words are.
  const singing = keptSinging(contour, level, hop, below);
  const steps = Math.floor(heard.likely.length / heard.names.length);
  const sung = Array.from({ length: steps }, (_, t) => singing[Math.min(size - 1, Math.round((t * heard.stepSec) / hop))]);
  const { begins, sure } = placeMorae(heard, lines.flatMap(sounded), sung);
  const doubtful = sure.map((p) => p < UNSURE);
  let k = 0;
  for (const line of lines) {
    for (let i = k + 1; i < k + line.length; i++) {
      if (begins[i] - begins[i - 1] > LONG_SEC) doubtful[i - 1] = doubtful[i] = true;
    }
    k += line.length;
  }
  // Where words are placed there is singing, however quiet it is.
  for (let a = 0; a < size; a++) {
    if (singing[a]) continue;
    let b = a;
    while (b < size && !singing[b]) b++;
    if (begins.some((t) => t >= a * hop && t < b * hop)) singing.fill(true, a, b);
    a = b;
  }
  const flat = contour.map((m, i) => (singing[i] ? m : null));
  const loud = level.map((x, i) => (singing[i] ? x : -90));

  const syllables: { text: string; line: number; start: number; doubt: boolean }[] = [];
  const drawn: number[] = []; // no syllable, but the pitch is as likely to change there as at one
  k = 0;
  lines.forEach((line, i) => {
    for (const mora of line) {
      const last = syllables[syllables.length - 1];
      if (last && (mora === "っ" || mora === "ー")) {
        last.text = last.text.replace(/ー+$/, "") + mora;
        if (mora === "ー") drawn.push(begins[k]);
      } else {
        syllables.push({ text: mora, line: i, start: begins[k], doubt: doubtful[k] });
      }
      k++;
    }
  });
  const starts = keepApart(syllables.map((s) => s.start), size * hop);
  syllables.forEach((s, i) => {
    s.doubt ||= Math.abs(starts[i] - s.start) > heard.stepSec;
    s.start = starts[i];
  });

  const ends = syllableEnds(starts, flat, loud, hop);
  const path = semitoneSteps(flat, [...starts, ...drawn].map((t) => Math.round(t / hop)), hop);
  const notes: SongNote[] = [];
  const doubts: { note: number; why: "time" | "pitch" }[] = [];
  const spans: LyricLine[] = lyrics.text.map((text) => ({ start: Infinity, end: 0, text }));
  const ms = (t: number) => Math.round(t * 1000) / 1000;
  syllables.forEach((s, i) => {
    const from = Math.min(size - 1, Math.round(s.start / hop));
    const to = Math.max(from + 1, Math.min(size, Math.round(ends[i] / hop)));
    const pieces = piecesOf(path, from, to, hop, true);
    pieces.forEach((p, j) => {
      if (j === 0 && s.doubt) doubts.push({ note: notes.length, why: "time" });
      if (isUnsure(flat, p)) doubts.push({ note: notes.length, why: "pitch" });
      notes.push({
        start: ms(j === 0 ? s.start : p.from * hop),
        end: ms(j + 1 === pieces.length ? ends[i] : p.to * hop),
        midi: p.midi,
        lyric: j === 0 ? s.text : "ー",
      });
    });
    const span = spans[s.line];
    span.start = Math.min(span.start, ms(s.start));
    span.end = Math.max(span.end, ms(ends[i]));
  });
  // A line of nothing but っ or ー goes with the syllable before it, and has no time of its own.
  return { notes, lines: spans.filter((l) => l.end > l.start), doubts, singing };
}
