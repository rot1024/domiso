import { notesDo } from "../karaoke/key";
import { median } from "../pitch";
import type { KaraokePlayer } from "../karaoke/player";
import type { SongNote } from "../karaoke/song";
import type { Trial } from "../trials/cause";

/**
 * How one note was sung. Times are in real ms and pitches in cents from the right one, whatever the octave: being an
 * octave off is not being out of tune. Judged by fixed limits, so that records stay comparable when settings change.
 */
export interface Mark {
  midi: number;
  /** How long the voice went on, in ms. */
  length: number;
  /** Semitones from the note before, if it was not long ago. */
  step: number | null;
  /** Semitones above do, 0 to 11, where there is a key. */
  degree?: number;
  /** Whether it is sung after a rest, or on its own. */
  rest: boolean;
  /** Where the voice came in, before there was time to correct it. */
  entry: number | null;
  /** How long it took to get in tune. */
  settle: number | null;
  /** How far off it stayed from there on. */
  steady: number | null;
  /** How far it went up or down while it was held, for long notes. */
  drift: number | null;
  /** How late the voice started after a rest. */
  late: number | null;
  vowel?: Vowel;
  /** Where the note is in the song, in seconds. */
  at?: number;
}

/** What was heard while singing: the melody all along, the note just before, or neither. */
export type Help = "along" | "cue" | "none";

/** Notes sung in one go. */
export interface Run {
  id: string;
  /** ISO time. */
  at: string;
  source: "song" | "drill";
  songKey?: string;
  speed: number;
  help: Help;
  /** The correction for the delay of the device that was set, in ms: changing it moves all times. */
  latencyMs?: number;
  marks: Mark[];
  /** Sung without looking, next to other work: kept apart from what is sung with full attention. */
  aside?: boolean;
  /** What it was sung for, if not the chord drill or the song itself: two notes at a time, a practice plan, a part of the song, finding
   * out why a phrase goes wrong, or a test with melodies never heard before. */
  kind?: "moves" | "plan" | "part" | "cause" | "test";
  /** What a trial came to, for the last two. */
  trial?: Trial;
  /** The practice plan it was sung for. */
  planId?: string;
  /** The stretch of the song that was sung, in song seconds. */
  span?: [number, number];
  /** Notes that went by while the microphone may have heard the speakers, and so could not be judged. */
  unjudged?: number;
}

/** Semitones above do, whatever the octave. */
export const degreeOf = (midi: number, tonic: number) => (((Math.round(midi) - tonic) % 12) + 12) % 12;

/** Closer than this to the right note when the voice comes in, nothing else can have been meant. */
export const ENTRY_OK = 50;
/** In tune. */
export const STEADY_OK = 30;

/** After the voice comes in, the pitch detector needs this long until it reports the new note alone. */
const ENTRY_FROM = 0.1;
const ENTRY_TO = 0.25;
const LONG = 0.6;
/** Shorter notes are over before the pitch can be told. */
const SHORTEST = 0.15;
const SAMPLE = 0.025;
/** In tune for this long, the voice has arrived and is not just passing through. */
const ARRIVED = 5;

/** Whether singing the note at its own speed can be judged at all. */
export const measurable = (n: SongNote) => n.end - n.start >= SHORTEST && !n.doubt?.length;
export const REST = 0.15;
/** The note before is no longer in the ear after this long. */
const FORGOTTEN = 1;

export interface Point {
  /** Real seconds. */
  t: number;
  m: number | null;
}

/** Cents from `target`, folded into its octave. */
export const off = (m: number, target: number) => ((((m - target) * 100 + 600) % 1200) + 1200) % 1200 - 600;

type Measured = Pick<Mark, "length" | "entry" | "settle" | "steady" | "drift" | "late">;

/** Measures a note that should sound from `start` to `end`; null if it was not sung, or not listened to throughout. */
export function measure(points: Point[], target: number, start: number, end: number, rest: boolean): Measured | null {
  if (end - start < SHORTEST) return null;
  const inside = points.filter((p) => p.t >= start && p.t < end);
  const voiced = inside.flatMap((p) => (p.m === null ? [] : [{ t: p.t, c: off(p.m, target) }]));
  const expected = (end - start) / SAMPLE;
  if (inside.length < expected * 0.6 || voiced.length < Math.max(3, expected * 0.3)) return null;
  const from = voiced[0].t;
  const mid = (a: number, b: number, least: number) => {
    const c = voiced.filter((p) => p.t >= a && p.t < b).map((p) => p.c);
    return c.length >= least ? Math.round(median(c)) : null;
  };
  const inTune = voiced.findIndex((_, i) => i + ARRIVED <= voiced.length && voiced.slice(i, i + ARRIVED).every((p) => Math.abs(p.c) <= STEADY_OK));
  const settled = inTune < 0 ? null : voiced[inTune].t;
  const middle = (from + end) / 2;
  const early = end - from >= LONG ? mid(from + ENTRY_TO, middle, 4) : null;
  const later = end - from >= LONG ? mid(middle, end, 4) : null;
  // The voice may start a little before the note. If it never paused, nothing started.
  const around = points.filter((p) => p.t >= start - REST && p.t < end);
  const began = rest && around[0].m === null ? around.find((p) => p.m !== null)?.t : undefined;
  return {
    length: Math.round((end - from) * 1000),
    entry: mid(from + ENTRY_FROM, Math.min(end, from + ENTRY_TO), 2),
    settle: settled === null ? null : Math.round((settled - from) * 1000),
    steady: mid(settled ?? from + ENTRY_TO, end, 4),
    drift: early === null || later === null ? null : later - early,
    late: began === undefined ? null : Math.round((began - start) * 1000),
  };
}

