import { draftNotes, type Heard, type Lyrics } from "./align-lyrics";
import { keptSinging, levelDb, percentile, piecesOf, semitoneSteps } from "./listen";
import { trackPitch } from "./pyin";
import type { SongNote } from "./song";
import { syllableOnsets } from "./syllables";

/** Analysis frame step in seconds. The contour is stored at this resolution. */
export const HOP = 0.01;
/** Frames whose loudness is below this share of the recording's loud level are not singing. */
const QUIET_SHARE = 0.08;
const QUIET_RMS = 0.005;
/** Unvoiced gaps up to this long are bridged when the pitch on both sides is close. */
const MAX_GAP_FRAMES = 8;
const MIN_NOTE_SEC = 0.08;
/** A voiced consonant is shorter than this, and this much (dB) quieter than the vowels around it. */
const CONSONANT_SEC = 0.15;
const CONSONANT_DIP = 5;
/** With lyrics, what is this much (dB) quieter than the singing usually is and has no words is left out. */
const USUAL_BELOW = 5;

export interface Analysis {
  /** MIDI pitch per frame (see `hop`), null where there is no voice. Not offset-corrected. */
  contour: (number | null)[];
  /**
   * Seconds per contour frame. Frames step by a whole number of samples, so this is close to HOP but
   * not equal (22050 Hz × 10 ms = 220.5, rounded to 221 samples = 10.023 ms): using HOP would put
   * notes 0.23 % early, 0.4 s by 3 minutes.
   */
  hop: number;
  /** Set when beats were found (and the notes snapped to them, unless they follow lyrics). */
  tempo?: { bpm: number; beats: number[]; division: number };
  /** How far the whole recording sits from equal temperament (A=440), in cents. */
  offsetCents: number;
  notes: SongNote[];
}

export interface Options {
  onProgress?: (ratio: number) => void;
  /**
   * Leaves out what is this many dB quieter than the singing usually is, such as a backing that was not
   * fully removed between the lines. Without lyrics it is off unless given, as quiet verses would go too.
   */
  ignoreBelow?: number;
}

/** Turns a mono vocal recording into a pitch contour and semitone-quantized notes. */
export function analyze(samples: Float32Array, sampleRate: number, options: Options = {}): Analysis {
  const { raw, hopSamples, hop } = track(samples, sampleRate, options);
  let contour = loudOnly(raw, samples, sampleRate, hopSamples);
  const level = levelDb(samples, sampleRate, hopSamples, contour.length);
  if (options.ignoreBelow !== undefined) {
    const on = keptSinging(contour, level, hop, options.ignoreBelow);
    contour = contour.map((m, i) => (on[i] ? m : null));
  }
  contour = bridgeGaps(contour);
  const offsetCents = tuningOffset(contour);
  // Pitch alone joins a repeated note into one; syllable onsets split it where it is sung again.
  const sung = segment(contour, offsetCents / 100, hop, syllableOnsets(samples, sampleRate));
  const notes = joinConsonants(sung, level, hop);
  return { contour: contour.map(round2), hop, offsetCents, notes };
}

/** Microphones are left at their own level, which may be far lower than that of a finished recording. */
const LEVEL = 0.5;
const MOST_GAIN = 100;

/** The pitch alone, of a voice recorded with a microphone. `samples` are made louder in place. */
export function voicePitch(samples: Float32Array, sampleRate: number, options: Options = {}): Pick<Analysis, "contour" | "hop"> {
  // The peaks of every 50 ms, so that a knock on the microphone does not count for the whole. Where nothing was recorded there is
  // no sound at all, which tells nothing about how loud the voice is.
  const step = Math.round(sampleRate * 0.05);
  const peaks: number[] = [];
  for (let i = 0; i < samples.length; i += step) {
    let peak = 0;
    for (let j = i; j < Math.min(samples.length, i + step); j++) peak = Math.max(peak, Math.abs(samples[j]));
    if (peak) peaks.push(peak);
  }
  const loud = percentile(peaks, 0.95);
  const gain = peaks.length ? Math.min(MOST_GAIN, LEVEL / loud) : 1;
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  const { raw, hopSamples, hop } = track(samples, sampleRate, options);
  return { contour: bridgeGaps(loudOnly(raw, samples, sampleRate, hopSamples, true)).map(round2), hop };
}

