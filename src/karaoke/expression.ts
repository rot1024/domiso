import type { Song, SongNote } from "./song";

// How the singer of a song treats its notes, as told by the sung pitch. It is found anew from the contour whenever it is
// needed, so that it follows the notes as they are corrected. Only what was set by hand is kept with a note.

export const KINDS = ["scoop", "fall", "lift", "vibrato", "turn"] as const;
export type Kind = (typeof KINDS)[number];

export interface Expression {
  kind: Kind;
  /** How far from the note it starts, ends or swings (to either side, for vibrato). Below the note it is negative for a turn only. */
  cents?: number;
  /** How long it takes, in song seconds. */
  sec?: number;
  /** When it begins, in seconds from the beginning of the note. */
  from?: number;
  /** Swings per second, of a vibrato. */
  hz?: number;
}

export const LABELS: Record<Kind, string> = { scoop: "しゃくり", fall: "フォール", lift: "語尾上げ", vibrato: "ビブラート", turn: "こぶし" };
/** Little pictures, 10 wide and 8 high. */
export const SHAPES: Record<Kind, string> = {
  scoop: "M0 8C5 8 5 1 10 1",
  fall: "M0 1C5 1 5 8 10 8",
  lift: "M0 7H4L9 1M5 1H9V5",
  vibrato: "M0 4Q1.25 -1 2.5 4T5 4T7.5 4T10 4",
  turn: "M0 6H3L5 0L7 6H10",
};
/** Those at the end of a note; the others are drawn where they begin. */
export const atEnd = (kind: Kind) => kind === "fall" || kind === "lift";

export function describe(e: Expression): string {
  const { kind, cents, sec, hz } = e;
  const size = cents === undefined ? "" : kind === "vibrato" ? `±${cents}¢` : kind === "turn" ? `${cents > 0 ? "+" : "−"}${Math.abs(cents)}¢` : `${cents}¢`;
  return [LABELS[kind], size, hz === undefined ? "" : `${hz.toFixed(1)}回/秒`, sec === undefined ? "" : `${sec.toFixed(2)}秒`].filter(Boolean).join(" ");
}

interface Limits {
  /** The least a scoop after a rest or within a line, a fall or a lift, and a turn up or down goes, in semitones. */
  scoop: number;
  dip: number;
  end: number;
  /**
   * How long, in seconds, a scoop or a turn must be off the note, and a fall or a lift as far as `end`. Consonants and the end of the
   * voice bend the pitch, too, but too shortly to be heard: by ear, 0.11 is a scoop and 0.08 is none.
   */
  off: number;
  up: number;
  down: number;
  /** The least swing of a vibrato to either side, and how many half swings it takes. */
  swing: number;
  swings: number;
  /** ...and how long it goes on, in seconds. */
  swinging: number;
}
const SURE: Limits = { scoop: 0.7, dip: 0.9, end: 1, off: 0.1, up: 0.7, down: 1, swing: 0.3, swings: 5, swinging: 0.4 };
/** What may pass for one next to a clear one, when two voices are compared. */
const FAINT: Limits = { scoop: 0.5, dip: 0.65, end: 0.7, off: 0.07, up: 0.5, down: 0.7, swing: 0.2, swings: 4, swinging: 0.3 };
/** What is enough to measure what someone says is there. */
const TOLD: Limits = { scoop: 0.3, dip: 0.35, end: 0.35, off: 0, up: 0.35, down: 0.35, swing: 0.1, swings: 3, swinging: 0 };

/** This near, the voice is on the note, in semitones. */
const ON = 0.35;
/** A scoop, a fall or a lift takes this long, in seconds. */
const WAY = [0.04, 0.4];
/** ...and may lie this far outside of the note, as notes are set to syllables or beats. */
const OUTSIDE = 0.25;
/** A voice that has been on the note must dip this soon, in seconds, for it to be a scoop and not a wobble. */
const SOON = 0.18;
/** Further than this it is another note, or the detector was an octave off. */
const FURTHEST = 5;
/** A voice does not glide faster than this, in semitones per second; the detector jumps. */
const FASTEST = 120;
/** A rest at least this long sets a beginning or an end apart. */
const REST = 0.08;
/** After a leap up, a voice this near (semitones) has landed, and has stayed below the note if it takes this long to get there. */
const NEAR = 2;
const STAY = 0.1;
/** This many frames without voice are a pause. */
const PAUSE = 3;
/** A turn is this long. */
const TURN = [0.07, 0.2];
/** Half a swing of a vibrato is this long: 4 to 8.5 swings per second. */
const HALF = [0.058, 0.125];

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const cents = (semis: number) => Math.round(semis * 100);
const seconds = (t: number) => Math.round(t * 100) / 100;

