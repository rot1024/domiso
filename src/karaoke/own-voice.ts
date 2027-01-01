import { off } from "../progress/marks";
import { expressionsOf, faintlyAt, KINDS, type Expression, type Kind } from "./expression";
import type { Song, SongNote } from "./song";

// How a take is sung next to the original: the same expressions are looked for in both, note by note.

/** The sung pitch of a take. Times are in seconds of its recording as laid on the song (see takeOnTimeline). */
export interface OwnVoice {
  contour: (number | null)[];
  hop: number;
  /** Song seconds per second of the recording. */
  speed: number;
}

export interface Difference {
  note: number;
  kind: Kind;
  /** Who sings it so, while the other does not. */
  by: "original" | "self";
  expression: Expression;
}

export interface Comparison {
  /** Notes that could be compared, those that were sung but too far off to tell, and those the transcription was unsure of. */
  compared: number;
  off: number;
  unsure: number;
  /**
   * Per kind, how many of the compared notes have it in the original, in the take, and in both. What is clear in one and faint
   * in the other counts for both, so that the three agree; the bars show the clear ones only.
   */
  counts: Record<Kind, { original: number; self: number; both: number }>;
  differences: Difference[];
}

/** So much of a note must be voiced for it to count as sung. */
const SUNG = 0.5;
/** Further from the note than this, in semitones, another one was sung. */
const ANOTHER = 1.5;
/** Within this, in semitones, the note itself is what the voice is measured from, as it is for the original. */
const IN_TUNE = 0.2;
/** A voice may begin this much late, or go on this much longer, in seconds. */
const LATE = 0.3;
const LONGER = 1;
const STILL = 0.5;
/** This many frames without voice are a pause. */
const PAUSE = 3;

/** A take may be this much earlier or later than the original, in seconds. */
const SHIFTED = 0.4;
/** So many song seconds to either side of a note tell how late it is. */
const AROUND = 3;
/** What it costs, in semitones, to be this far off or more, or to be heard in one of them only. */
const ALONE = 1.5;
/** ...and, per second, to be late or early at all: where nothing tells, it is neither. */
const DOUBT = 0.5;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

/**
 * How much later than the original the take is at each note, in its seconds: where the two lines of pitch lie on each other best
 * in the seconds around it. A note alone would not tell, as it may be late for being come up to from below.
 */
function lateness(song: Song, { contour, hop, speed }: OwnVoice, shift: number): number[] {
  const original = contour.map((_, k) => song.contour[Math.round(((k * hop - shift) * speed) / song.hop)] ?? null);
  const most = Math.round(SHIFTED / hop);
  // For each lateness, the cost up to each frame, so that the cost of any stretch is a subtraction away.
  const sums = Array.from({ length: 2 * most + 1 }, (_, j) => {
    const sum = new Float64Array(contour.length + 1);
    original.forEach((a, k) => {
      const b = contour[k + j - most] ?? null;
      sum[k + 1] = sum[k] + (a === null && b === null ? 0 : a === null || b === null ? ALONE : Math.min(ALONE, Math.abs(off(b, a)) / 100));
    });
    return sum;
  });
  return song.notes.map((n) => {
    const at = (t: number) => Math.max(0, Math.min(contour.length, Math.round((t / speed + shift) / hop)));
    const [a, b] = [at(n.start - AROUND), at(n.end + AROUND)];
    let [best, late] = [Infinity, 0];
    sums.forEach((sum, j) => {
      const d = (j - most) * hop;
      const cost = (sum[b] - sum[a]) / Math.max(1, b - a) + DOUBT * Math.abs(d);
      if (cost < best) [best, late] = [cost, d];
    });
    return late;
  });
}

/**
 * The take as a song of its own, so that its expressions are found just as the original's are. Each note is moved to where the
 * voice was: into the octave that was sung, to the pitch it was held at, as late as it was sung, and to when it began and ended next to a rest. `how`
 * tells which notes can be compared. `shift`: how much later the recording is than it was laid, in its seconds.
 */
