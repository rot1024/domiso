import { expressionsOf, type Kind } from "./expression";
import type { Doubt, LyricLine, Side, Song, SongNote } from "./song";
import { songKey } from "./take";

// The notes of a song while they are corrected by hand. Every change gives a new sheet, so that it can be undone.

export interface SheetNote extends SongNote {
  /** Index into the sheet's lines; NO_LINE for a note that belongs to none. */
  line: number;
}
export interface Sheet {
  notes: SheetNote[];
  lines: LyricLine[];
  /** The pitch of the voice, where lyrics were placed anew and it was listened to again. */
  contour?: Song["contour"];
}
export type Beats = Song["tempo"];

export const NO_LINE = -1;
export const LOWEST = 24;
export const HIGHEST = 108;
/** The shortest note, in seconds. */
const SHORTEST = 0.04;
/** Notes further apart than this, in seconds, are not taken as one phrase. */
const LONG_REST = 2;
/** Holds the syllable before on a new pitch. */
const HOLD = "ー";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const ms = (t: number) => Math.round(t * 1000) / 1000;
/** A note without a syllable of its own. */
const held = (n: SheetNote) => !n.lyric || n.lyric === HOLD;
/** Notes that follow each other without a rest. */
export const tied = (notes: SheetNote[], i: number) => i >= 0 && i + 1 < notes.length && notes[i + 1].start - notes[i].end < 0.0015;

export function sheetOf(song: Song): Sheet {
  const lines = song.lyrics ?? [];
  // The same way lines find their notes when they are shown (see lineGroups).
  const lineOf = (n: SongNote) => lines.findIndex((l) => n.start >= l.start - 0.05 && n.start < l.end);
  return { lines, notes: song.notes.map((n) => ({ ...n, line: lineOf(n) })) };
}

/** The song with the corrected notes. Lines go as far as their notes do. */
export function songOf(song: Song, { notes, lines, contour }: Sheet): Song {
  const timed = lines.map((l, k) => {
    const own = notes.filter((n) => n.line === k);
    return own.length ? { ...l, start: own[0].start, end: own[own.length - 1].end } : null;
  });
  // A line that has lost all its notes stays where it was, unless another one is sung there by now.
  const free = (l: LyricLine) => timed.every((o) => !o || o.end <= l.start || o.start >= l.end);
  const lyrics = lines.flatMap((l, k) => timed[k] ?? (free(l) ? [l] : [])).sort((a, b) => a.start - b.start);
  return {
    ...song,
    key: songKey(song),
    ...(song.lyrics || lines.length ? { lyrics } : {}),
    ...(contour ? { contour } : {}),
    notes: notes.map(({ line: _, lyric, doubt, expr, harmony, ...n }) => ({
      ...n,
      ...(lyric?.trim() ? { lyric: lyric.trim() } : {}),
      ...(doubt?.length ? { doubt } : {}),
      ...(expr ? { expr } : {}), // also none at all, where what was found is not there
      ...(harmony ? { harmony } : {}),
    })),
  };
}

const change = (s: Sheet, i: number, to: Partial<SheetNote>): Sheet => ({ ...s, notes: s.notes.map((n, k) => (k === i ? { ...n, ...to } : n)) });
const without = (n: SheetNote, why: Doubt) => n.doubt?.filter((d) => d !== why);

/** To the nearest line of the beat grid, if it is close. */
export function snap(t: number, tempo: Beats, reach = 0.06): number {
  if (!tempo || tempo.beats.length < 2) return t;
  const { beats } = tempo;
  let k = 0;
  while (k + 2 < beats.length && beats[k + 1] <= t) k++;
  const step = (beats[k + 1] - beats[k]) / (tempo.division || 4);
  const near = beats[k] + Math.round((t - beats[k]) / step) * step;
  return Math.abs(near - t) <= reach ? near : t;
}