interface Around {
  /** The whole note, in semitones from it; NaN where there is no voice. */
  whole: number[];
  /** Frames of `whole` before the note began: the voice coming in early, after a rest. */
  lead: number;
  /** From the beginning of the note to where the voice stops, if that is not for the next note. */
  tail: number[] | null;
}

/** Whether the voice pauses between two times. Without that, notes set apart are still sung in one go. */
function pauses({ contour, hop }: Song, from: number, to: number): boolean {
  let silent = 0;
  for (let k = Math.round(from / hop); k < Math.round(to / hop) && silent < PAUSE; k++) silent = (contour[k] ?? null) === null ? silent + 1 : 0;
  return silent >= PAUSE;
}
/** Whether a note stands apart from the one before. */
const apart = (song: Song, i: number) => {
  const [a, b] = [song.notes[i - 1], song.notes[i]];
  return !a || !b || (b.start - a.end >= REST && pauses(song, a.end, b.start));
};

function around(song: Song, i: number): Around {
  const { contour, hop, notes, offsetCents } = song;
  const n = notes[i];
  const at = (k: number) => (contour[k] === null || contour[k] === undefined ? NaN : contour[k]! - offsetCents / 100 - n.midi);
  const [a, b] = [Math.round(n.start / hop), Math.min(contour.length, Math.round(n.end / hop))];
  const [before, after] = [notes[i - 1]?.end ?? -Infinity, notes[i + 1]?.start ?? Infinity];
  const far = Math.round(OUTSIDE / hop);
  let from = a;
  if (apart(song, i)) while (from > a - far && (from - 1) * hop > before && !Number.isNaN(at(from - 1))) from--;
  let to = b;
  if (apart(song, i + 1)) while (to < b + far && (to + 1) * hop < after && !Number.isNaN(at(to))) to++;
  const all: number[] = [];
  for (let k = from; k < to; k++) all.push(at(k));
  const whole = all.slice(0, b - from);
  while (all.length && Number.isNaN(all[all.length - 1])) all.pop();
  // Whether the voice breaks off, and does not go on to the next note.
  const stops = apart(song, i + 1) || all.length + 2 <= b - from;
  return { whole, lead: a - from, tail: stops ? all.slice(a - from) : null };
}

/** Whether the voice may have gone this way, and the detector did not jump. */
const glides = (x: number[], hop: number) => x.every((v, i) => !i || Math.abs(v - x[i - 1]) <= FASTEST * hop);

/** Whether the voice is on the note from here on for a moment. */
const arrives = (x: number[], i: number) => i + 4 <= x.length && x.slice(i, i + 4).every((v) => Math.abs(v) < ON + 0.05);

/**
 * Coming up to the note from below: where the voice comes in, or out of a dip. On the way up from a lower note (`step` semitones,
 * null if the voice came in anew) it must go below that one, too, unless it had been on this one already. After a leap up, it
 * is one if the voice lands a little below the note and stays there for a moment.
 */
function scoop({ whole, lead }: Around, hop: number, limits: Limits, step: number | null): Expression | null {
  const leap = step !== null && step > NEAR + 0.5;
  const first = whole.findIndex((v) => v > (leap ? -NEAR : -Infinity));
  const until = Math.min(whole.length, lead + Math.round(0.3 / hop));
  if (first < 0) return null;
  let low = first;
  for (let k = first; k < until && !Number.isNaN(whole[k]); k++) if (whole[k] < whole[low]) low = k;
  const reached = whole.findIndex((_, k) => k > low && arrives(whole, k));
  if (reached < 0) return null;
  const deep = median(whole.slice(Math.max(first, low - 1), low + 2));
  const there = whole.slice(Math.max(first, lead), low).some((v) => v > -ON);
  const least = step === null && !there ? limits.scoop : limits.dip + (there || leap ? 0 : Math.max(0, step ?? 0));
  const begin = (step === null || leap) && !there ? first : low;
  const time = (reached - begin) * hop;
  if (leap && !there && time < STAY) return null;
  // Where the voice went below the note.
  let off = low;
  while (off > first && whole[off - 1] < -ON) off--;
  if (there && (off - Math.max(first, lead)) * hop > SOON) return null;
  if (whole.slice(off, reached).filter((v) => v < -ON).length * hop < limits.off - 1e-9) return null;
  if (deep > -least || deep < -FURTHEST || (reached - low) * hop < WAY[0] - 1e-9 || time > WAY[1] || !glides(whole.slice(low, reached + 1), hop)) return null;
  return { kind: "scoop", cents: cents(-deep), from: seconds((begin - lead) * hop), sec: seconds(time) };
}

