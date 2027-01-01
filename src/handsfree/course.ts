import { solfa, spokenSolfa } from "../karaoke/key";
import { degreeMoveName, moveName } from "../progress/abilities";
import type { Run } from "../progress/marks";
import { ENTRY_OK } from "../progress/marks";

/** Notes to be heard, then sung. */
export interface Task {
  notes: number[];
  /** The do of the key they are in, whose chord is heard first. */
  tonic?: number;
  /** To be sung by their names after the chord, without being heard. */
  blind?: boolean;
}

/** What a practice is about: a move, anywhere or from one place in the key, in semitones above do. */
export interface Focus {
  step: number;
  from?: number;
}

const SCALE = [0, 2, 4, 5, 7, 9, 11];
/** The first of a set are heard; then the key alone must do. */
const HEARD = 2;

/** The moves asked for: none is larger than a fifth, nor a tritone. */
export const MOVES = [1, 2, 3, 4, 5, 7].flatMap((n) => [n, -n]);
/** Around the do of the voice, as in the other drills. */
const LOW = -5;
const HIGH = 7;
/** A missed task comes back after this many others. */
const AGAIN = 3;

export type Counts = Map<number, { n: number; missed: number }>;

/** How often each move was missed so far. */
export function moveCounts(runs: Run[]): Counts {
  const counts: Counts = new Map();
  for (const m of runs.flatMap((r) => r.marks)) {
    if (!m.step || m.entry === null) continue;
    count(counts, m.step, Math.abs(m.entry) > ENTRY_OK);
  }
  return counts;
}

function count(counts: Counts, move: number, missed: boolean) {
  const c = counts.get(move) ?? { n: 0, missed: 0 };
  counts.set(move, { n: c.n + 1, missed: c.missed + (missed ? 1 : 0) });
}

/** Chances of a miss, a little before anything is known. */
const risk = (counts: Counts, move: number) => {
  const { n, missed } = counts.get(move) ?? { n: 0, missed: 0 };
  return (missed + 1) / (n + 3);
};

/** Picks single notes or moves of two: what is missed more comes up more, and what was just missed comes back soon. */
export class NoteCourse {
  private back: { task: Task; wait: number }[] = [];
  private before: number | null = null;
  /** The move the first half of a set is about. */
  theme: number | null = null;
  private themes: number[] = [];
  /** How many tasks of this set were about the theme. */
  private themed = 0;

  constructor(
    private size: 1 | 2,
    readonly home: number,
    private counts: Counts = new Map(),
    private rand = Math.random,
    /** The one move every set is about. */
    private only: Focus | null = null,
  ) {}

  /** Whether it is about a place in the key. */
  get keyed() {
    return this.only?.from !== undefined;
  }

  /** What the set is about, in words to be read or `spoken`. */
  topic(spoken = false): string {
    if (this.only?.from === undefined) return moveName(this.theme!)!;
    return degreeMoveName(this.only.step, this.only.from, (m) => (spoken ? spokenSolfa(solfa(m)) : solfa(m)));
  }

  /** Starts a set about the move most likely to be missed, other than those of the last sets. */
  newTheme() {
    if (this.size === 1) return;
    if (this.only) {
      this.themed = 0;
      return void (this.theme = this.only.step);
    }
    const open = MOVES.filter((m) => !this.themes.includes(m));
    const worst = Math.max(...open.map((m) => risk(this.counts, m)));
    const equal = open.filter((m) => risk(this.counts, m) === worst);
    this.theme = equal[Math.floor(this.rand() * equal.length)];
    this.themes = [...this.themes, this.theme].slice(-3);
  }

  next(themed: boolean): Task {
    for (const b of this.back) b.wait--;
    const due = this.back.findIndex((b) => b.wait <= 0);
    if (due >= 0) {
      const [{ task }] = this.back.splice(due, 1);
      return this.take(task.blind ? { ...task, blind: false } : task);
    }
    if (this.size === 1) return this.take({ notes: [this.note(LOW, HIGH)] });
    const move = themed && this.theme !== null ? this.theme : this.move();
    const first = this.note(Math.max(LOW, LOW - move), Math.min(HIGH, HIGH - move));
    const notes = [first, first + move];
    const from = this.only?.from;
    if (from === undefined) return this.take({ notes });
    // Each in another key, or it would be the same two notes every time.
    if (themed) return this.take({ notes, tonic: first - from, blind: this.themed++ >= HEARD });
    const places = SCALE.filter((d) => SCALE.includes((d + move + 12) % 12));
    return this.take({ notes, tonic: first - places[Math.floor(this.rand() * places.length)] });
  }

  /** What came of a task at the first try. `heard`: whether all of it was sung. */
  result(task: Task, ok: boolean, heard = true) {
    if (task.notes.length === 2 && heard) count(this.counts, task.notes[1] - task.notes[0], !ok);
    if (!ok) this.back.push({ task, wait: AGAIN });
  }

  private take(task: Task): Task {
    this.before = task.notes[0];
    return task;
  }

  /** A note of the range, other than the one before. */
  private note(from: number, to: number): number {
    const all = Array.from({ length: to - from + 1 }, (_, i) => this.home + from + i).filter((n) => n !== this.before);
    return all[Math.floor(this.rand() * all.length)];
  }

  private move(): number {
    const chances = MOVES.map((m) => risk(this.counts, m));
    let at = this.rand() * chances.reduce((a, b) => a + b, 0);
    return MOVES.find((_, i) => (at -= chances[i]) < 0) ?? MOVES[0];
  }
}
