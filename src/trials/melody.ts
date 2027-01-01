import { measure, off, REST, type Mark, type Point } from "../progress/marks";

/** A note of a short melody, in seconds from its start. */
export interface Note {
  start: number;
  end: number;
  midi: number;
}

/** Shorter notes are over before their pitch can be told. */
const SHORTEST = 0.15;
/** Closer than this, in cents, no other note can have been meant. */
const RIGHT = 50;

export const canJudge = (n: Note) => n.end - n.start >= SHORTEST;
export const askedOf = (notes: Note[]) => notes.filter(canJudge).length;
export const isRight = (m: Mark) => {
  const at = m.steady ?? m.entry;
  return at !== null && Math.abs(at) <= RIGHT;
};
export const lengthOf = (notes: Note[]) => notes[notes.length - 1].end;

/** The notes moved and stretched as they were sung: without a backing nobody keeps time exactly, and pitch is what is asked. */
export function align(points: Point[], notes: Note[]): Note[] {
  const voiced = points.flatMap((p) => (p.m === null ? [] : [{ t: p.t, m: p.m }]));
  const at = (shift: number, stretch: number) => notes.map((n) => ({ midi: n.midi, start: n.start * stretch + shift, end: n.end * stretch + shift }));
  let best = { score: -Infinity, notes };
  for (let stretch = 0.85; stretch < 1.21; stretch += 0.05) {
    for (let shift = -0.3; shift < 0.81; shift += 0.05) {
      const moved = at(shift, stretch);
      let i = 0;
      let hits = 0;
      for (const p of voiced) {
        while (i < moved.length - 1 && p.t >= moved[i].end) i++;
        if (p.t >= moved[i].start && p.t < moved[i].end && Math.abs(off(p.m, moved[i].midi)) <= RIGHT) hits++;
      }
      // If it makes no difference, as it was asked for.
      const score = hits - 4 * Math.abs(shift) - 10 * Math.abs(stretch - 1);
      if (score > best.score) best = { score, notes: moved };
    }
  }
  return best.notes;
}

/**
 * How each note was sung; those not sung are left out. Null if there was hardly any voice at all.
 * `usual`: the notes at their usual speed, by which it goes whether one is too short to be judged.
 */
export function judgeMelody(points: Point[], notes: Note[], usual = notes): Mark[] | null {
  const voiced = points.filter((p) => p.m !== null).length * 0.025;
  if (voiced < Math.min(1, lengthOf(notes) * 0.25)) return null;
  return align(points, notes).flatMap((n, i, all) => {
    if (!canJudge(usual[i])) return [];
    const rest = i === 0 || n.start - all[i - 1].end >= REST;
    const made = measure(points.filter((p) => p.t >= n.start - REST && p.t < n.end), n.midi, n.start, n.end, rest);
    return made ? [{ midi: Math.round(n.midi), step: i ? Math.round(n.midi - all[i - 1].midi) : null, rest, ...made }] : [];
  });
}

const SCALE = [0, 2, 4, 5, 7, 9, 11];
/** How many steps of the scale each move goes: always the same ones, so that one test is as hard as the next. */
const MOVES = [1, 1, 1, 2, 3];
const BEAT = 0.55;

const pitchOf = (degree: number) => SCALE[((degree % 7) + 7) % 7] + 12 * Math.floor(degree / 7);

function shuffled<T>(xs: T[], rand: () => number): T[] {
  const left = [...xs];
  return Array.from(xs, () => left.splice(Math.floor(rand() * left.length), 1)[0]);
}

/** A melody of six notes nobody has heard before, within the range of the other drills, and the do it is in. */
export function newMelody(home: number, rand = Math.random): { notes: Note[]; tonic: number } {
  const tonic = home - 2 + Math.floor(rand() * 5);
  for (;;) {
    let degree = [0, 2, 4][Math.floor(rand() * 3)];
    const degrees = [degree, ...shuffled(MOVES, rand).map((by) => (degree += rand() < 0.5 ? by : -by))];
    const midis = degrees.map((d) => tonic + pitchOf(d));
    // From fa to si it is harder than any other fourth.
    if (midis.some((m, i) => i && Math.abs(m - midis[i - 1]) === 6)) continue;
    if (Math.min(...midis) < home - 5 || Math.max(...midis) > home + 9) continue;
    const last = midis.length - 1;
    return { tonic, notes: midis.map((midi, i) => ({ midi, start: i * BEAT, end: (i + (i === last ? 2 : 1)) * BEAT })) };
  }
}

/** The triad that tells the key, low enough not to give away the melody's first note. */
export const chordOf = (tonic: number, minor = false) => [tonic, tonic + (minor ? 3 : 4), tonic + 7];