/** Leaving the note downwards or upwards where the voice stops. */
function ending(tail: number[], hop: number, limits: Limits): Expression | null {
  const back = [...tail].reverse();
  const left = back.findIndex((_, k) => arrives(back, k));
  const way = back.slice(0, left + 1);
  const far = median(back.slice(0, 3));
  if (left * hop < WAY[0] - 1e-9 || left * hop > WAY[1] || Math.abs(far) < limits.end || Math.abs(far) > FURTHEST) return null;
  if (way.filter((v) => Math.abs(v) >= limits.end).length * hop < limits.off - 1e-9) return null;
  // All of it on one side of the note, or it is a wobble.
  if (way.some((v) => Number.isNaN(v) || v * far < -ON * Math.abs(far)) || !glides(way, hop)) return null;
  return { kind: far < 0 ? "fall" : "lift", cents: cents(Math.abs(far)), sec: seconds(left * hop) };
}

/** Where the sung pitch swings evenly to both sides. */
function vibrato(whole: number[], hop: number, limits: Limits): Expression | null {
  const half = Math.round(0.09 / hop);
  const mean = (i: number, r: number) => {
    const w = Math.min(r, i, whole.length - 1 - i);
    let sum = 0;
    for (let k = i - w; k <= i + w; k++) sum += whole[k];
    return sum / (2 * w + 1); // NaN next to a place without voice
  };
  const swing = whole.map((_, i) => mean(i, 1) - mean(i, half));
  // The furthest point between each two crossings of the middle.
  const peaks: { i: number; v: number }[] = [];
  swing.forEach((v, i) => {
    const last = peaks[peaks.length - 1];
    if (Number.isNaN(v)) return void (last && !Number.isNaN(last.v) && peaks.push({ i, v: NaN }));
    if (last && v * last.v > 0) {
      if (Math.abs(v) > Math.abs(last.v)) Object.assign(last, { i, v });
    } else if (v !== 0) peaks.push({ i, v });
  });
  let best: typeof peaks = [];
  let run: typeof peaks = [];
  for (const p of peaks) {
    const last = run[run.length - 1];
    const size = Math.abs(p.v);
    const time = last ? (p.i - last.i) * hop : 0;
    const even = last && time >= HALF[0] && time <= HALF[1] && size < 2.2 * Math.abs(last.v) && size > Math.abs(last.v) / 2.2;
    if (!(size >= limits.swing * 0.8 && size <= 2)) run = [];
    else run = even ? [...run, p] : [p];
    if (run.length > best.length) best = run;
  }
  if (best.length < limits.swings) return null;
  const size = best.reduce((s, p) => s + Math.abs(p.v), 0) / best.length;
  const span = (best[best.length - 1].i - best[0].i) * hop;
  if (size < limits.swing || span < limits.swinging) return null;
  return { kind: "vibrato", cents: cents(size), hz: Math.round(((best.length - 1) / 2 / span) * 10) / 10, from: seconds(best[0].i * hop), sec: seconds(span) };
}

/** A quick move away from the note and back. */
function turn(whole: number[], hop: number, limits: Limits): Expression | null {
  const edge = Math.round(0.06 / hop);
  let best: Expression | null = null;
  for (let i = edge; i < whole.length - edge; i++) {
    const side = Math.sign(whole[i]);
    if (!(Math.abs(whole[i]) >= ON)) continue;
    let to = i;
    while (to < whole.length && whole[to] * side >= ON) to++;
    const time = (to - i) * hop;
    const part = whole.slice(i - edge, to + edge);
    const peak = Math.max(...whole.slice(i, to).map(Math.abs));
    const settled = (x: number[]) => Math.abs(median(x)) < ON + 0.05;
    if (
      peak >= (side > 0 ? limits.up : limits.down) && peak <= FURTHEST && time >= Math.max(TURN[0], limits.off) - 1e-9 && time <= TURN[1] + 1e-9 && to + edge <= whole.length &&
      part.every((v) => !Number.isNaN(v)) && glides(part, hop) && settled(whole.slice(i - edge, i)) && settled(whole.slice(to, to + edge)) &&
      peak * 100 > Math.abs(best?.cents ?? 0)
    ) {
      best = { kind: "turn", cents: cents(peak * side), from: seconds(i * hop), sec: seconds(time) };
    }
    i = to;
  }
  return best;
}