export type Vowel = "あ" | "い" | "う" | "え" | "お";
const ROWS: Record<Vowel, string> = {
  あ: "あかさたなはまやらわがざだばぱぁゃゎ",
  い: "いきしちにひみりぎじぢびぴぃ",
  う: "うくすつぬふむゆるぐずづぶぷぅゅゔ",
  え: "えけせてねへめれげぜでべぺぇ",
  お: "おこそとのほもよろをごぞどぼぽぉょ",
};

/** The vowel a note is sung on; "ー" goes on with the one before. */
export function vowelOf(notes: SongNote[], i: number): Vowel | undefined {
  while (i > 0 && /^ー+$/.test(notes[i].lyric ?? "")) i--;
  const kana = (notes[i]?.lyric ?? "").replace(/[ァ-ヴ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[っんー]+$/, "");
  const last = kana.at(-1);
  return last ? (Object.keys(ROWS) as Vowel[]).find((v) => ROWS[v].includes(last)) : undefined;
}

interface Heard {
  /** Song seconds. */
  t: number;
  m: number | null;
}

/** The notes of a song sung in one stretch at one speed. Notes the transcription was unsure of tell nothing about the singer. */
export function songMarks(song: SongNote[], targets: { midi: number }[], heard: Heard[], speed: number, dos?: number[]): Mark[] {
  if (!heard.length) return [];
  const points = heard.map((p) => ({ t: p.t / speed, m: p.m }));
  const [from, to] = [heard[0].t, heard[heard.length - 1].t];
  return song.flatMap((n, i) => {
    if (n.doubt?.length || n.start < from - SAMPLE || n.end > to + 2 * SAMPLE) return [];
    const before = song[i - 1];
    const gap = before ? (n.start - before.end) / speed : Infinity;
    const rest = gap >= REST;
    const near = points.filter((p) => p.t >= n.start / speed - REST && p.t < n.end / speed);
    const made = measure(near, targets[i].midi, n.start / speed, n.end / speed, rest);
    if (!made) return [];
    const vowel = vowelOf(song, i);
    return [
      {
        midi: Math.round(targets[i].midi),
        step: gap < FORGOTTEN && !before.doubt?.length ? Math.round(n.midi - before.midi) : null,
        rest,
        ...(dos ? { degree: degreeOf(n.midi, dos[i]) } : {}),
        ...made,
        ...(vowel ? { vowel } : {}),
        at: n.start,
      },
    ];
  });
}

/** Listens to a player and turns every stretch sung straight through into a run. */
export class SongLog {
  private heard: Heard[] = [];
  private speed = 1;
  private help: Help = "none";
  private id = "";

  constructor(
    private player: KaraokePlayer,
    private songKey: string,
    /** `alone`: whether the microphone hears only the singer, and not the song itself. */
    private heardBy: { alone: boolean; latencyMs: number },
    private onRun: (run: Run) => void,
  ) {
    player.onHeard = (p) => this.push(p.t, p.midi);
    document.addEventListener("visibilitychange", this.onHide);
  }

  // A page in the background may be thrown away without a word.
  private onHide = () => {
    if (document.visibilityState === "hidden") this.save();
  };

  private push(t: number, m: number | null) {
    const last = this.heard.at(-1);
    const { speed } = this.player;
    const help = this.player.guided ? "along" : "none";
    const near = 0.2 * Math.max(1, speed);
    if (last && speed === this.speed && help === this.help && Math.abs(t - last.t) <= near) {
      // The clock is set back a little now and then, to follow the music.
      if (t > last.t) this.heard.push({ t, m });
      return;
    }
    // Paused, moved, or changed in speed or sound: what follows is another stretch.
    this.close();
    Object.assign(this, { speed, help, id: crypto.randomUUID() });
    this.heard.push({ t, m });
  }

  private save() {
    const { heard, speed, help, id } = this;
    const { alone, latencyMs } = this.heardBy;
    const { song, notes } = this.player;
    const marks = alone ? songMarks(song.notes, notes, heard, speed, notesDo(song, false)) : [];
    const went = (n: SongNote) => n.start >= heard[0].t && n.end <= heard[heard.length - 1].t;
    const unjudged = alone || !heard.length ? 0 : song.notes.filter(went).length;
    if (!marks.length && !unjudged) return;
    const at = new Date().toISOString();
    this.onRun({ id, at, source: "song", songKey: this.songKey, speed, help, latencyMs, marks, span: [heard[0].t, heard[heard.length - 1].t], ...(unjudged ? { unjudged } : {}) });
  }

  /** Ends the stretch sung so far. */
  close() {
    this.save();
    this.heard = [];
  }

  stop() {
    this.close();
    document.removeEventListener("visibilitychange", this.onHide);
  }
}
