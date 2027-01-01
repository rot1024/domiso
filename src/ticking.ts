/**
 * Timers that keep their pace while the page is hidden. Browsers slow down a hidden page's own timers, to one a second
 * or even one a minute, but not those of a worker; and with a drawing program in front, the page is hidden.
 */
const SOURCE = `const on = new Map();
onmessage = ({ data: { id, ms } }) => {
  clearInterval(on.get(id));
  if (ms === undefined) on.delete(id);
  else on.set(id, setInterval(() => postMessage(id), ms));
};`;

const jobs = new Map<number, { ms: number; f: () => void }>();
/** Those that run on the page itself, if there is no worker. */
const own = new Map<number, ReturnType<typeof setInterval>>();
let last = 0;
let worker: Worker | null | undefined;

function open(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    const w = new Worker(URL.createObjectURL(new Blob([SOURCE], { type: "text/javascript" })));
    w.onmessage = (e: MessageEvent<number>) => jobs.get(e.data)?.f();
    w.onerror = (e) => {
      console.warn("the worker for timers failed", e.message);
      worker = null;
      for (const id of jobs.keys()) begin(id);
    };
    return w;
  } catch (e) {
    console.warn("no worker for timers", e);
    return null;
  }
}

/** Runs `f` every `ms`, until what it returns is called. */
export function every(ms: number, f: () => void): () => void {
  if (worker === undefined) worker = open();
  const id = ++last;
  jobs.set(id, { ms, f });
  begin(id);
  return () => {
    if (!jobs.delete(id)) return;
    worker?.postMessage({ id });
    clearInterval(own.get(id));
    own.delete(id);
  };
}

function begin(id: number) {
  const { ms, f } = jobs.get(id)!;
  if (worker) worker.postMessage({ id, ms });
  else own.set(id, setInterval(f, ms));
}

/** Runs `f` once after `ms`, unless what it returns is called before. */
export function after(ms: number, f: () => void): () => void {
  const stop = every(Math.max(1, ms), () => {
    stop();
    f();
  });
  return stop;
}