/** What `out` makes, or the same sheet if the note has these times already, so that nothing counts as changed. */
const moved = (s: Sheet, i: number, to: { start?: number; end?: number }, out: () => Sheet): Sheet =>
  (to.start ?? s.notes[i].start) === s.notes[i].start && (to.end ?? s.notes[i].end) === s.notes[i].end ? s : out();

/** Moves where a note begins. A note right before it goes on up to there. */
export function moveStart(s: Sheet, i: number, to: number): Sheet {
  const { notes } = s;
  const joined = tied(notes, i - 1);
  const least = i ? (joined ? notes[i - 1].start + SHORTEST : notes[i - 1].end) : 0;
  const start = ms(clamp(to, least, Math.max(least, notes[i].end - SHORTEST)));
  return moved(s, i, { start }, () => {
    const out = change(s, i, { start, doubt: without(notes[i], "time") });
    return joined ? change(out, i - 1, { end: start }) : out;
  });
}

/** Moves where a note ends. A note right after it begins there. */
export function moveEnd(s: Sheet, i: number, to: number, duration: number): Sheet {
  const { notes } = s;
  const joined = tied(notes, i);
  const most = joined ? notes[i + 1].end - SHORTEST : (notes[i + 1]?.start ?? duration);
  const end = ms(clamp(to, Math.min(most, notes[i].start + SHORTEST), most));
  return moved(s, i, { end }, () => {
    const out = change(s, i, { end, doubt: without(notes[i], "time") });
    return joined ? change(out, i + 1, { start: end }) : out;
  });
}

/** Moves a whole note in time, as far as its neighbours leave room. Those right next to it give way. */
export function moveNote(s: Sheet, i: number, by: number, duration: number): Sheet {
  const { notes } = s;
  const n = notes[i];
  const [before, after] = [tied(notes, i - 1), tied(notes, i)];
  const least = i ? (before ? notes[i - 1].start + SHORTEST : notes[i - 1].end) : 0;
  const most = after ? notes[i + 1].end - SHORTEST : (notes[i + 1]?.start ?? duration);
  const length = n.end - n.start;
  if (most - least < length) return s;
  const start = ms(clamp(n.start + by, least, most - length));
  if (start === n.start) return s;
  const end = ms(start + length);
  let out = change(s, i, { start, end, doubt: without(n, "time") });
  if (before) out = change(out, i - 1, { end: start });
  if (after) out = change(out, i + 1, { start: end });
  return out;
}

export function setMidi(s: Sheet, i: number, to: number): Sheet {
  const midi = clamp(Math.round(to), LOWEST, HIGHEST);
  return midi === s.notes[i].midi ? s : change(s, i, { midi, doubt: without(s.notes[i], "pitch") });
}
export const setLyric = (s: Sheet, i: number, lyric: string): Sheet => change(s, i, { lyric });
export const setLineText = (s: Sheet, line: number, text: string): Sheet => ({ ...s, lines: s.lines.map((l, k) => (k === line ? { ...l, text } : l)) });
export const confirmNote = (s: Sheet, i: number): Sheet => change(s, i, { doubt: undefined });

/** Says that a note is sung in some way, or not. From then on, what is set holds for this note, and not what is found. */
export function toggleExpression(s: Sheet, i: number, song: Song, kind: Kind): Sheet {
  const has = expressionsOf({ ...song, notes: s.notes })[i].map((e) => e.kind);
  return change(s, i, { expr: has.includes(kind) ? has.filter((k) => k !== kind) : [...has, kind] });
}
/** Goes back to what is found in the recording. */
export const findExpressions = (s: Sheet, i: number): Sheet => change(s, i, { expr: undefined });

