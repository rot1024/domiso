import { PitchTracker } from "./pitch";
import { Sound } from "./sound";

let ctx: AudioContext | null = null;
let sound: Sound | null = null;
let tracker: PitchTracker | null = null;

export interface Audio {
  ctx: AudioContext;
  sound: Sound;
  tracker: PitchTracker;
}

/** Must run inside a tap: iOS only allows audio and speech started from a user gesture. */
export async function openAudio(): Promise<Audio> {
  const { ctx, sound } = await openPlayback();
  // A microphone that was unplugged or taken away stays silent; open it anew.
  if (tracker?.stream.getTracks().some((t) => t.readyState === "ended")) {
    tracker.close();
    tracker = null;
  }
  tracker ??= await PitchTracker.open(ctx);
  return { ctx, sound, tracker };
}

/** Audio output only, for screens that don't listen (no microphone prompt). */
export async function openPlayback(): Promise<{ ctx: AudioContext; sound: Sound }> {
  ctx ??= new AudioContext();
  await ctx.resume();
  sound ??= new Sound(ctx);
  sound.unlockSpeech();
  return { ctx, sound };
}

let wakeLock: WakeLockSentinel | null = null;
const awakeFor = new Set<string>();

/** Keeps the screen on while practicing; the mic and audio stop when the phone locks. */
export function keepAwake(on: boolean, why: "sound" | "transcribing" | "refitting" = "sound") {
  if (on) awakeFor.add(why);
  else awakeFor.delete(why);
  if (on) void acquire();
  else if (!awakeFor.size) {
    void wakeLock?.release();
    wakeLock = null;
  }
}

async function acquire() {
  if (wakeLock && !wakeLock.released) return;
  try {
    wakeLock = (await navigator.wakeLock?.request("screen")) ?? null;
  } catch {
    // Not supported or denied; practice still works while the screen stays on.
  }
}

document.addEventListener("visibilitychange", () => {
  // The lock is released whenever the page is hidden; take it again on return.
  if (document.visibilityState === "visible" && awakeFor.size) void acquire();
});

/** What to tell someone when audio could not be opened. */
export function audioError(e: unknown): string {
  console.error(e);
  return e instanceof DOMException && e.name === "NotAllowedError"
    ? "マイクの使用を許可してください。"
    : `開始できませんでした: ${e instanceof Error ? e.message : e}`;
}
