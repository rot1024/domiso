import { keyAt, songKeys } from "../karaoke/key";
import { segment, type Phrase } from "../karaoke/phrases";
import type { Song, SongNote } from "../karaoke/song";
import { moveName, noteStates } from "../progress/abilities";
import { measurable, type Mark, type Run } from "../progress/marks";
import { askedOf, canJudge, chordOf, isRight, type Note } from "./melody";

/** Ways of singing the same phrase; each changes one thing. */
export type Way = "base" | "slow" | "la" | "low" | "first" | "hear";
/** What is asked of the hardest move in it alone. */
export type Alone = "pair" | "quiz";

export const WAYS: Record<Way | Alone, { label: string; ask: string }> = {
  base: { label: "ふつうに歌う", ask: "歌詞で、ふつうに歌う" },
  slow: { label: "ゆっくり", ask: "0.7倍の速さで歌う" },
  la: { label: "「ら」で", ask: "歌詞の代わりに「ら」で歌う" },
  low: { label: "低いキーで", ask: "短3度（鍵盤3つ分）低く歌う" },
  first: { label: "最初の音を聴いてから", ask: "最初の1音を聴いてから歌う" },
  hear: { label: "お手本を聴いてから", ask: "ピアノのお手本を聴いてから歌う" },
  pair: { label: "難しい2音だけ", ask: "2つの音だけを、聴いてから歌う" },
  quiz: { label: "聴き分け", ask: "2回の音の動きが、同じか違うかを答える" },
};

export const SLOW = 0.7;
export const LOWER = -3;
export const PAIRS = 3;
export const QUESTIONS = 6;

/**
 * The order of the ways. Singing it again and again helps by itself, so the usual way comes before and after the others;
 * hearing the melody comes last, as it cannot be unheard.
 */
export function waysInOrder(rand = Math.random): Way[] {
  const mixed: Way[] = (["slow", "la", "low"] as const).map((way) => ({ way, at: rand() })).sort((a, b) => a.at - b.at).map((x) => x.way);
  return ["base", ...mixed, "base", "first", "hear"];
}

export interface Hard {
  phrase: Phrase;
  words: string;
  notes: Note[];
  chord: number[];
}

/** A phrase by itself, in the singer's octave, with the chord of its key. */
export function phraseOf(song: Song, phrase: Phrase, octave: number): Hard {
  const own = song.notes.slice(phrase.first, phrase.last + 1);
  const { tonic, mode } = keyAt(songKeys(song), phrase.start);
  const notes = own.map((n) => ({ start: n.start - own[0].start, end: n.end - own[0].start, midi: n.midi + 12 * octave }));
  const low = Math.min(...notes.map((n) => n.midi));
  // The nearest tonic to the lowest note of the phrase.
  const base = low + ((((tonic - low) % 12) + 18) % 12) - 6;
  const words = own.map((n) => n.lyric ?? "").join("").replace(/ー+/g, "ー");
  const line = song.lyrics?.filter((l) => l.end > phrase.start + 0.05 && l.start < phrase.end - 0.05).map((l) => l.text).join(" ");
  return { phrase, words: line || words, notes, chord: chordOf(base, mode === "minor") };
}

const least = 3;
/** The phrases that can be looked into, each with the share of its notes that went well lately (null: not sung). */
export function phrasesOf(notes: SongNote[], runs: Run[]): { phrase: Phrase; ok: number | null }[] {
  const states = noteStates(notes, runs);
  return segment(notes).phrases.flatMap((phrase) => {
    const own = notes.map((n, i) => ({ n, s: states[i] })).slice(phrase.first, phrase.last + 1).filter((x) => measurable(x.n));
    if (own.length < least) return [];
    const sung = own.filter((x) => x.s !== null);
    return [{ phrase, ok: sung.length >= own.length / 2 ? sung.filter((x) => x.s === "ok").length / sung.length : null }];
  });
}

export const worstOf = <T extends { ok: number | null }>(ps: T[]): T | undefined => ps.filter((p) => p.ok !== null).sort((a, b) => a.ok! - b.ok!)[0];

export const slowed = (notes: Note[]): Note[] => notes.map((n) => ({ ...n, start: n.start / SLOW, end: n.end / SLOW }));
export const moved = (notes: Note[], by: number): Note[] => notes.map((n) => ({ ...n, midi: n.midi + by }));

/** The move missed most, singing it the usual way; else the largest. Null if the melody does not move. */
export function hardestMove(notes: Note[], base: Mark[][]): [number, number] | null {
  const moves = notes.slice(1).map((n, i) => ({ from: notes[i].midi, to: n.midi, judged: canJudge(n), missed: 0 })).filter((m) => m.from !== m.to);
  for (const m of moves) {
    if (m.judged) for (const marks of base) {
      const same = marks.filter((x) => x.midi === Math.round(m.to) && x.step === Math.round(m.to - m.from));
      // Not sung at all, it was missed as well.
      m.missed += same.length ? same.filter((x) => !isRight(x)).length / same.length : 1;
    }
  }
  const [worst] = moves.sort((a, b) => b.missed - a.missed || Math.abs(b.to - b.from) - Math.abs(a.to - a.from));
  return worst ? [worst.from, worst.to] : null;
}

export const pairOf = ([a, b]: [number, number]): Note[] => [
  { midi: a, start: 0, end: 0.7 },
  { midi: b, start: 0.7, end: 1.6 },
];