export function ownSong(song: Song, own: OwnVoice, shift = 0): { song: Song; how: ("sung" | "off" | "silent")[] } {
  const { contour, hop, speed } = own;
  const late = lateness(song, own, shift);
  const voiced = (k: number) => (contour[k] ?? null) !== null;
  const silent = (k: number) => Array.from({ length: PAUSE }, (_, j) => k + j).every((j) => !voiced(j));
  const how: ("sung" | "off" | "silent")[] = [];
  const notes = song.notes.map(({ start, end, midi, doubt }, i): SongNote => {
    const at = (t: number, k = i) => t / speed + shift + late[k];
    const after = song.notes[i + 1] && at(song.notes[i + 1].start, i + 1);
    const note: SongNote = { start: at(start), end: Math.max(at(start) + 2 * hop, Math.min(at(end), after ?? Infinity)), midi, ...(doubt ? { doubt } : {}) };
    const [a, b] = [Math.round(note.start / hop), Math.round(note.end / hop)];
    let from = a;
    if (silent(a - PAUSE)) while (from < b && from < a + LATE / hop && !voiced(from)) from++;
    if (voiced(from)) note.start = Math.max(note.start, from * hop);
    const sung = (x: number, y: number) =>
      contour.slice(Math.max(0, Math.round(x)), Math.max(0, Math.round(y))).flatMap((m) => (m === null ? [] : [m - song.offsetCents / 100 - midi]));
    const all = sung(a, b);
    if (!all.length || all.length < (b - a) * SUNG) {
      how.push("silent");
      return note;
    }
    const octave = 12 * Math.round(median(all) / 12);
    // Where it was held: past the way into it, and before the way out.
    const held = sung(a + (b - a) * 0.3, a + (b - a) * 0.9);
    const away = median(held.length ? held : all) - octave;
    how.push(Math.abs(away) > ANOTHER ? "off" : "sung");
    // A voice still on the note at its end goes on with it. One that has left it by then is on its way out.
    const next = after === undefined ? contour.length : Math.round(after / hop);
    let to = b;
    while (to < next && to < b + LONGER / hop && voiced(to)) to++;
    const last = sung(b - 1, b)[0];
    if (last !== undefined && Math.abs(last - octave - away) < STILL && to > b && to + PAUSE <= next && silent(to)) note.end = to * hop;
    note.midi += octave + (Math.abs(away) > IN_TUNE && Math.abs(away) <= ANOTHER ? away : 0);
    return note;
  });
  return { song: { ...song, notes, contour, hop, duration: contour.length * hop }, how };
}

/** The same song sung `times` as long. */
const stretched = (song: Song, times: number): Song => ({
  ...song,
  hop: song.hop * times,
  notes: song.notes.map((n) => ({ ...n, start: n.start * times, end: n.end * times })),
});

/** What the original sings with an expression and the take does not, and the other way round. */
export function compareExpressions(song: Song, own: OwnVoice, shift = 0): Comparison {
  const mine = ownSong(song, own, shift);
  // At another speed a singer may take as long as the slowed original does, or as long as ever: either way is alike.
  const at = (s: Song, times: number) => (own.speed === 1 ? [s] : [s, stretched(s, times)]);
  const [original, self] = [at(song, 1 / own.speed), at(mine.song, own.speed)];
  const faint = (songs: Song[], note: number, kind: Kind) => songs.some((s) => faintlyAt(s, note, kind));
  const [theirs, ours] = [expressionsOf(song), expressionsOf(mine.song)];
  const counts = Object.fromEntries(KINDS.map((k) => [k, { original: 0, self: 0, both: 0 }])) as Comparison["counts"];
  const differences: Difference[] = [];
  let [compared, off, unsure] = [0, 0, 0];
  song.notes.forEach((n, note) => {
    // Where the transcription is in doubt, so is what was found there.
    if (mine.how[note] === "silent") return;
    if (n.doubt?.length) return void unsure++;
    if (mine.how[note] === "off") return void off++;
    compared++;
    for (const kind of KINDS) {
      const of = (es: Expression[]) => es.find((e) => e.kind === kind);
      const [a, b] = [of(theirs[note]), of(ours[note])];
      if (!a && !b) continue;
      // Just short of the limit on one side is no difference to be told about, unless it was taken away by hand.
      const both = (a && b) || (a ? faint(self, note, kind) : !n.expr && faint(original, note, kind));
      if (a || both) counts[kind].original++;
      if (b || both) counts[kind].self++;
      if (both) counts[kind].both++;
      else differences.push({ note, kind, by: a ? "original" : "self", expression: (a ?? b)! });
    }
  });
  return { compared, off, unsure, counts, differences };
}
