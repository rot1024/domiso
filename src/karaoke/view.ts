import { drawSemitoneGrid, prepareCanvas } from "../graph";
import { atEnd, describe, expressionsOf, LABELS, SHAPES, type Kind } from "./expression";
import { harmonySpans, sideName } from "./harmony";
import type { KaraokePlayer } from "./player";
import { noteAt } from "./song";

/** Seconds of the past shown left of the "now" line, and of the future to its right, on a phone. */
const PAST = 2.4;
const FUTURE = 5.6;
const NOW_X = PAST / (PAST + FUTURE);
/**
 * Canvas width (CSS px) that shows PAST + FUTURE. A wider canvas (a PC) shows more seconds instead of
 * stretching the bars, up to MAX_STRETCH times as many.
 */
const PHONE_WIDTH = 448;
const MAX_STRETCH = 2.2;
const HALF_SPAN = 7;
const BAR_HEIGHT = 0.8;
/**
 * Consecutive points further apart than this (semitones) are not joined: a voice can't glide that fast,
 * so it's a detection blip (consonant, octave error) and a line would draw a misleading vertical stroke.
 */
const MAX_JUMP = 2.5;

const EXPRESSION = "#ff9ed2";
const HARMONY = "#b9a2ff";
const shapes = new Map<Kind, Path2D>();
const shapeOf = (kind: Kind) => shapes.get(kind) ?? shapes.set(kind, new Path2D(SHAPES[kind])).get(kind)!;

/** Scrolling karaoke view: upcoming bars flow in from the right; your voice is drawn up to "now". */
export class KaraokeView {
  private center: number | null = null;
  private lastNow = 0;
  private lastSpan = PAST + FUTURE;

  /** Song time under a horizontal position (0 = left edge, 1 = right edge) as last drawn. */
  timeAtX(fraction: number): number {
    return this.lastNow + (fraction - NOW_X) * this.lastSpan;
  }

  constructor(
    private canvas: HTMLCanvasElement,
    private player: KaraokePlayer,
    private opts: { tolerance: number; showContour: boolean },
  ) {}