/**
 * Like analyze, but with a note (or more) for every syllable of the lyrics, placed where a phoneme model
 * heard it. `doubts` has the index of every note that may be wrong, and why.
 */
export function analyzeWithLyrics(
  samples: Float32Array,
  sampleRate: number,
  lyrics: Lyrics,
  heard: Heard,
  options: Options = {},
): Analysis & { lines: { start: number; end: number; text: string }[]; doubts: { note: number; why: "time" | "pitch" }[] } {
  const { raw, hopSamples, hop } = track(samples, sampleRate, options);
  if (raw.every((m) => m === null)) throw new Error("声が見つかりませんでした");
  const offsetCents = tuningOffset(raw);
  const level = levelDb(samples, sampleRate, hopSamples, raw.length);
  const flat = raw.map((m) => (m === null ? null : m - offsetCents / 100));
  const draft = draftNotes(flat, level, hop, lyrics, heard, options.ignoreBelow ?? USUAL_BELOW);
  const contour = raw.map((m, i) => (draft.singing[i] ? round2(m) : null));
  return { contour, hop, offsetCents, notes: draft.notes, lines: draft.lines, doubts: draft.doubts };
}

/** A part of a song, in frames of its contour, that is to get other lyrics. */
export interface Part {
  lyrics: Lyrics;
  /** What was heard from the beginning of the part on. */
  heard: Heard;
  first: number;
  frames: number;
  /** Of the whole song, which a few lines would not tell as well. */
  offsetCents: number;
}
export type Fitted = Pick<Analysis, "contour" | "notes"> & Pick<ReturnType<typeof analyzeWithLyrics>, "lines" | "doubts">;

/** Like analyzeWithLyrics, for a part of the song alone. `samples` are all of it, and times count from its beginning. */
export function analyzePart(samples: Float32Array, sampleRate: number, { lyrics, heard, first, frames, offsetCents }: Part, { onProgress }: Options = {}): Fitted {
  const hopSamples = Math.round(sampleRate * HOP);
  const hop = hopSamples / sampleRate;
  // With a little of what is around it, as the pitch at the very edge is hard to tell.
  const before = Math.min(first, 50);
  const near = trackPitch(samples.subarray((first - before) * hopSamples, (first + frames + 50) * hopSamples), sampleRate, hopSamples, onProgress, samples);
  const raw = Array.from({ length: frames }, (_, i) => near[before + i] ?? null);
  if (raw.every((m) => m === null)) throw new Error("この範囲には声が見つかりませんでした");
  // In relation to the whole song, as when all of it was transcribed.
  const level = levelDb(samples, sampleRate, hopSamples, Math.max(first + frames, Math.floor(samples.length / hopSamples))).slice(first, first + frames);
  const flat = raw.map((m) => (m === null ? null : m - offsetCents / 100));
  const draft = draftNotes(flat, level, hop, lyrics, heard, USUAL_BELOW);
  const at = <T extends { start: number; end: number }>(x: T): T => ({ ...x, start: x.start + first * hop, end: x.end + first * hop });
  return { contour: raw.map((m, i) => (draft.singing[i] ? round2(m) : null)), notes: draft.notes.map(at), lines: draft.lines.map(at), doubts: draft.doubts };
}

const round2 = (m: number | null) => (m === null ? null : Math.round(m * 100) / 100);

function track(samples: Float32Array, sampleRate: number, { onProgress }: Options) {
  const hopSamples = Math.round(sampleRate * HOP);
  return { raw: trackPitch(samples, sampleRate, hopSamples, onProgress), hopSamples, hop: hopSamples / sampleRate };
}

function loudOnly(contour: (number | null)[], samples: Float32Array, sampleRate: number, hopSamples: number, inPart = false): (number | null)[] {
  const loud = loudFrames(samples, sampleRate, hopSamples, contour.length, inPart);
  return contour.map((m, i) => (loud[i] ? m : null));
}

