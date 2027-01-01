import { fft } from "../fft";
import type { Side, Song, SongNote } from "./song";

// Finds where a second voice sings along at another pitch: what is left of the separated voice without the main
// melody. Voices in unison have nothing there; another part has a pitch of its own.

export const SIDES: Record<Side, string> = { above: "上ハモ", below: "下ハモ", both: "上下ハモ" };

/** The name of a side, or less of it where there is little room. */
export const sideName = (side: Side, room: number, needed: number) => (room < needed ? SIDES[side].replace("ハモ", "") : SIDES[side]);

/** Notes in a row with harmony on the same side. */
export interface HarmonySpan {
  first: number;
  last: number;
  start: number;
  end: number;
  side: Side;
}

/** A rest as long as this, in seconds, ends a span. */
const LONG_REST = 4;
/** After a rest longer than this, another part comes in or stops more easily. */
const PHRASE_REST = 0.3;

export function harmonySpans(notes: SongNote[]): HarmonySpan[] {
  const out: HarmonySpan[] = [];
  notes.forEach((n, i) => {
    if (!n.harmony) return;
    const last = out[out.length - 1];
    if (last?.last === i - 1 && last.side === n.harmony && n.start - last.end < LONG_REST) [last.last, last.end] = [i, n.end];
    else out.push({ first: i, last: i, start: n.start, end: n.end, side: n.harmony });
  });
  return out;
}

const WINDOW_SEC = 0.128;
const HOP_SEC = 0.02;
const FFT_SIZE = 16384;
/** Hz. Nothing above is looked at, and the main voice is not taken out above `MAIN_TOP`. */
const TOP = 8000;
const MAIN_TOP = 5000;
const BOTTOM = 90;
const HARMONICS = 10;
const weight = (k: number) => 0.85 ** (k - 1);
/**
 * Pitches the second voice may have, in Hz, 20 cents apart. They follow the tuning of the song: its high harmonics are
 * only met by a pitch that is nearly right.
 */
const STEPS = 5; // in a semitone
const candidates = (offsetCents: number) => Array.from({ length: 41 * STEPS }, (_, j) => 440 * 2 ** ((44 + j / STEPS + offsetCents / 100 - 69) / 12));

/** What is heard at one moment: the main pitch, the strongest other one (MIDI), and how strong that is next to the main one. */
interface Moment {
  t: number;
  main: number;
  second: number;
  ratio: number;
}

type Melody = Pick<Song, "notes" | "contour" | "hop" | "offsetCents">;

/** The main pitch around `t` if it is steady enough for its overtones to be taken out. */
function steadyPitch({ contour, hop }: Melody, t: number): number | null {
  const from = Math.trunc((t - 0.04) / hop);
  const count = Math.round(0.09 / hop);
  const v = contour.slice(Math.max(0, from), Math.max(0, from + count)).filter((m) => m !== null).sort((a, b) => a - b);
  if (v.length < count * 0.75 || v[v.length - 1] - v[0] > 0.6) return null;
  return (v[v.length >> 1] + v[(v.length - 1) >> 1]) / 2;
}