function find(song: Song, i: number, limits: Limits): Expression[] {
  const { hop, notes } = song;
  const n = notes[i];
  const near = around(song, i);
  const { lead, tail } = near;
  const before = notes[i - 1];
  const breath = Math.round(0.04 / hop);
  const at = Math.round(n.start / hop);
  const silent = near.whole.findIndex((v) => !Number.isNaN(v)) >= breath || song.contour.slice(Math.max(0, at - breath), at).every((m) => m === null);
  const into = scoop(near, hop, limits, before && !apart(song, i) && !silent ? n.midi - before.midi : null);
  const away = tail && ending(tail, hop, limits);
  const out = into ? [into] : [];
  // What is left between the two, so that nothing counts twice.
  const from = lead + (into ? Math.round((into.from! + into.sec!) / hop) : 0);
  const middle = near.whole.slice(from, away ? Math.max(from, lead + tail!.length - Math.round(away.sec! / hop)) : undefined);
  const later = (e: Expression) => ({ ...e, from: seconds(e.from! + (from - lead) * hop) });
  const swing = vibrato(middle, hop, limits);
  const quick = turn(middle, hop, limits);
  if (swing) out.push(later(swing));
  // A swing of a vibrato is no turn.
  if (quick && !(swing && quick.from! + quick.sec! > swing.from! - 0.1 && quick.from! < swing.from! + swing.sec! + 0.1)) out.push(later(quick));
  if (away) out.push(away);
  return out;
}

/** What someone says is there, with what can be measured of it. */
function told(song: Song, i: number, kinds: Kind[]): Expression[] {
  const [sure, faint] = [find(song, i, SURE), find(song, i, TOLD)];
  const of = (kind: Kind) => (e: Expression) => e.kind === kind;
  return KINDS.filter((k) => kinds.includes(k)).map((kind) => sure.find(of(kind)) ?? faint.find(of(kind)) ?? { kind });
}

/** Whether a note is sung with something like it, if less clearly than what is marked. */
export const faintlyAt = (song: Song, i: number, kind: Kind) => find(song, i, FAINT).some((e) => e.kind === kind);

/** What was found last in a recording. */
interface Found {
  notes: SongNote[];
  all: Expression[][];
  /** By what it depends on. */
  each: Map<string, Expression[]>;
}
const found = new WeakMap<Song["contour"], Found>();

/** What each note is sung with: as set by hand, or else as found in the recording. */
export function expressionsOf(song: Song): Expression[][] {
  const { notes, contour, hop, offsetCents } = song;
  const last = found.get(contour);
  if (last?.notes === notes) return last.all;
  const now = new Map<string, Expression[]>();
  const all = notes.map((n, i) => {
    const key = [n.expr ? `=${n.expr.join("+")}` : "found", n.start, n.end, n.midi, notes[i - 1]?.midi, notes[i - 1]?.end, notes[i + 1]?.start, hop, offsetCents].join();
    // While one note is dragged the others stay as they are.
    const made = last?.each.get(key) ?? (n.expr ? told(song, i, n.expr) : find(song, i, SURE));
    now.set(key, made);
    return made;
  });
  found.set(contour, { notes, all, each: now });
  return all;
}

/** One that was set by hand and could not be measured. */
const USUAL = { cents: 150, sec: 0.15 };
/** How far below the note it is come up to, and how long after the note's beginning that has arrived, in song seconds. */
export function scoopOf(es: Expression[]): { cents: number; lands: number } | undefined {
  const e = es.find((x) => x.kind === "scoop");
  return e && { cents: e.cents ?? USUAL.cents, lands: Math.max(0, (e.from ?? 0) + (e.sec ?? USUAL.sec)) };
}
