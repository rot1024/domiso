import { createStore, useStore } from "./store";
import type { Pattern } from "./theory";
import type { Mode } from "./trainer";

export interface Prefs {
  voice: string;
  mode: Mode;
  tolerance: number;
  holdMs: number;
  rounds: number;
  /** ドミソ, ドレミファソ or ドシラソファ. */
  pattern: Pattern;
  headphones: boolean;
  speech: boolean;
  octaveFree: boolean;
  slide: boolean;
  /** Karaoke: what plays alongside you. */
  playInst: boolean;
  playVoice: boolean;
  playMelody: boolean;
  playOriginal: boolean;
  /** Karaoke: a synthetic voice singing the notes' names. */
  playSolfa: boolean;
  /** Name notes with C as do instead of following the song's key. */
  fixedDo: boolean;
  /** Practice plans: sing the guide melody in solfège instead of playing a tone. */
  lessonSolfa: boolean;
  /** Karaoke: playback speed (pitch is kept). */
  speed: number;
  /** Karaoke: volume of each sound (伴奏, お手本の声, 原曲, …); 1 is as is. */
  volumes: Partial<Record<"original" | "inst" | "voice" | "melody" | "solfa" | "mine", number>>;
  /** Karaoke: record your voice while singing, for replay. */
  recordTakes: boolean;
  /** Replay mixer, speed and alignment of your take. */
  rMine: boolean;
  rVoice: boolean;
  rInst: boolean;
  rMelody: boolean;
  rSolfa: boolean;
  rSplit: boolean;
  rSpeed: number;
  rOffsetMs: number;
  /** Karaoke: shift the reference melody by octaves. */
  octave: number;
  /** Karaoke: extra delay compensation in ms on top of what the browser reports. */
  latencyMs: number;
  /** Whether the settings were looked at once. */
  ready: boolean;
  /** When the last backup was saved (ISO time). */
  lastBackup: string;
  /** Practice next to other work: what is sung, and for how many minutes (0: until stopped). */
  asideKind: "one" | "two" | "phrase" | "whole";
  asideMinutes: number;
  /** When each of the last takes looked at was opened first (by its id). */
  seenTakes: Record<string, string>;
  /** What of the menu was gone through to its end, and on which day. */
  finished: { day: string; what: string[] };
  /** The day singing was ended to spare the voice. */
  restedOn: string;
  /** Karaoke: draw the reference singer's raw pitch line. */
  showContour: boolean;
}

const PREFS_KEY = "domiso:prefs";

const store = createStore<Prefs>({
  voice: "high-male",
  mode: "unison",
  tolerance: 30,
  holdMs: 1000,
  rounds: 10,
  pattern: "triad",
  headphones: true,
  speech: true,
  octaveFree: false,
  slide: false,
  playInst: true,
  playVoice: true,
  playMelody: false,
  playOriginal: false,
  playSolfa: false,
  fixedDo: false,
  lessonSolfa: false,
  speed: 1,
  volumes: {},
  recordTakes: true,
  rMine: true,
  rVoice: true,
  rInst: false,
  rMelody: false,
  rSolfa: false,
  rSplit: false,
  rSpeed: 1,
  rOffsetMs: 0,
  octave: 0,
  latencyMs: 0,
  ready: false,
  lastBackup: "",
  showContour: true,
  asideKind: "one",
  asideMinutes: 10,
  restedOn: "",
  seenTakes: {},
  finished: { day: "", what: [] },
  ...loadPrefs(),
});

function loadPrefs(): Partial<Prefs> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export const getPrefs = store.get;
export const usePrefs = () => useStore(store);

/** Changes preferences, and keeps them for the next visit. */
export function setPrefs(patch: Partial<Prefs>) {
  store.set(patch);
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(store.get()));
  } catch {
    // Storage may be unavailable (private mode); preferences just won't persist.
  }
}

/** Notes that a part of the day's menu was gone through to its end. */
export function finishedToday(what: "warmup" | "moves" | `cause:${string}` | "test" | `plan:${string}`) {
  const day = new Date().toDateString();
  const { finished } = store.get();
  setPrefs({ finished: { day, what: [...new Set([...(finished.day === day ? finished.what : []), what])] } });
}

/** Notes that a take was looked at. */
export function sawTake(id: string) {
  const { seenTakes } = store.get();
  if (!seenTakes[id]) setPrefs({ seenTakes: Object.fromEntries([...Object.entries(seenTakes), [id, new Date().toISOString()]].slice(-100)) });
}
