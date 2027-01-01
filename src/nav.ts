import type { Audio } from "./audio";
import type { HandsFreeStart } from "./handsfree/HandsFree";
import type { EditStart } from "./karaoke/Edit";
import type { LessonStart } from "./karaoke/Lesson";
import type { SingStart } from "./karaoke/Sing";
import type { Take } from "./karaoke/take";
import { createStore, useStore } from "./store";
import type { Settings } from "./trainer";

/**
 * The screen that is shown. Those that play sound get what the tap before them has opened: iOS lets audio
 * start only from a tap, and by the time a new screen is there, the tap is over.
 */
export type View =
  | { id: "home" | "songs" | "growth" | "settings" | "setup" | "handsfreeSetup" | "karaokeSetup" | "transcribe" }
  | { id: "practice"; audio: Audio; settings: Settings }
  | { id: "handsfree"; start: HandsFreeStart }
  | { id: "tuner"; audio: Audio }
  | { id: "karaoke"; start: SingStart }
  | { id: "replay"; take: Take }
  | { id: "lesson"; start: LessonStart }
  | { id: "edit"; start: EditStart };

const nav = createStore<{ view: View }>({ view: { id: "home" } });
export const go = (view: View) => nav.set({ view });
export const currentView = () => nav.get().view;
export const useView = () => useStore(nav).view;