/** Says that another part is sung above or below a note, or not. */
export function toggleHarmony(s: Sheet, i: number, side: Exclude<Side, "both">): Sheet {
  const other = side === "above" ? "below" : "above";
  const has = s.notes[i].harmony;
  const harmony = !has ? side : has === side ? undefined : has === "both" ? other : "both";
  return change(s, i, { harmony });
}
/** Gives the notes that follow, up to `last`, the same harmony as a note, or none like it. */
export const spreadHarmony = (s: Sheet, i: number, last: number): Sheet =>
  withHarmony(s, s.notes.map((n, k) => (k > i && k <= last ? s.notes[i] : n)));
/** Takes over the harmony of other notes, one for each; the same sheet if nothing changes. */
export const withHarmony = (s: Sheet, found: SongNote[]): Sheet =>
  s.notes.every((n, i) => n.harmony === found[i].harmony) ? s : { ...s, notes: s.notes.map((n, i) => ({ ...n, harmony: found[i].harmony })) };

/** Whether what was found in the recording for some notes holds for others too. */
export const sameTimes = (a: SheetNote[], b: SheetNote[]) =>
  a === b || (a.length === b.length && a.every((n, i) => n.start === b[i].start && n.end === b[i].end && n.midi === b[i].midi));

/** The lines from `first` to `last` with the time they can be sung in: up to the notes before and after them. */
export interface Stretch {
  first: number;
  last: number;
  /** Their notes, as a range of indexes without its end. */
  notes: [number, number];
  start: number;
  end: number;
}

/** Where some lines are. Without any lines (`last` before `first`), it is the whole song. */
export function stretchOf({ notes, lines }: Sheet, first: number, last: number, duration: number): Stretch {
  if (last < first) return { first, last, notes: [0, notes.length], start: 0, end: duration };
  const own = (n: SheetNote) => n.line >= first && n.line <= last;
  let a = notes.findIndex(own);
  let b = notes.reduce((last, n, i) => (own(n) ? i + 1 : last), 0);
  if (a < 0) {
    // Their notes are all gone: between those that are around the place.
    const after = notes.findIndex((n) => n.start >= lines[first].start);
    a = b = after < 0 ? notes.length : after;
  }
  return { first, last, notes: [a, b], start: notes[a - 1]?.end ?? 0, end: notes[b]?.start ?? duration };
}

/** The kana that lines are sung with, as they can be placed again. */
export const kanaOf = ({ notes }: Sheet, line: number): string =>
  notes.flatMap((n) => (n.line === line && !held(n) ? [n.lyric!.trim()] : [])).join("");

/** Lyrics placed anew (see analyzePart) instead of the lines of a stretch. What was set by hand for notes that are still there stays with them. */
export function refitted(s: Sheet, at: Stretch, made: { notes: SongNote[]; lines: LyricLine[]; contour: Song["contour"] }, song: Song): Sheet {
  const [a, b] = at.notes;
  const old = s.notes.slice(a, b);
  const shared = (x: SongNote, y: SongNote) => Math.min(x.end, y.end) - Math.max(x.start, y.start);
  const notes = made.notes.flatMap((n): SheetNote[] => {
    const [start, end] = [n.start, n.end].map((t) => ms(clamp(t, at.start, at.end)));
    if (end <= start) return [];
    const was = old.reduce<SheetNote | null>((best, o) => (shared(o, n) > Math.max(0, best ? shared(best, n) : 0) ? o : best), null);
    const same = was && was.midi === n.midi && shared(was, n) > Math.max(was.end - was.start, n.end - n.start) / 2;
    const line = made.lines.findIndex((l) => n.start >= l.start - 0.002 && n.start < l.end);
    return [{ ...n, start, end, line: line < 0 ? NO_LINE : at.first + line, ...(was?.harmony ? { harmony: was.harmony } : {}), ...(same && was.expr ? { expr: was.expr } : {}) }];
  });
  const further = made.lines.length - (at.last - at.first + 1);
  const contour = [...song.contour];
  const from = firstFrame(at, song);
  made.contour.forEach((m, i) => from + i < contour.length && (contour[from + i] = m));
  return {
    notes: [...s.notes.slice(0, a), ...notes, ...s.notes.slice(b).map((n) => (n.line > at.last ? { ...n, line: n.line + further } : n))],
    lines: [...s.lines.slice(0, at.first), ...made.lines, ...s.lines.slice(at.last + 1)],
    contour,
  };
}
/** The first frame of the contour that is wholly within a stretch. */
export const firstFrame = ({ start }: Stretch, { hop }: Song) => Math.ceil(start / hop - 1e-6);