function listen(samples: Float32Array, rate: number, song: Melody, onProgress?: (ratio: number) => void): Moment[] {
  const size = Math.round(WINDOW_SEC * rate);
  const shape = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
  const bin = rate / FFT_SIZE;
  const bins = Math.min(FFT_SIZE / 2, Math.floor(TOP / bin));
  const reach = Math.round(4 / bin); // how far off, in bins, a peak still counts for a candidate
  const pitches = candidates(song.offsetCents);
  const places = pitches.map((f) => Array.from({ length: HARMONICS }, (_, k) => Math.round((f * (k + 1)) / bin)).filter((b) => b < bins));
  const [re, im] = [new Float64Array(FFT_SIZE), new Float64Array(FFT_SIZE)];
  const level = new Float64Array(bins);
  const peaks = new Float64Array(bins);
  const out: Moment[] = [];
  const frames = Math.floor((samples.length / rate - WINDOW_SEC) / HOP_SEC);
  for (let i = 0; i < frames; i++) {
    if (i % 500 === 0) onProgress?.(i / frames);
    const t = i * HOP_SEC + WINDOW_SEC / 2;
    const main = steadyPitch(song, t);
    if (main === null) continue;
    re.fill(0);
    im.fill(0);
    const from = Math.round(i * HOP_SEC * rate);
    for (let j = 0; j < size; j++) re[j] = (samples[from + j] ?? 0) * shape[j];
    fft(re, im, false);
    for (let b = 0; b < bins; b++) level[b] = b * bin < BOTTOM ? 0 : Math.hypot(re[b], im[b]) ** 0.6;

    const f0 = 440 * 2 ** ((main - 69) / 12);
    let own = 0;
    for (let k = 1; k * f0 < MAIN_TOP; k++) {
      if (k <= HARMONICS) {
        const at = Math.round((k * f0) / bin);
        let top = 0;
        for (let b = Math.max(0, at - reach); b <= at + reach && b < bins; b++) top = Math.max(top, level[b]);
        own += top * weight(k);
      }
    }
    for (let k = 1; k * f0 < MAIN_TOP; k++) {
      const wide = Math.max(28, k * f0 * (2 ** (55 / 1200) - 1));
      level.fill(0, Math.max(0, Math.floor((k * f0 - wide) / bin)), Math.ceil((k * f0 + wide) / bin) + 1);
    }
    peaks.fill(0);
    for (let b = 1; b < bins - 1; b++) {
      if (!level[b] || level[b] < level[b - 1] || level[b] < level[b + 1]) continue;
      for (let d = Math.max(0, b - reach); d <= b + reach && d < bins; d++) peaks[d] = Math.max(peaks[d], level[b]);
    }
    let [best, found] = [0, -1];
    pitches.forEach((f, j) => {
      // It must have its own first or second harmonic, and not be the main voice itself.
      if (Math.abs(1200 * Math.log2(f / f0)) < 150 || (!peaks[places[j][0]] && !peaks[places[j][1]])) return;
      const sum = places[j].reduce((a, b, k) => a + peaks[b] * weight(k + 1), 0);
      if (sum > best) [best, found] = [sum, j];
    });
    // A voice with a weak fundamental looks like one an octave higher, but that one would not have the harmonic in between.
    const lower = found - 12 * STEPS;
    if (lower >= 0 && peaks[places[lower][2]] > 0.15 * peaks[places[lower][1]]) found = lower;
    out.push({ t, main, second: found < 0 ? main : 69 + 12 * Math.log2(pitches[found] / 440), ratio: best / (own + 1e-9) });
  }
  return out;
}

/** Steps another part sings away from the melody, within an octave: thirds, a fourth, a fifth and sixths. */
const PARTS = [3, 4, 5, 7, 8, 9];
const mod12 = (v: number) => ((v % 12) + 12) % 12;

interface Evidence {
  /** 0 to 1. */
  score: number;
  up: number;
  down: number;
}

/** How much speaks for another part on each note; null where too little can be heard. */
function judge(moments: Moment[], { notes, offsetCents }: Melody): (Evidence | null)[] {
  let from = 0;
  return notes.map((n, i) => {
    while (from < moments.length && moments[from].t <= n.start + 0.05) from++;
    const own: Moment[] = [];
    for (let k = from; k < moments.length && moments[k].t < n.end - 0.03; k++) {
      // Off its note, the main voice would be taken for another one.
      if (Math.abs(moments[k].main - offsetCents / 100 - n.midi) < 0.8) own.push(moments[k]);
    }
    if (own.length < 4) return null;
    const steps = own.map((m) => Math.round(m.second - offsetCents / 100 - n.midi));
    // In which octave it is heard is not to be relied on, so only the step within the octave counts.
    const shares = PARTS.map((p) => ({ p, share: steps.filter((s) => mod12(s) === p).length / steps.length })).sort((a, b) => b.share - a.share);
    const ratios = own.map((m) => m.ratio).sort((a, b) => a - b);
    const loud = ratios[ratios.length >> 1] >= 0.18;
    // The note before may ring on.
    const before = notes[i - 1];
    const echo = before && n.start - before.end < PHRASE_REST && mod12(before.midi - n.midi) === shares[0].p;
    let [up, down] = [0, 0];
    for (const p of PARTS) {
      // The same pitch in two octaves is one voice, in the octave where it is heard more. Further away than an octave
      // it would more likely be an overtone than a part, so that says nothing about the side.
      const [over, under] = [p, p - 12].map((step) => steps.filter((s) => s === step).length);
      if (over > under) up += over + under;
      else down += over + under;
    }
    return { score: loud ? (shares[0].share + shares[1].share / 2) * (echo ? 0.5 : 1) : 0, up, down };
  });
}

