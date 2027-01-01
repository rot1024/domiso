import type { PitchSample } from "./pitch";
import { median } from "./pitch";
import { drawSemitoneGrid, prepareCanvas } from "./graph";
import { freqToMidi } from "./theory";
const GRAPH_SECONDS = 8;
/** Semitones visible above and below the center of the graph. */
const HALF_SPAN = 6;

/** The nearest note to what is sung, and how far from it that is in cents. */
export interface Reading {
  note: number;
  off: number;
}

/** Free-singing tuner: tells the nearest note and draws a scrolling pitch trace. */
export class Tuner {
  private history: { time: number; midi: number | null }[] = [];
  private center: number | null = null;
  private now = 0;

  constructor(private tolerance: number) {}

  /** Takes a sample; null when there is no voice in it. */
  push(s: PitchSample): Reading | null {
    this.now = s.time;
    const midi = s.freq === null ? null : freqToMidi(s.freq);
    this.history.push({ time: s.time, midi });
    while (this.history.length && s.time - this.history[0].time > GRAPH_SECONDS) this.history.shift();
    if (midi === null) return null;
    const note = Math.round(midi);
    return { note, off: (midi - note) * 100 };
  }

  draw(canvas: HTMLCanvasElement) {
    const { g, w, h, dpr } = prepareCanvas(canvas);

    // Follow the voice slowly so the grid doesn't jump with every wobble.
    const recent = this.history
      .filter((p) => p.midi !== null && this.now - p.time < 0.5)
      .map((p) => p.midi!);
    if (recent.length) {
      const c = median(recent);
      this.center = this.center === null ? c : this.center + (c - this.center) * 0.08;
    }
    const center = this.center ?? 60;
    const lo = center - HALF_SPAN;
    const y = (midi: number) => h - ((midi - lo) / (HALF_SPAN * 2)) * h;

    drawSemitoneGrid(g, w, y, lo, lo + HALF_SPAN * 2, dpr);

    // Each segment is colored by whether that moment was in tune with its nearest note.
    g.lineWidth = 3 * dpr;
    g.lineCap = "round";
    let prev: { x: number; m: number } | null = null;
    for (const p of this.history) {
      if (p.midi === null) {
        prev = null;
        continue;
      }
      const x = w - ((this.now - p.time) / GRAPH_SECONDS) * w;
      if (prev) {
        const inTune = Math.abs(p.midi - Math.round(p.midi)) * 100 <= this.tolerance;
        g.strokeStyle = inTune ? "#3ecf8e" : "#e8e9ee";
        g.beginPath();
        g.moveTo(prev.x, y(prev.m));
        g.lineTo(x, y(p.midi));
        g.stroke();
      }
      prev = { x, m: p.midi };
    }
  }
}