/** Kana as syllables: a small kana, っ, ん and ー can't begin one. */
export const syllables = (text: string): string[] => text.match(/[^ゃゅょぁぃぅぇぉゎっんーャュョァィゥェォヮッン][ゃゅょぁぃぅぇぉゎっんーャュョァィゥェォヮッン]*|^.+/gu) ?? [];

/** Cuts a note in two. The second part takes the second syllable if there is one, or goes on with the first. */
export function splitNote(s: Sheet, i: number, at: number): Sheet {
  const n = s.notes[i];
  if (n.end - n.start < 2 * SHORTEST) return s;
  const cut = ms(clamp(at, n.start + SHORTEST, n.end - SHORTEST));
  const [first, ...rest] = syllables(n.lyric ?? "");
  const second = rest.join("") || (n.lyric ? HOLD : undefined);
  const parts: SheetNote[] = [
    { ...n, end: cut, lyric: first, expr: undefined },
    { ...n, start: cut, lyric: second, doubt: undefined, expr: undefined },
  ];
  return { ...s, notes: [...s.notes.slice(0, i), ...parts, ...s.notes.slice(i + 1)] };
}

/** Only what is sung in one go can become one note. */
export const canMerge = ({ notes }: Sheet, i: number) => i + 1 < notes.length && notes[i].line === notes[i + 1].line && notes[i + 1].start - notes[i].end < LONG_REST;

/** Joins a note with the next one, keeping the pitch and harmony of the longer. */
export function mergeNotes(s: Sheet, i: number): Sheet {
  const [a, b] = [s.notes[i], s.notes[i + 1]];
  if (!canMerge(s, i)) return s;
  const words = [a, b].filter((n) => !held(n)).map((n) => n.lyric);
  const { midi, harmony } = b.end - b.start > a.end - a.start ? b : a;
  const one: SheetNote = { ...a, end: b.end, midi, harmony, lyric: words.length ? words.join("") : a.lyric || b.lyric, doubt: undefined, expr: undefined };
  return { ...s, notes: [...s.notes.slice(0, i), one, ...s.notes.slice(i + 2)] };
}

/** Takes a note away. Its syllable goes to the next note if that one only goes on with it. */
export function removeNote(s: Sheet, i: number): Sheet {
  const [n, next] = [s.notes[i], s.notes[i + 1]];
  const out = next && next.line === n.line && next.lyric === HOLD && !held(n) ? change(s, i + 1, { lyric: n.lyric }) : s;
  return { ...out, notes: out.notes.filter((_, k) => k !== i) };
}

/** A new note, as much of it as has room; its index is null if it has none. It belongs to the line that was there and has lost its
 * notes, or to that of the nearer neighbour unless it is far away. */