/** Whether each note has harmony: the likeliest course with few changes, which come more easily after a rest. */
function courseOf(evidence: (Evidence | null)[], notes: SongNote[]): boolean[] {
  let cost = [0, 0];
  const back = notes.map((n, i) => {
    const e = evidence[i];
    const p = e ? Math.min(0.93, Math.max(0.07, e.score - 0.08)) : 0.5;
    const much = e ? Math.min(1.5, (n.end - n.start) / 0.4) : 0;
    const rest = i ? n.start - notes[i - 1].end : LONG_REST;
    const change = rest >= LONG_REST ? 0 : rest > PHRASE_REST ? 1.8 : 3.2;
    const came = [0, 1].map((s) => (cost[1 - s] + change < cost[s] ? 1 - s : s));
    cost = [0, 1].map((s) => cost[came[s]] + (came[s] === s ? 0 : change) - Math.log(s ? p : 1 - p) * much);
    return came;
  });
  let s = cost[1] < cost[0] ? 1 : 0;
  const out: boolean[] = [];
  for (let i = notes.length - 1; i >= 0; i--) {
    out[i] = s === 1;
    s = back[i][s];
  }
  return out;
}

/** On which side the other part is, for notes in a row that have one: it seldom changes. Null if nothing tells. */
function sidesOf(own: (Evidence | null)[]): Side[] | null {
  const kinds: Side[] = ["below", "above", "both"]; // parts are mostly below
  if (!own.some((e) => e && e.up + e.down)) return null;
  let cost = [0, 0, 0];
  const back = own.map((e, i) => {
    const heard = e ? e.up + e.down : 0;
    const [up, down] = heard ? [e!.up / heard, e!.down / heard] : [0, 0];
    // Only the strongest part is heard at a time, so two of them share the moments; less than 0.3 is taken for errors.
    const against = heard ? [up, down, 0.75 * (1 - 2 * Math.min(up, down))] : [0, 0, 0];
    const best = cost.indexOf(Math.min(...cost));
    const came = cost.map((c, s) => (i && cost[best] + 2.5 < c ? best : s));
    cost = came.map((from, s) => cost[from] + (from === s ? 0 : 2.5) + against[s] * Math.min(1.5, heard / 10));
    return came;
  });
  let s = cost.indexOf(Math.min(...cost));
  const out: Side[] = [];
  for (let i = own.length - 1; i >= 0; i--) {
    out[i] = kinds[s];
    s = back[i][s];
  }
  return out;
}

/** The notes with the harmony that is found in the voice; whatever was set before is forgotten. */
export function findHarmony(samples: Float32Array, rate: number, song: Melody, onProgress?: (ratio: number) => void): SongNote[] {
  const evidence = judge(listen(samples, rate, song, onProgress), song);
  const { notes } = song;
  const sung = courseOf(evidence, notes);
  const sides: (Side | null)[] = notes.map(() => null);
  for (let a = 0; a < notes.length; a++) {
    if (!sung[a]) continue;
    let b = a;
    while (sung[b + 1] && notes[b + 1].start - notes[b].end <= PHRASE_REST) b++;
    const found = sidesOf(evidence.slice(a, b + 1));
    for (let i = a; i <= b; i++) sides[i] = found?.[i - a] ?? sides[a - 1] ?? "below";
    a = b;
  }
  return notes.map(({ harmony: _, ...n }, i) => (sides[i] ? { ...n, harmony: sides[i] } : n));
}
