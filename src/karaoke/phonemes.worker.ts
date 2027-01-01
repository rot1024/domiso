import * as ort from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";

// Hears the sounds of Japanese in pieces of a singing, on the CPU with WebAssembly SIMD. One thread each:
// more would need cross-origin isolation, which GitHub Pages can't give. Several workers do as well.

const scope = self as unknown as {
  onmessage: (e: MessageEvent<{ model: Blob } | { piece: number; sound: Float32Array }>) => void;
  postMessage: (m: unknown, transfer?: Transferable[]) => void;
};

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl };

let session: ort.InferenceSession;

scope.onmessage = async ({ data }) => {
  try {
    if ("model" in data) {
      session = await ort.InferenceSession.create(new Uint8Array(await data.model.arrayBuffer()), { executionProviders: ["wasm"] });
      scope.postMessage({ type: "ready" });
    } else {
      const { likely } = await session.run({ audio: new ort.Tensor("float32", data.sound, [1, data.sound.length]) });
      const heard = (likely.data as Float32Array).slice();
      likely.dispose();
      scope.postMessage({ type: "heard", piece: data.piece, heard }, [heard.buffer]);
    }
  } catch (error) {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