  draw() {
    const { g, w, h, dpr } = prepareCanvas(this.canvas);
    const p = this.player;
    const now = p.position;
    this.lastNow = now;
    const k = Math.max(1, Math.min(MAX_STRETCH, this.canvas.clientWidth / PHONE_WIDTH));
    const past = PAST * k;
    const future = FUTURE * k;
    this.lastSpan = past + future;
    const x = (t: number) => w * NOW_X + ((t - now) / (past + future)) * w;

    // Center on the melody around "now" (biased toward what's coming) and move smoothly.
    const near = p.notes.filter((n) => n.end > now - 1 && n.start < now + 4).map((n) => n.midi);
    if (near.length) {
      const c = (Math.min(...near) + Math.max(...near)) / 2;
      this.center = this.center === null ? c : this.center + (c - this.center) * 0.05;
    }
    const center = this.center ?? 60;
    const lo = center - HALF_SPAN;
    const y = (midi: number) => h - ((midi - lo) / (HALF_SPAN * 2)) * h;

    drawSemitoneGrid(g, w, y, lo, lo + HALF_SPAN * 2, dpr, p.doAt(now));

    // Beats, when the song has them: the bars sit on this grid.
    const beats = p.song.tempo?.beats;
    if (beats) {
      g.strokeStyle = "rgba(255,255,255,0.08)";
      g.lineWidth = dpr;
      g.beginPath();
      for (const b of beats) {
        if (b < now - past || b > now + future) continue;
        g.moveTo(x(b), 0);
        g.lineTo(x(b), h);
      }
      g.stroke();
    }

    // Where another part sings along, along the bottom.
    for (const s of harmonySpans(p.notes)) {
      if (s.end < now - past || s.start > now + future) continue;
      const [x0, x1] = [Math.max(0, x(s.start)), Math.min(w, x(s.end))];
      g.fillStyle = "rgba(185,162,255,0.07)";
      g.fillRect(x0, 0, x1 - x0, h);
      g.fillStyle = HARMONY;
      g.fillRect(x0, h - 3 * dpr, x1 - x0, 3 * dpr);
      g.font = `${11 * dpr}px system-ui`;
      const name = sideName(s.side, x(s.end) - x(s.start), (s.side === "both" ? 54 : 42) * dpr);
      const width = g.measureText(name).width;
      // The name stays in sight as long as its span does.
      g.fillText(name, Math.min(x0 + 4 * dpr, Math.max(x(s.start) + 4 * dpr, x1 - width - 4 * dpr)), h - 7 * dpr);
    }

    // Bars: upcoming in blue, the current one brighter, finished ones green or red by how well they went.
    const tol = this.opts.tolerance / 100;
    const expressions = expressionsOf(p.song);
    p.notes.forEach((n, i) => {
      if (n.end < now - past || n.start > now + future) return;
      const x0 = x(n.start);
      const x1 = x(n.end);
      const ratio = p.noteRatio(i);
      const active = n.start <= now && now < n.end;
      let fill: string;
      if (n.end <= now && ratio !== null) fill = ratio >= 0.5 ? "rgba(62,207,142,0.45)" : "rgba(255,107,107,0.35)";
      else fill = active ? "rgba(91,140,255,0.75)" : "rgba(91,140,255,0.4)";
      g.fillStyle = fill;
      const top = y(n.midi + BAR_HEIGHT / 2);
      // A small gap at the end, so a pitch sung again right after shows as its own bar.
      roundRect(g, x0, top, Math.max(2 * dpr, x1 - x0 - 2 * dpr), y(n.midi - BAR_HEIGHT / 2) - top, 4 * dpr);
      g.fill();
      // A faint band shows how far off still counts as in tune.
      if (active) {
        g.fillStyle = "rgba(62,207,142,0.12)";
        g.fillRect(x0, y(n.midi + tol), x1 - x0, y(n.midi - tol) - y(n.midi + tol));
      }
      // Short bars still get their name when they carry a syllable: in a lyric line every note is sung.
      const lyric = n.lyric && n.lyric !== "ー" ? n.lyric : "";
      if (x1 - x0 > 22 * dpr || lyric) {
        g.fillStyle = "rgba(255,255,255,0.85)";
        g.font = `${11 * dpr}px system-ui`;
        g.fillText(p.names[i], x0 + 2 * dpr, top - 3 * dpr);
      }
      if (lyric) {
        g.fillStyle = active ? "#ffd166" : "rgba(255,209,102,0.75)";
        g.font = `bold ${13 * dpr}px system-ui`;
        g.fillText(lyric, x0 + 2 * dpr, y(n.midi - BAR_HEIGHT / 2) + 14 * dpr);
      }
    });

    // How the original is sung, over the names; measured out for a moment when its turn has come.
    p.notes.forEach((n, i) => {
      if (n.end < now - past || n.start > now + future) return;
      const [x0, x1] = [x(n.start), x(n.end)];
      const told = n.start - 0.3 <= now && now < n.end + 1;
      expressions[i].forEach((e, k) => {
        const left = atEnd(e.kind) ? Math.max(x0, x1 - 12 * dpr) : x0 + Math.max(0, ((e.from ?? 0) / (n.end - n.start)) * (x1 - x0));
        const over = y(n.midi + BAR_HEIGHT / 2) - (18 + 12 * (expressions[i].length - 1 - k)) * dpr;
        const text = told ? describe(e) : LABELS[e.kind];
        g.save();
        g.translate(left, Math.max(12 * (k + 1) * dpr, over) - 8 * dpr);
        g.scale(dpr, dpr);
        g.font = "10px system-ui";
        g.lineJoin = "round";
        // A dark rim sets them off from the bars and names they may lie over.
        g.strokeStyle = "rgba(21,23,29,0.85)";
        g.lineWidth = 5;
        g.stroke(shapeOf(e.kind));
        g.lineWidth = 3;
        g.strokeText(text, 13, 8);
        g.strokeStyle = g.fillStyle = EXPRESSION;
        g.lineWidth = 1.8;
        g.stroke(shapeOf(e.kind));
        g.fillText(text, 13, 8);
        g.restore();
      });
    });

    if (this.opts.showContour) {
      const hop = p.song.hop;
      const from = Math.max(0, Math.floor((now - past) / hop));
      const to = Math.min(p.song.contour.length, Math.ceil((now + future) / hop));
      g.strokeStyle = "rgba(255,255,255,0.28)";
      g.lineWidth = 1.5 * dpr;
      g.beginPath();
      let last: number | null = null;
      for (let i = from; i < to; i++) {
        const m = p.midiOfContour(i);
        if (m !== null && last !== null && Math.abs(m - last) <= MAX_JUMP) g.lineTo(x(i * hop), y(m));
        else if (m !== null) g.moveTo(x(i * hop), y(m));
        last = m;
      }
      g.stroke();
    }

    // Your voice, colored per segment by whether it was in tune with the bar due at that moment.
    g.lineWidth = 3 * dpr;
    g.lineCap = "round";
    let prev: { t: number; m: number } | null = null;
    for (const s of p.trace) {
      if (s.t < now - past || s.midi === null) {
        prev = null;
        continue;
      }
      if (prev && s.t - prev.t < 0.1 && Math.abs(s.midi - prev.m) <= MAX_JUMP) {
        const i = noteAt(p.notes, s.t);
        const inTune = i >= 0 && Math.abs(s.midi - p.notes[i].midi) <= tol;
        g.strokeStyle = inTune ? "#3ecf8e" : "#e8e9ee";
        g.beginPath();
        g.moveTo(x(prev.t), y(prev.m));
        g.lineTo(x(s.t), y(s.midi));
        g.stroke();
      }
      prev = { t: s.t, m: s.midi };
    }

    g.strokeStyle = "rgba(255,255,255,0.6)";
    g.lineWidth = 1.5 * dpr;
    g.beginPath();
    g.moveTo(w * NOW_X, 0);
    g.lineTo(w * NOW_X, h);
    g.stroke();
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.roundRect(x, y, w, h, rr);
}
