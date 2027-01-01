import type { Audio } from "../audio";
import type { Mark, Point } from "../progress/marks";
import { freqToMidi } from "../theory";
import { after } from "../ticking";
import { judgeMelody, lengthOf, type Note } from "./melody";

export type Phase = "ready" | "listen" | "count" | "sing" | "silent" | "quiz";

export interface RunnerState {
  phase: Phase;
  /** When what is played or sung now begins, in the time of the sound, and how long it goes on. */
  from: number;
  length: number;
}

const COUNT = 3;
const BEAT = 0.6;
const CHORD_SEC = 1.3;

export class Stopped extends Error {}

/** Plays and hears one short melody at a time. Nothing sounds while singing, so the microphone may hear the speakers. */
export class Runner {
  state: RunnerState = { phase: "ready", from: 0, length: 0 };
  onState: (s: RunnerState) => void = () => {};
  private listener: ((p: Point) => void) | null = null;
  private cancel: (() => void) | null = null;
  private answered: ((v: string) => void) | null = null;
  private over = false;

  constructor(private audio: Audio) {}

  get now() {
    return this.audio.ctx.currentTime;
  }

  start() {
    const { tracker } = this.audio;
    tracker.onSample = (s) => this.listener?.({ t: s.time, m: s.freq === null ? null : freqToMidi(s.freq) });
    tracker.start();
  }

  stop() {
    this.over = true;
    this.listener = null;
    this.audio.tracker.stop();
    this.audio.sound.stopAll();
    this.cancel?.();
  }

  private set(state: Partial<RunnerState>) {
    this.state = { ...this.state, ...state };
    this.onState(this.state);
  }

  private hold<T>(begin: (done: (v: T) => void) => () => void): Promise<T> {
    if (this.over) return Promise.reject(new Stopped());
    return new Promise((resolve, reject) => {
      const end = begin((v) => {
        this.cancel = null;
        resolve(v);
      });
      this.cancel = () => {
        end();
        reject(new Stopped());
      };
    });
  }

  wait(sec: number): Promise<void> {
    return this.hold((done) => after(sec * 1000, () => done()));
  }

  /** A moment to read what is asked next. */
  ready(): Promise<void> {
    this.set({ phase: "ready" });
    return this.wait(1.6);
  }

  /** Waits for a tap on one of the buttons. */
  ask(phase: "silent" | "quiz"): Promise<string> {
    this.set({ phase });
    return this.hold((done) => {
      this.answered = done;
      return () => (this.answered = null);
    });
  }

  /** Called from a tap, so that sound that was taken away by a call comes back. */
  answer(v: string) {
    void this.audio.ctx.resume();
    const { answered } = this;
    this.answered = null;
    answered?.(v);
  }

  async play(notes: Note[]) {
    const from = this.now + 0.05;
    this.set({ phase: "listen", from, length: lengthOf(notes) });
    for (const n of notes) this.audio.sound.playNote(n.midi, from + n.start, n.end - n.start);
    await this.wait(lengthOf(notes) + 0.5);
  }

  /**
   * The chord, a count, and then the singer alone. Null if nobody sang.
   * `hear`: with the melody played after the chord, so that nothing else comes between hearing and singing it;
   * `first`: with its first note given after the chord; `usual`: see judgeMelody.
   */
  async sing(notes: Note[], chord: number[], { hear = false, first = false, usual = notes } = {}): Promise<Mark[] | null> {
    const { sound } = this.audio;
    if (hear) {
      this.set({ phase: "listen", from: this.now + CHORD_SEC, length: lengthOf(notes) });
      sound.playChord(chord, this.now + 0.05, CHORD_SEC - 0.1);
      await this.wait(CHORD_SEC);
      await this.play(notes);
    }
    const at = this.now + 0.05;
    const counted = at + (hear ? 0 : CHORD_SEC) + (first ? 0.9 : 0);
    const from = counted + COUNT * BEAT;
    const length = lengthOf(notes);
    this.set({ phase: "count", from, length });
    if (!hear) sound.playChord(chord, at, CHORD_SEC - 0.1);
    if (first) sound.playNote(notes[0].midi, at + CHORD_SEC, 0.8);
    for (let i = 0; i < COUNT; i++) sound.cue(counted + i * BEAT);
    await this.wait(from - this.now - 0.1);
    this.set({ phase: "sing" });
    const points: Point[] = [];
    this.listener = ({ t, m }) => points.push({ t: t - from, m });
    // Some sing more slowly when left alone.
    await this.wait(from - this.now + length * 1.2 + 0.5);
    this.listener = null;
    return judgeMelody(points, notes, usual);
  }
}
