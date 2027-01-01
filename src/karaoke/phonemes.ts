import type { Heard } from "./align-lyrics";

// What a phoneme model (HuBERT) hears in the vocals, in the browser: cli/lyrics/phonemes.py does the same.
// The model is made by cli/lyrics/web_model.py and served with the page from models/.

export const PHONEME_RATE = 16000;
const HOP = 320;
/** The model hears the song in pieces, each with a little of what is around it. */
const PIECE = 20 * PHONEME_RATE;
const AROUND = 2 * PHONEME_RATE;
/** Samples that the model needs for one step. */
const FIELD = 400;
const CACHE = "domiso-models";
/** More would hardly be faster, and each takes some 100s of MB. */
const MOST_WORKERS = 4;

interface ModelInfo {
  file: string;
  bytes: number;
  sha256: string;
  names: string[];
}

export interface Piece {
  /** Samples to hear, from `begin` on (padded at the end). */
  begin: number;
  length: number;
  /** Steps to keep of what is heard, and where they go. */
  skip: number;
  steps: number;
  at: number;
}

/** How a recording of `length` samples is heard piece by piece. */
export function piecesToHear(length: number): Piece[] {
  const out: Piece[] = [];
  for (let a = 0; a < length; a += PIECE) {
    const steps = Math.floor(Math.min(PIECE, length - a) / HOP);
    const begin = Math.max(0, a - AROUND);
    if (steps) out.push({ begin, length: Math.min(length, a + PIECE + AROUND) - begin + FIELD, skip: (a - begin) / HOP, steps, at: a / HOP });
  }
  return out;
}

/** `samples` are mono at PHONEME_RATE. */
export async function hearPhonemes(samples: Float32Array, onProgress: (text: string) => void, signal: AbortSignal): Promise<Heard> {
  const { info, model } = await openModel(onProgress, signal);
  const width = info.names.length;
  const pieces = piecesToHear(samples.length);
  const likely = new Float32Array(Math.floor(samples.length / HOP) * width);
  onProgress("音素のモデルを準備中…");
  const workers: Worker[] = [];
  const stop = () => workers.forEach((w) => w.terminate());
  let next = 0;
  let done = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      if (signal.aborted) return reject(new Error("cancelled"));
      if (!pieces.length) return resolve();
      const give = (w: Worker) => {
        const p = pieces[next];
        if (!p) return w.terminate();
        const sound = new Float32Array(p.length);
        sound.set(samples.subarray(p.begin, p.begin + p.length));
        w.postMessage({ piece: next++, sound }, [sound.buffer]);
      };
      for (let i = 0; i < Math.min(workerCount(), pieces.length); i++) {
        const w = new Worker(new URL("./phonemes.worker.ts", import.meta.url), { type: "module" });
        workers.push(w);
        w.onerror = (e) => reject(new Error(e.message || "音素の聞き取りを始められませんでした"));
        w.onmessage = ({ data }) => {
          if (data.type === "error") return reject(new Error(data.message));
          if (data.type === "heard") {
            const p = pieces[data.piece];
            likely.set(data.heard.subarray(p.skip * width, (p.skip + p.steps) * width), p.at * width);
            done++;
          }
          onProgress(`歌声の音素を聞き取り中… ${Math.round((done / pieces.length) * 100)}%`);
          if (done === pieces.length) resolve();
          else give(w);
        };
        w.postMessage({ model });
      }
    });
  } finally {
    stop();
  }
  return { names: info.names, likely, stepSec: HOP / PHONEME_RATE };
}

/** Half the cores, as the other half is often slow ones; a phone has the memory for one only. */
function workerCount(): number {
  if (matchMedia("(pointer: coarse)").matches) return 1;
  return Math.max(1, Math.min(MOST_WORKERS, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

/** The model from the cache of the browser, or else downloaded and kept there. */
async function openModel(onProgress: (text: string) => void, signal: AbortSignal): Promise<{ info: ModelInfo; model: Blob }> {
  const info = await findModel(signal);
  const url = new URL(info.file, modelsUrl()).href;
  // Without a cache (private windows, full disks) it is downloaded every time.
  const cache = await caches.open(CACHE).catch(() => null);
  const kept = await cache?.match(url).catch(() => undefined);
  if (kept) {
    const model = await kept.blob();
    if (model.size === info.bytes) return { info, model };
  }
  const res = await fetch(url, { signal });
  if (!res.ok || !res.body) throw new Error(`音素のモデルをダウンロードできませんでした (${res.status})`);
  const data = new Uint8Array(info.bytes);
  let got = 0;
  const reader = res.body.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    if (got + r.value.length > data.length) throw new Error("音素のモデルの大きさが違います");
    data.set(r.value, got);
    got += r.value.length;
    onProgress(`音素のモデルをダウンロード中… ${Math.round((got / info.bytes) * 100)}%（${Math.round(info.bytes / 1e6)}MB・初回だけ）`);
  }
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (digest !== info.sha256) throw new Error("音素のモデルを正しくダウンロードできませんでした。もう一度試してください");
  const model = new Blob([data]);
  // Models of earlier versions are of no use any more.
  for (const old of (await cache?.keys().catch(() => [])) ?? []) if (old.url !== url) await cache!.delete(old);
  await cache?.put(url, new Response(model)).catch(() => {});
  return { info, model };
}

const modelsUrl = () => new URL("models/", document.baseURI);

/** What model this site has. The model itself is not in the repository, so there may be none. */
export async function findModel(signal: AbortSignal): Promise<ModelInfo> {
  const res = await fetch(new URL("phonemes.json", modelsUrl()), { signal, cache: "no-cache" }).catch(() => null);
  if (!res || res.status >= 500) throw new Error("音素のモデルを確かめられませんでした。通信の状態を見て、もう一度試してください");
  // The dev server answers with the page itself where there is no file.
  const info = res.ok ? await res.json().catch(() => null) : null;
  if (!info?.file) throw new Error("音素のモデルがこのサイトに置かれていないので、歌詞は付けられません。歌詞を空にすると、音符だけを作れます");
  return info;
}