export function addNote(s: Sheet, from: number, to: number, midi: number, duration: number): { sheet: Sheet; index: number | null } {
  const { notes } = s;
  const k = notes.findIndex((n) => n.end > from);
  const index = k < 0 ? notes.length : notes[k].start <= from ? k + 1 : k;
  const [a, b] = [notes[index - 1], notes[index]];
  const start = ms(Math.max(from, a?.end ?? 0));
  const end = ms(Math.min(to, b?.start ?? duration));
  if (end - start < SHORTEST - 1e-6) return { sheet: s, index: null };
  const gapTo = (n?: SheetNote) => (n ? Math.max(start - n.end, n.start - end) : Infinity);
  const near = gapTo(a) <= gapTo(b) ? a : b;
  const empty = s.lines.findIndex((l, k) => start < l.end && end > l.start && !notes.some((n) => n.line === k));
  const line = empty >= 0 && (!a || !b || a.line !== b.line) ? empty : gapTo(near) < LONG_REST ? near.line : NO_LINE;
  // Within a stretch of harmony it is part of it.
  const harmony = a && b && a.harmony === b.harmony && Math.max(gapTo(a), gapTo(b)) < LONG_REST ? a.harmony : undefined;
  const note: SheetNote = { start, end, midi: clamp(Math.round(midi), LOWEST, HIGHEST), line, ...(harmony ? { harmony } : {}) };
  return { sheet: { ...s, notes: [...notes.slice(0, index), note, ...notes.slice(index)] }, index };
}

/**
 * Moves the lyrics one note later, from a note on. They move up to the next note without a syllable of its own, or to the
 * line's end, where what has no room left shares the last note. Nothing is lost.
 */
export function lyricsLater(s: Sheet, i: number): Sheet {
  const { line } = s.notes[i];
  if (held(s.notes[i]) || s.notes[i + 1]?.line !== line) return s;
  const notes = s.notes.map((n) => ({ ...n }));
  let carried = notes[i].lyric;
  notes[i].lyric = HOLD;
  for (let k = i + 1; ; k++) {
    const own = notes[k].lyric;
    const last = held(notes[k]);
    if (!last && notes[k + 1]?.line !== line) {
      notes[k].lyric = `${carried}${own}`;
      break;
    }
    notes[k].lyric = carried;
    if (last) break;
    carried = own;
  }
  return { ...s, notes };
}

/** Moves the lyrics one note earlier, from a note up to the next one without a syllable of its own or the line's end. */
export function lyricsEarlier(s: Sheet, i: number): Sheet {
  const { line } = s.notes[i];
  if (held(s.notes[i]) || s.notes[i - 1]?.line !== line) return s;
  const notes = s.notes.map((n) => ({ ...n }));
  const before = notes[i - 1];
  before.lyric = held(before) ? notes[i].lyric : `${before.lyric}${notes[i].lyric}`;
  let k = i;
  for (; notes[k + 1]?.line === line && !held(notes[k + 1]); k++) notes[k].lyric = notes[k + 1].lyric;
  notes[k].lyric = HOLD;
  return { ...s, notes };
}

/** What the recording sings for the most part between two times, in semitones of the notes; null where there is nothing to hear. */
export function heardMidi({ contour, hop, offsetCents }: Song, start: number, end: number): number | null {
  // Without the ways to it and from it.
  const edge = (end - start) * 0.2;
  const sung = contour
    .slice(Math.round((start + edge) / hop), Math.round((end - edge) / hop))
    .filter((m): m is number => m !== null)
    .sort((a, b) => a - b);
  return sung.length < 4 ? null : Math.round(sung[sung.length >> 1] - offsetCents / 100);
}

/** Changes that can be undone. `tag` tells which changes belong together, such as the letters typed into one field. */
export interface History {
  past: Sheet[];
  now: Sheet;
  future: Sheet[];
  tag: string;
}
const MOST_STEPS = 300;

export const historyOf = (now: Sheet): History => ({ past: [], now, future: [], tag: "" });
export function edited(h: History, next: Sheet, tag = ""): History {
  if (next === h.now) return h;
  const same = tag !== "" && tag === h.tag;
  return { past: same ? h.past : [...h.past, h.now].slice(-MOST_STEPS), now: next, future: [], tag };
}
export function undone(h: History): History {
  const now = h.past.at(-1);
  return now ? { past: h.past.slice(0, -1), now, future: [h.now, ...h.future], tag: "" } : h;
}
export function redone(h: History): History {
  const [now, ...future] = h.future;
  return now ? { past: [...h.past, h.now], now, future, tag: "" } : h;
}
