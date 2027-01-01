import { PitchDetector } from "pitchy";
import { fft } from "../fft";
import { analyzeFrame } from "../pitch";
import { freqToMidi } from "../theory";

// Probabilistic YIN (Mauch & Dixon 2014), with the settings librosa uses: every frame gives several
// candidates with probabilities, and the path through them that makes sense as a whole is taken.
// A detector that decides frame by frame mistakes the octave far more often.

const MIN_FREQ = 70;
const MAX_FREQ = 1200;
/** Samples looked at for one value. */
const FRAME = 1024;
/** Room for a frame shifted against itself without wrapping around. */
const FFT_SIZE = 2048;
const THRESHOLDS = 100;
/** Steps of the pitch grid per semitone. */
const PER_SEMITONE = 10;
/** Probability given to the best candidate when no threshold accepts it. */
const NO_TROUGH = 0.01;
/** Probability of going from voiced to unvoiced, or back, in one frame. */
const SWITCH = 0.01;
/** Octaves per second the pitch may move at most. */
const MAX_OCTAVES_PER_SEC = 35.92;

/** The pitch is an octave too low when it is this much (dB) weaker than its octave. */
const WEAK_DB = 40;
const OCTAVE_WINDOW_SEC = 0.064;

/**
 * Pitch (MIDI) of a voice every `hopSamples`, null where there is none. Value i is at i × hopSamples.
 * Made for about 22050 Hz: two periods of the lowest pitch must fit FRAME samples.
 * `whole`: what the samples are a part of, if they are. A few seconds alone do not tell the range of the voice.
 */
export function trackPitch(
  samples: Float32Array,
  sampleRate: number,
  hopSamples: number,
  onProgress?: (ratio: number) => void,
  whole = samples,
): (number | null)[] {
  const frames = Math.floor(samples.length / hopSamples);
  const range = voiceRange(whole, sampleRate);
  if (!range || !frames) return new Array(frames).fill(null);
  const [low, high] = range;
  const minLag = Math.max(2, Math.floor(sampleRate / high));
  const maxLag = Math.min(FRAME / 2 - 2, Math.ceil(sampleRate / low));
  const bins = Math.floor(12 * PER_SEMITONE * Math.log2(high / low)) + 1;
  const candidates = candidateFinder(samples, minLag, maxLag);

  // How many bins the pitch may move in a frame, either way. Within 60, a link fits in a byte.
  const semitones = Math.max(1, Math.round((MAX_OCTAVES_PER_SEC * 12 * hopSamples) / sampleRate));
  const reach = Math.min(60, Math.round((semitones * PER_SEMITONE) / 2));
  const move = Float64Array.from({ length: 2 * reach + 1 }, (_, k) =>
    Math.log((reach + 1 - Math.abs(k - reach)) / (reach + 1) ** 2),
  );
  const stay = Math.log(1 - SWITCH);
  const change = Math.log(SWITCH);
  let voiced = new Float64Array(bins).fill(-Math.log(2 * bins));
  let unvoiced = voiced.slice();
  // One byte per state: where it came from, as (offset in bins + reach) × 2 + (1 when from unvoiced).
  const cameV = new Uint8Array(frames * bins);
  const cameU = new Uint8Array(frames * bins);
  const observed = new Float64Array(bins);

  const step = (from: Float64Array, other: Float64Array, came: Uint8Array, row: number) => {
    const out = new Float64Array(bins);
    const best = new Float64Array(bins);
    for (let j = 0; j < bins; j++) best[j] = Math.max(from[j] + stay, other[j] + change);
    for (let j = 0; j < bins; j++) {
      let top = -Infinity;
      let at = j;
      for (let i = Math.max(0, j - reach), end = Math.min(bins - 1, j + reach); i <= end; i++) {
        const v = best[i] + move[i - j + reach];
        if (v > top) {
          top = v;
          at = i;
        }
      }
      out[j] = top;
      const switched = other[at] + change > from[at] + stay ? 1 : 0;
      came[row + j] = (at - j + reach) * 2 + switched;
    }
    return out;
  };

  for (let i = 0; i < frames; i++) {
    observed.fill(0);
    let sum = 0;
    for (const [lag, p] of candidates(i * hopSamples - FRAME / 2)) {
      const bin = Math.round(12 * PER_SEMITONE * Math.log2(sampleRate / lag / low));
      observed[Math.max(0, Math.min(bins - 1, bin))] += p;
      sum += p;
    }
    if (i > 0) {
      const v = step(voiced, unvoiced, cameV, i * bins);
      const u = step(unvoiced, voiced, cameU, i * bins);
      voiced = v;
      unvoiced = u;
    }
    const none = Math.log(Math.max(0, 1 - sum) / bins + 1e-300);
    for (let j = 0; j < bins; j++) {
      voiced[j] += Math.log(observed[j] + 1e-300);
      unvoiced[j] += none;
    }
    if (onProgress && i % 500 === 0) onProgress(i / frames);
  }

  let isVoiced = true;
  let bin = 0;
  let top = -Infinity;
  for (let j = 0; j < bins; j++) {
    if (voiced[j] > top) [top, bin, isVoiced] = [voiced[j], j, true];
    if (unvoiced[j] > top) [top, bin, isVoiced] = [unvoiced[j], j, false];
  }
  const base = freqToMidi(low);
  const out: (number | null)[] = new Array(frames).fill(null);
  for (let i = frames - 1; i >= 0; i--) {
    if (isVoiced) out[i] = base + bin / PER_SEMITONE;
    const link = (isVoiced ? cameV : cameU)[i * bins + bin];
    if (i === 0) break;
    bin += (link >> 1) - reach;
    if (link & 1) isVoiced = !isVoiced;
  }
  return raiseLowOctaves(out, samples, sampleRate, hopSamples);
}

