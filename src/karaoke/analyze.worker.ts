import type { Heard, Lyrics } from "./align-lyrics";
import { analyze, analyzePart, analyzeWithLyrics, type Part, voicePitch } from "./analyze";
import { applyGrid } from "./grid";
import { findHarmony } from "./harmony";
import { detectBeats } from "./tempo";

export interface AnalysisRequest {
  samples: Float32Array;
  sampleRate: number;
  /** Makes a note for every syllable, as in analyzeWithLyrics. */
  sung?: { lyrics: Lyrics; heard: Heard };
  /** The backing at the same rate and on the same timeline: its drums and bass mark the beat more clearly. */
  backing?: Float32Array;
  /** Finds the pitch and nothing else, as voicePitch does. */
  pitchOnly?: boolean;
  /** Places lyrics in a part of the song and does nothing else, as analyzePart does. */
  part?: Part;
}

// Typed loosely: the project compiles against the DOM lib, not the WebWorker one.
const scope = self as unknown as {
  onmessage: (e: MessageEvent<AnalysisRequest>) => void;
  postMessage: (m: unknown) => void;
};

function work({ samples, sampleRate, sung, backing, pitchOnly, part }: AnalysisRequest) {
  const options = { onProgress: (ratio: number) => scope.postMessage({ type: "progress", ratio }) };
  if (pitchOnly) return voicePitch(samples, sampleRate, options);
  if (part) return analyzePart(samples, sampleRate, part, options);
  const found = sung
    ? analyzeWithLyrics(samples, sampleRate, sung.lyrics, sung.heard, options)
    : analyze(samples, sampleRate, options);
  options.onProgress(1);
  // Without the backing, the syllables of the voice usually carry the beat well enough.
  const song = backing ? samples.map((x, i) => x + (backing[i] ?? 0)) : samples;
  const grid = applyGrid(found.notes, detectBeats(song, sampleRate), samples.length / sampleRate, "16");
  // Cells would swallow syllables sung faster than the grid, and their lyrics with them.
  const result = { ...found, notes: grid && !sung ? grid.notes : found.notes, ...(grid ? { tempo: grid.tempo } : {}) };
  return { ...result, notes: findHarmony(samples, sampleRate, result) };
}

scope.onmessage = (e) => {
  try {
    scope.postMessage({ type: "done", result: work(e.data) });
  } catch (error) {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