/** What one trial came to. */
export interface Trial {
  of: Way | Alone | "test";
  /** Where the phrase starts in the song, in seconds. */
  from?: number;
  /** The move asked for alone, in semitones. */
  step?: number;
  /** Notes or questions asked, and those right. */
  asked: number;
  right: number;
}

export const trialOf = (of: Trial["of"], notes: Note[], marks: Mark[], more: Partial<Trial> = {}): Trial => ({ of, asked: askedOf(notes), right: marks.filter(isRight).length, ...more });

const KEPT_DAYS = 30;
/** The trials of a phrase, together with those of the last weeks: one time alone tells little. */
export const trialsOf = (runs: Run[], songKey: string, from: number, now = Date.now()): Trial[] =>
  runs.flatMap((r) => (r.kind === "cause" && r.songKey === songKey && r.trial?.from !== undefined && Math.abs(r.trial.from - from) < 0.05 && Date.parse(r.at) > now - KEPT_DAYS * 86400_000 ? [r.trial] : []));

export interface Verdict {
  rates: { of: Way | Alone; rate: number }[];
  /** How many times it was looked into. */
  times: number;
  found: { text: string; advice: string; step?: number }[];
}

/** From here on, a phrase goes well. */
const FINE = 0.85;
/** As much better it must go, and by this many notes, to count as better. */
const BETTER = 0.2;
const NOTES = 2;

const FOUND: Partial<Record<Way, { text: string; advice: string }>> = {
  slow: { text: "ゆっくりなら歌えます。音の移動や息の準備が、速さに追いついていない疑いがあります。", advice: "0.7倍から始めて、歌えたら少しずつ速くする" },
  la: { text: "「ら」なら歌えます。歌詞の発音か、歌詞と音の結びつきに引っかかっている疑いがあります。", advice: "「ら」で歌えるようにしてから、歌詞を1行ずつ戻す" },
  low: { text: "低いキーなら歌えます。音の高さ（音域や声の出し方）が原因の疑いがあります。", advice: "無理に繰り返さず、レッスンで声の出し方を見てもらう" },
  first: { text: "最初の音がわかれば歌えます。歌い出しの音を思い浮かべられていない疑いがあります。", advice: "歌う前に、最初の音を頭の中で鳴らす" },
  hear: { text: "聴いた直後なら歌えます。旋律をまだ覚えきれていない疑いがあります。", advice: "歌う前に、お手本を何度か聴いて覚える" },
};

/** What the trials point to. They raise a suspicion and prove nothing. Null without the usual way to compare with. */
export function verdict(trials: Trial[]): Verdict | null {
  // Which move is the hardest may have changed: only what was asked of the latest one counts.
  const step = trials.filter((t) => t.of === "pair").at(-1)?.step;
  const sum = (of: Trial["of"]) => {
    const own = trials.filter((t) => t.of === of && (t.step === undefined || t.step === step));
    const asked = own.reduce((n, t) => n + t.asked, 0);
    return asked ? { asked, rate: own.reduce((n, t) => n + t.right, 0) / asked, times: own.length } : null;
  };
  const base = sum("base");
  if (!base) return null;
  const rates = (Object.keys(WAYS) as (Way | Alone)[]).flatMap((of) => {
    const s = sum(of);
    return s ? [{ of, rate: s.rate }] : [];
  });
  const times = Math.ceil(base.times / 2);
  const found: Verdict["found"] = [];
  const done = () => ({ rates, times, found });
  if (base.rate >= FINE) {
    found.push({ text: "伴奏なしでは、ふつうに歌えています。曲の中で外すのは、伴奏や前後のつながりの影響かもしれません。", advice: "このフレーズの少し前から、伴奏と合わせてくり返す" });
    return done();
  }
  const [pair, quiz] = [sum("pair"), sum("quiz")];
  const better = (Object.keys(FOUND) as Way[]).flatMap((of) => {
    const s = sum(of);
    return s && s.rate - base.rate >= BETTER && (s.rate - base.rate) * s.asked >= NOTES ? [{ of, by: s.rate - base.rate }] : [];
  });
  // With the melody just heard, its first note is known, too.
  for (const { of } of better.sort((a, b) => b.by - a.by)) if (of !== "hear" || !better.some((b) => b.of === "first")) found.push(FOUND[of]!);
  const name = step ? moveName(step) : null;
  const move = name ? `「${name}」` : "難しい2音";
  if (quiz && quiz.rate < 0.8) found.push({ text: `${move}を、半音ずれた動きと聴き分けきれていません。音の幅を聴き取るところに原因がある疑いがあります。`, advice: "歌う前に、2つの音を聴き比べる" });
  if (pair && pair.rate < 0.6) {
    const practisable = step !== undefined && Math.abs(step) <= 7 && Math.abs(step) !== 6;
    found.push({ text: `${move}だけを取り出しても外します。この動きそのものが苦手な疑いがあります。`, advice: "2つの音の練習で、この動きをくり返す", ...(practisable ? { step } : {}) });
  } else if (pair && !found.length) found.push({ text: `${move}だけなら歌えます。前後の旋律とつなげる所に原因がある疑いがあります。`, advice: "2音から始めて、前後に1音ずつ足していく" });
  if (!found.length) found.push({ text: "どの歌い方でも、はっきりした差は出ませんでした。", advice: "日を変えてもう一度調べるか、レッスンで見てもらう" });
  return done();
}