/** The voice threshold adapts to the recording (`inPart`: to what there is of it): a fraction of its loud level, above the noise floor. */
function loudFrames(samples: Float32Array, sampleRate: number, hopSamples: number, frames: number, inPart: boolean): boolean[] {
  const half = Math.round(sampleRate * 0.015);
  const rms = Float32Array.from({ length: frames }, (_, i) => {
    let sum = 0;
    const a = Math.max(0, i * hopSamples - half);
    const b = Math.min(samples.length, i * hopSamples + half);
    for (let j = a; j < b; j++) sum += samples[j] * samples[j];
    return Math.sqrt(sum / Math.max(1, b - a));
  });
  const sorted = (inPart ? rms.filter((x) => x > 0) : Float32Array.from(rms)).sort();
  const threshold = Math.max(QUIET_RMS, (sorted[Math.floor(sorted.length * 0.95)] ?? 0) * QUIET_SHARE);
  return Array.from(rms, (x) => x >= threshold);
}

function bridgeGaps(xs: (number | null)[]): (number | null)[] {
  const out = [...xs];
  let i = 0;
  while (i < out.length) {
    if (out[i] !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < out.length && out[j] === null) j++;
    const before = out[i - 1];
    const after = out[j];
    if (before != null && after != null && j - i <= MAX_GAP_FRAMES && Math.abs(before - after) < 1.5) {
      for (let k = i; k < j; k++) out[k] = before + ((after - before) * (k - i + 1)) / (j - i + 1);
    }
    i = j;
  }
  return out;
}

/** Circular mean of the fractional part of every voiced frame: the singer's overall tuning. */
export function tuningOffset(contour: (number | null)[]): number {
  let s = 0;
  let c = 0;
  for (const m of contour) {
    if (m === null) continue;
    s += Math.sin(2 * Math.PI * m);
    c += Math.cos(2 * Math.PI * m);
  }
  if (s === 0 && c === 0) return 0;
  return Math.round((Math.atan2(s, c) / (2 * Math.PI)) * 100);
}

/**
 * A voiced consonant (m, n, …) before a new pitch starts its syllable on the old one, which looks like a
 * short note sung again. It is no note of its own: the note before lasts until the new pitch.
 */
export function joinConsonants(notes: SongNote[], level: Float64Array, hop: number): SongNote[] {
  const loud = (n: SongNote) => percentile(level.subarray(Math.round(n.start / hop), Math.round(n.end / hop)), 0.5);
  const out: SongNote[] = [];
  notes.forEach((n, i) => {
    const prev = out[out.length - 1];
    const next = notes[i + 1];
    const between =
      prev && next && prev.midi === n.midi && next.midi !== n.midi && n.start - prev.end < hop / 2 && next.start - n.end < hop / 2;
    if (between && n.end - n.start < CONSONANT_SEC && loud(n) < Math.min(loud(prev), loud(next)) - CONSONANT_DIP) prev.end = n.end;
    else out.push({ ...n });
  });
  return out;
}

/**
 * Splits voiced runs into notes, each on a semitone: where a syllable starts (`onsets`, in seconds), and
 * where the pitch goes to another one to stay.
 */
export function segment(contour: (number | null)[], offsetSemis: number, hop = HOP, onsets: number[] = []): SongNote[] {
  const flat = contour.map((m) => (m === null ? null : m - offsetSemis));
  // Syllables as [from, to) in frames: voiced runs, cut at the onsets inside them.
  const least = Math.round(MIN_NOTE_SEC / hop);
  const at = onsets.map((t) => Math.round(t / hop));
  const syllables: [number, number][] = [];
  for (let i = 0; i < flat.length; i++) {
    if (flat[i] === null) continue;
    let to = i;
    while (to < flat.length && flat[to] !== null) to++;
    let from = i;
    for (const o of at) {
      if (o <= from + least || o >= to - least) continue;
      syllables.push([from, o]);
      from = o;
    }
    syllables.push([from, to]);
    i = to;
  }
  const steps = semitoneSteps(flat, syllables.map(([from]) => from), hop);
  return syllables
    .filter(([from, to]) => to - from >= least)
    .flatMap(([from, to]) => piecesOf(steps, from, to, hop))
    .map((p) => ({ start: p.from * hop, end: p.to * hop, midi: p.midi }));
}