/** A quick look for the range of this voice, in Hz: kept to it, the octave is seldom mistaken. */
function voiceRange(samples: Float32Array, sampleRate: number): [number, number] | null {
  const size = 1024;
  const step = Math.round(sampleRate * 0.03);
  const detector = PitchDetector.forFloat32Array(size);
  const found: number[] = [];
  for (let a = 0; a + size <= samples.length; a += step) {
    const { freq } = analyzeFrame(detector, samples.subarray(a, a + size), sampleRate, 0.85, 0.003);
    if (freq !== null) found.push(freq);
  }
  if (!found.length) return null;
  found.sort((a, b) => a - b);
  const at = (share: number) => found[Math.round((found.length - 1) * share)];
  return [Math.max(MIN_FREQ, at(0.03) / 1.3), Math.min(MAX_FREQ, at(0.97) * 1.3)];
}

/** Gives the possible periods (samples) of the sound from a sample on, with their probabilities. */
function candidateFinder(samples: Float32Array, minLag: number, maxLag: number) {
  // How likely each threshold is the right one: a beta distribution (2, 18).
  const cdf = (x: number) => 1 - (1 - x) ** 18 * (1 + 18 * x);
  const prior = Float64Array.from({ length: THRESHOLDS }, (_, k) => cdf((k + 1) / THRESHOLDS) - cdf(k / THRESHOLDS));
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const yin = new Float64Array(maxLag + 2);
  const at = (i: number) => samples[i] ?? 0;

  return (start: number): [number, number][] => {
    // Autocorrelation, as the inverse transform of the power spectrum.
    im.fill(0);
    re.fill(0, FRAME);
    for (let i = 0; i < FRAME; i++) re[i] = at(start + i);
    fft(re, im, false);
    for (let k = 0; k < FFT_SIZE; k++) {
      re[k] = re[k] * re[k] + im[k] * im[k];
      im[k] = 0;
    }
    fft(re, im, true);
    const energy = re[0] / FFT_SIZE;
    if (energy < 1e-9) return [];

    // YIN's difference, divided by its mean over all shorter lags. As in librosa, only the energy the shift
    // pushes out at the start is taken off, not that at the end. So longer lags look worse than they are,
    // which keeps two periods from passing for one: taking off both gave many notes an octave too low.
    let head = 0;
    let sum = 0;
    yin[0] = 1;
    for (let lag = 1; lag <= maxLag + 1; lag++) {
      head += at(start + lag - 1) ** 2;
      const diff = 2 * (energy - re[lag] / FFT_SIZE) - head;
      sum += diff;
      yin[lag] = sum > 0 ? (diff * lag) / sum : 1;
    }

    const troughs: number[] = [];
    let best = minLag;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (yin[lag] < yin[best]) best = lag;
      if (yin[lag] < yin[lag - 1] && yin[lag] <= yin[lag + 1]) troughs.push(lag);
    }
    if (!troughs.length) return [];
    const p = new Float64Array(troughs.length);
    let missed = 0;
    for (let k = 0; k < THRESHOLDS; k++) {
      const below: number[] = [];
      for (let i = 0; i < troughs.length; i++) if (yin[troughs[i]] < (k + 1) / THRESHOLDS) below.push(i);
      if (!below.length) {
        missed += prior[k];
        continue;
      }
      // Shorter periods are more likely: a multiple of the period fits as well.
      const scale = (1 - Math.exp(-2)) / (1 - Math.exp(-2 * below.length));
      below.forEach((i, rank) => (p[i] += prior[k] * scale * Math.exp(-2 * rank)));
    }
    const lowest = troughs.reduce((a, t, i) => (yin[t] < yin[troughs[a]] ? i : a), 0);
    p[lowest] += NO_TROUGH * missed;
    return troughs.flatMap((lag, i): [number, number][] => {
      if (!p[i]) return [];
      const [a, b, c] = [yin[lag - 1], yin[lag], yin[lag + 1]];
      const bend = a - 2 * b + c;
      return [[lag + (bend > 0 ? Math.max(-1, Math.min(1, (a - c) / (2 * bend))) : 0), p[i]]];
    });
  };
}

