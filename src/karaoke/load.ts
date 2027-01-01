import type { Analysis, analyzeWithLyrics } from "./analyze";
import type { AnalysisRequest } from "./analyze.worker";

/** Analysis doesn't need more bandwidth than this, and a lower rate keeps long songs light on phones. */
export const ANALYSIS_RATE = 22050;

/** Decodes audio straight to mono at the analysis rate (or another one). */
export async function decodeForAnalysis(data: ArrayBuffer, rate = ANALYSIS_RATE): Promise<{ samples: Float32Array; duration: number }> {
  const ctx = new OfflineAudioContext(1, 1, rate);
  const buf = await ctx.decodeAudioData(data.slice(0));
  const samples = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < ch.length; i++) samples[i] += ch[i] / buf.numberOfChannels;
  }
  return { samples, duration: buf.duration };
}

/** `lines` and `doubts` come with lyrics (see analyzeWithLyrics). */
export type Transcription = Analysis & Partial<Pick<ReturnType<typeof analyzeWithLyrics>, "lines" | "doubts">>;

export interface AnalysisJob {
  promise: Promise<Transcription>;
  cancel: () => void;
}

/** Runs the analysis off the main thread so the page stays responsive. `samples` are at ANALYSIS_RATE, and given away. */
export function analyzeInWorker(
  samples: Float32Array,
  onProgress: (ratio: number) => void,
  more: Pick<AnalysisRequest, "sung" | "backing"> = {},
): AnalysisJob {
  const worker = new Worker(new URL("./analyze.worker.ts", import.meta.url), { type: "module" });
  let cancel = () => {};
  const promise = new Promise<Transcription>((resolve, reject) => {
    cancel = () => {
      worker.terminate();
      reject(new Error("cancelled"));
    };
    worker.onmessage = (e) => {
      if (e.data.type === "progress") onProgress(e.data.ratio);
      else if (e.data.type === "error") {
        worker.terminate();
        reject(new Error(e.data.message));
      } else {
        worker.terminate();
        resolve(e.data.result);
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || "解析を始められませんでした"));
    };
    worker.postMessage({ samples, sampleRate: ANALYSIS_RATE, ...more } satisfies AnalysisRequest, [samples.buffer]);
  });
  return { promise, cancel };
}
