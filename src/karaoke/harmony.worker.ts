import { findHarmony } from "./harmony";
import type { Song } from "./song";

export interface HarmonyRequest {
  samples: Float32Array;
  sampleRate: number;
  song: Pick<Song, "notes" | "contour" | "hop" | "offsetCents">;
}

// Typed loosely: the project compiles against the DOM lib, not the WebWorker one.
const scope = self as unknown as {
  onmessage: (e: MessageEvent<HarmonyRequest>) => void;
  postMessage: (m: unknown) => void;
};

scope.onmessage = ({ data: { samples, sampleRate, song } }) => {
  try {
    scope.postMessage({ type: "done", result: findHarmony(samples, sampleRate, song, (ratio) => scope.postMessage({ type: "progress", ratio })) });
  } catch (error) {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
