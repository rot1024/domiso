// From a pitch contour to notes. All times are in seconds, `hop` is the seconds per frame.

/** The semitones a note can have. */
const LOWEST = 36;
const PITCHES = 61;
/**
 * What a new pitch costs, in seconds spent a semitone off: next to nothing where a syllable starts, and
 * much inside one, where the voice rather wobbles or slides. Without lyrics, a quick turn to another pitch
 * and back (under about 0.25 s) with no onset heard is lost by this; a lower price brings wobbles back as notes.
 */
const CHANGE_AT_START = 0.01;
const CHANGE_INSIDE = 0.15;
/** A shorter piece of a syllable is the way to the next pitch or from the last one, not a note. */
export const SHORTEST_SEC = 0.09;

const AROUND_SEC = 1;
const BESIDE_SEC = 0.3;
const APART_SEC = 1.5;
const ALONE_SEC = 0.8;
const LEAST_VOICE = 0.25;

/** One pitch held: [from, to) in frames. */
export interface Piece {
  from: number;
  to: number;
  midi: number;
}

export function percentile(xs: ArrayLike<number>, share: number): number {
  const s = Float64Array.from(xs).sort();
  if (!s.length) return NaN;
  const at = (s.length - 1) * share;
  const i = Math.floor(at);
  return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (at - i);
}

/** Loudness per frame, in dB against the loud parts of the recording. */
export function levelDb(samples: Float32Array, sampleRate: number, hopSamples: number, frames: number): Float64Array {
  const half = Math.round(0.015 * sampleRate);
  const db = Float64Array.from({ length: frames }, (_, i) => {
    const a = Math.max(0, i * hopSamples - half);
    const b = Math.min(samples.length, i * hopSamples + half);
    let sum = 0;
    for (let k = a; k < b; k++) sum += samples[k] * samples[k];
    return 10 * Math.log10(sum / Math.max(1, b - a) + 1e-10);
  });
  const loud = percentile(db, 0.85);
  return db.map((x) => x - loud);
}

/**
 * Per frame, whether it belongs to the singing, rather than to what else is left in the track between the
 * lines. `below`: how many dB the voice around a moment may lie under the usual loudness of this singing.
 * A single quiet syllable among louder ones stays, as its surroundings count too, and so do the consonants
 * and breaths next to what is kept.
 */
export function keptSinging(contour: (number | null)[], level: Float64Array, hop: number, below: number): boolean[] {
  const n = contour.length;
  const size = Math.round(AROUND_SEC / hop);
  const voiced = contour.map((m) => m !== null);
  if (!voiced.includes(true)) return new Array(n).fill(true);
  const around = (value: (i: number) => number) => {
    const sums = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + value(i);
    return Float64Array.from({ length: n }, (_, i) => {
      const a = i - (size >> 1);
      return sums[Math.min(n, a + size)] - sums[Math.max(0, a)];
    });
  };
  const count = around((i) => (voiced[i] ? 1 : 0));
  const loud = around((i) => (voiced[i] ? 10 ** (level[i] / 10) : 0)).map(
    (p, i) => 10 * Math.log10(p / Math.max(1, count[i]) + 1e-9),
  );
  const ofVoice = loud.filter((_, i) => voiced[i]);
  // What is far too quiet in any case must not pull the usual loudness down.
  const floor = percentile(ofVoice, 0.9) - 20;
  const usual = percentile(ofVoice.filter((x) => x > floor), 0.5);
  const sung = voiced.map((v, i) => v && loud[i] > usual - below && count[i] > size * LEAST_VOICE);
  // A short sound far from all others is no line of a song.
  const at = sung.flatMap((s, i) => (s ? [i] : []));
  for (let a = 0, b = 1; b <= at.length; b++) {
    if (b < at.length && (at[b] - at[b - 1]) * hop <= APART_SEC) continue;
    if ((b - a) * hop < ALONE_SEC) for (let k = a; k < b; k++) sung[at[k]] = false;
    a = b;
  }
  const reach = Math.round(BESIDE_SEC / hop);
  const out: boolean[] = new Array(n).fill(false);
  sung.forEach((s, i) => s && out.fill(true, Math.max(0, i - reach), i + reach + 1));
  return out;
}

/**
 * The semitone sung in every frame: close to the pitch, with few changes, and those rather where a
 * syllable starts. `contour` is free of the recording's tuning offset; `starts` are frames.
 */
export function semitoneSteps(contour: (number | null)[], starts: number[], hop: number): number[] {
  const n = contour.length;
  if (!n) return [];
  const price = new Float64Array(n).fill(CHANGE_INSIDE);
  for (const s of starts) price[Math.max(0, Math.min(n - 1, s))] = CHANGE_AT_START;
  const cost = (i: number, k: number) => {
    const m = contour[i];
    return m === null ? 0 : Math.min(Math.max(Math.abs(m - LOWEST - k) - 0.15, 0), 1.2) * hop;
  };
  const best = Float64Array.from({ length: PITCHES }, (_, k) => cost(0, k));
  const came = new Uint8Array(n * PITCHES);
  const lowest = () => best.reduce((a, x, k) => (x < best[a] ? k : a), 0);
  for (let i = 1; i < n; i++) {
    const from = lowest();
    const jump = best[from] + price[i];
    for (let k = 0; k < PITCHES; k++) {
      came[i * PITCHES + k] = best[k] <= jump ? k : from;
      best[k] = Math.min(best[k], jump) + cost(i, k);
    }
  }
  const out = new Array<number>(n);
  let k = lowest();
  for (let i = n - 1; i >= 0; i--) {
    out[i] = LOWEST + k;
    k = came[i * PITCHES + k];
  }
  return out;
}

/**
 * The pitches sung on one syllable, from the steps of its frames. `oneSyllable`: it is known to be a single
 * one, from lyrics; what onsets cut may hold several, and a leap of an octave between them.
 */
export function piecesOf(steps: number[], from: number, to: number, hop: number, oneSyllable = false): Piece[] {
  let pieces: Piece[] = [];
  for (let i = from; i < to; i++) {
    const last = pieces[pieces.length - 1];
    if (last && last.midi === steps[i]) last.to = i + 1;
    else pieces.push({ from: i, to: i + 1, midi: steps[i] });
  }
  while (pieces.length > 1) {
    let j = 0;
    pieces.forEach((p, i) => {
      if (p.to - p.from < pieces[j].to - pieces[j].from) j = i;
    });
    if ((pieces[j].to - pieces[j].from) * hop >= SHORTEST_SEC - 1e-9) break;
    const [gone] = pieces.splice(j, 1);
    if (j < pieces.length) pieces[j].from = gone.from;
    else pieces[j - 1].to = gone.to;
  }
  // Nobody jumps by an octave within a syllable; where the voice fades away, it is easily heard like that.
  for (let i = 1; i < pieces.length; i++) {
    if (oneSyllable && Math.abs(pieces[i].midi - pieces[i - 1].midi) === 12) pieces[i].midi = pieces[i - 1].midi;
  }
  pieces = pieces.filter((p, i) => i === 0 || p.midi !== pieces[i - 1].midi);
  pieces.forEach((p, i) => (p.to = pieces[i + 1]?.from ?? to));
  return pieces;
}

/** Whether the pitch of a piece is not what was sung for most of it. */
export function isUnsure(contour: (number | null)[], p: Piece): boolean {
  const near = contour.slice(p.from, p.to).filter((m) => m !== null && Math.abs(m - p.midi) < 0.6);
  return near.length < (p.to - p.from) / 2;
}
