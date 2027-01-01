import { serializePlan, type Plan } from "./plan";
import { expressionsOf } from "./expression";
import { serializeSong, type Song } from "./song";
import { serializeTake, type Take } from "./take";

export interface Media {
  el: HTMLAudioElement;
  unlocked: Promise<unknown>;
}

/**
 * A file name to compare others with. The same Japanese name comes in two spellings: macOS may give が as か and a
 * mark of its own, where the analysis data has one letter.
 */
export const plainName = (name: string) => name.normalize("NFC");

/**
 * A fresh audio element (an element can feed Web Audio only once). iOS lets media start only from a tap, so it is started
 * muted right away, inside the tap, and stopped.
 */
export function openMedia(url: string): Media {
  const el = new Audio(url);
  el.preload = "auto";
  el.muted = true;
  const unlocked = el
    .play()
    .then(() => el.pause())
    .catch(() => {})
    .finally(() => (el.muted = false));
  return { el, unlocked };
}

/** A song's audio files, by file name, for playback through audio elements. */
export class AudioFiles {
  private files = new Map<string, Blob>();
  private urls = new Map<string, string>();

  has(name: string): boolean {
    return this.files.has(plainName(name));
  }

  get(name: string): Blob | undefined {
    return this.files.get(plainName(name));
  }

  entries(): { name: string; data: Blob }[] {
    return [...this.files].map(([name, data]) => ({ name, data }));
  }

  add(fileName: string, data: Blob) {
    const name = plainName(fileName);
    this.files.set(name, data);
    const old = this.urls.get(name);
    if (old) URL.revokeObjectURL(old);
    this.urls.delete(name);
  }

  /** An audio element for one of the files, as openMedia gives it. */
  media(fileName: string | undefined): Media | null {
    const name = plainName(fileName ?? "");
    const file = this.files.get(name);
    if (!file) return null;
    if (!this.urls.has(name)) this.urls.set(name, URL.createObjectURL(file));
    return openMedia(this.urls.get(name)!);
  }

  /** Once the files are not needed any more. */
  release() {
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
  }
}

/** File names a song can play: the reference voice, the backing track and the original. */
export function trackNames(s: Song): string[] {
  return [s.vocalsFile ?? s.audioName, ...[s.instFile, s.originalFile].filter((n) => n !== undefined)];
}

/** Where song time 0 is in the voice's file. Only the original file may have skipped silence; CLI tracks are already trimmed. */
export const voiceOffset = (s: Song) => (s.vocalsFile ? 0 : (s.audioStart ?? 0));

export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const json = (text: string) => new Blob([text], { type: "application/json" });

/** The screens that hold a song. */
export type Holder = "karaokeSetup" | "transcribe";
/** Those whose song has changes that are in no file yet: closing the page would lose them. */
const unsaved = new Set<Holder>();
export const markUnsaved = (at: Holder) => void unsaved.add(at);
export const isUnsaved = (at: Holder) => unsaved.has(at);
export const forgetUnsaved = (at: Holder) => void unsaved.delete(at);
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (unsaved.size) e.preventDefault();
  });
}

export function saveSong(song: Song, at: Holder) {
  forgetUnsaved(at);
  download(json(serializeSong(song, expressionsOf(song))), `${song.title}.domiso.json`);
}

export const downloadPlan = (p: Plan) => download(json(serializePlan(p)), `${p.song.title}.domiso-plan.json`);

/** Downloads a take as its audio plus a .domiso-take.json that can be opened again later. */
export function downloadTake(t: Take) {
  const made = serializeTake(t);
  download(t.audio, made.audioFile);
  setTimeout(() => download(json(made.json), made.audioFile.replace(/\.[^.]+$/, ".domiso-take.json")), 300);
}
