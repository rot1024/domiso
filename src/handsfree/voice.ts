import { median } from "../pitch";
import { ENTRY_OK, measure, type Mark, type Point } from "../progress/marks";

/** Silence this long after the last note means it is over. */
const DONE = 0.35;
/** After one of two notes, the singer may still take a breath. */
const BETWEEN = 1;
/** A sound shorter than this was no singing. */
const BLIP = 0.15;
/** Held this long, a note has been heard well enough. */
const HELD = 1.6;
const LONGEST = 4;
/** Samples without a voice that part two notes: a consonant is enough. */
const PAUSE = 2;
const LEAST = 4;
/** Closer than this, in semitones, it is still the same note. */
const SAME = 0.5;

type Voiced = { t: number; m: number };

const spoken = (ps: Point[]): Voiced[] => ps.flatMap((p) => (p.m === null ? [] : [{ t: p.t, m: p.m }]));

/** Collects what is sung in answer, and tells when it is over. */
export class Answer {
  points: Point[] = [];

  constructor(private notes: number) {}

  /** Returns whether the answer is complete. */
  push(t: number, m: number | null): boolean {
    if (m === null && !this.points.length) return false;
    this.points.push({ t, m });
    const voiced = spoken(this.points);
    const first = voiced[0].t;
    const last = voiced[voiced.length - 1].t;
    const quiet = t - last;
    const parts = pieces(this.points);
    const other = parts.findIndex((p) => !same(p, parts[0]));
    if (quiet >= DONE && last - first < BLIP) {
      this.points = [];
      return false;
    }
    if (this.notes === 1) return quiet >= DONE || t - first >= HELD;
    if (t - first >= LONGEST) return true;
    // The first note may be broken up, and its parts are not the second.
    const second = other > 0 ? parts[parts.length - 1] : null;
    if (second && lasts(second) >= HELD) return true;
    if (quiet < DONE) return false;
    const sung = split(this.points, 2);
    return quiet >= BETWEEN || (sung.length === 2 && !same(sung[0], sung[1]));
  }
}

/** The stretches of voice between pauses, without those too short to be a note, nor a tap before the voice came in. */
function pieces(points: Point[]): Voiced[][] {
  const all: Voiced[][] = [];
  let pause = PAUSE;
  for (const p of points) {
    if (p.m === null) {
      pause++;
      continue;
    }
    if (pause >= PAUSE) all.push([]);
    all[all.length - 1].push({ t: p.t, m: p.m });
    pause = 0;
  }
  const notes = all.filter((x) => x.length >= LEAST);
  while (notes.length > 1 && lasts(notes[0]) < BLIP) notes.shift();
  return notes;
}

const lasts = (ps: Voiced[]) => ps[ps.length - 1].t - ps[0].t;
const pitch = (ps: Voiced[]) => median(ps.map((p) => p.m));
const same = (a: Voiced[], b: Voiced[]) => Math.abs(pitch(a) - pitch(b)) < SAME;

/** Where two notes meet: both sides are most even there. Null if it was one pitch throughout. */
function change(voiced: Voiced[]): number | null {
  const least = 8; // enough to be judged
  let best: { at: number; cost: number } | null = null;
  const cost = (ps: Voiced[]) => {
    const usual = pitch(ps);
    return ps.reduce((n, p) => n + Math.abs(p.m - usual), 0);
  };
  for (let i = least; i + least <= voiced.length; i++) {
    const c = cost(voiced.slice(0, i)) + cost(voiced.slice(i));
    if (!best || c < best.cost) best = { at: i, cost: c };
  }
  return best && !same(voiced.slice(0, best.at), voiced.slice(best.at)) ? best.at : null;
}

/** A pause this near to the change of pitch is where the second note began, with a slide up to it. */
const NEAR = 8;

/** What was sung for each of `count` notes, one or two; fewer if not all were sung. */
export function split(points: Point[], count: number): Voiced[][] {
  const parts = pieces(points);
  if (!parts.length) return [];
  const voiced = parts.flat();
  if (count === 1) return [voiced];
  let n = 0;
  const pauses = parts.slice(1).map((p, i) => ({ at: (n += parts[i].length), length: p[0].t - parts[i][parts[i].length - 1].t }));
  // By the pitch first: a note may be broken up, and the two may be sung in one breath.
  let at = change(voiced);
  if (at !== null) {
    const from = at;
    const [near] = pauses.filter((p) => Math.abs(p.at - from) <= NEAR).sort((a, b) => Math.abs(a.at - from) - Math.abs(b.at - from));
    at = near?.at ?? at;
  } else if (pauses.length) at = pauses.reduce((a, b) => (b.length > a.length ? b : a)).at;
  return at === null ? [voiced] : [voiced.slice(0, at), voiced.slice(at)];
}

export interface Heard {
  /** How far off it ended up, in cents; null if it could not be told. */
  off: number | null;
  /** Hit at once. */
  first: boolean;
  /** The pitch sung, next to the note asked for. */
  midi: number | null;
  mark: Mark | null;
}

/** Judges an answer note by note. A note that was not sung has nothing in it. */
export function judge(points: Point[], targets: number[]): Heard[] {
  const sung = split(points, targets.length);
  return targets.map((target, i) => {
    const nothing = { off: null, first: false, midi: null, mark: null };
    const own = sung[i];
    if (!own) return nothing;
    const [from, to] = [own[0].t, own[own.length - 1].t];
    const inside = points.filter((p) => p.t >= from && p.t <= to);
    const made = measure(inside, target, from, to, false);
    const off = made && (made.steady ?? made.entry);
    if (!made || off === null) return nothing;
    const mark: Mark = { midi: target, step: i ? target - targets[i - 1] : null, rest: i === 0, ...made };
    return { off, first: made.entry !== null && Math.abs(made.entry) <= ENTRY_OK, midi: target + off / 100, mark };
  });
}