/**
 * Raises what was read an octave too low: there is next to no sound at the pitch itself, only at twice
 * its frequency. A stretch of voice without a jump is judged as a whole, so that no note changes its
 * octave on the way.
 */
export function raiseLowOctaves(
  contour: (number | null)[],
  samples: Float32Array,
  sampleRate: number,
  hopSamples: number,
): (number | null)[] {
  const out = [...contour];
  const size = Math.round(sampleRate * OCTAVE_WINDOW_SEC);
  const frame = new Float64Array(size);
  const gap = (i: number) => {
    const from = i * hopSamples - (size >> 1);
    for (let k = 0; k < size; k++) {
      frame[k] = (samples[from + k] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (size - 1)));
    }
    const hz = 440 * 2 ** ((contour[i]! - 69) / 12);
    const near = (f: number) => Math.max(...[-1, 0, 1].map((k) => powerAt(frame, sampleRate, f + (k * sampleRate) / size)));
    return near(2 * hz) - near(hz);
  };
  let start = 0;
  for (let i = 1; i <= contour.length; i++) {
    const a = contour[i - 1];
    const b = contour[i];
    if (a !== null && b != null && Math.abs(a - b) <= 1) continue;
    if (a !== null) {
      const gaps: number[] = [];
      for (let k = start; k < i; k++) gaps.push(gap(k));
      gaps.sort((x, y) => x - y);
      if (gaps[gaps.length >> 1] > WEAK_DB) for (let k = start; k < i; k++) out[k] = contour[k]! + 12;
    }
    start = i;
  }
  return out;
}

/** Power (dB) of one frequency in an already windowed frame, by the Goertzel algorithm. */
function powerAt(frame: Float64Array, sampleRate: number, freq: number): number {
  const coeff = 2 * Math.cos((2 * Math.PI * freq) / sampleRate);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < frame.length; i++) {
    const s0 = frame[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return 10 * Math.log10(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2) + 1e-12);
}
