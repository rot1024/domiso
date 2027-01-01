import type { Expression, Kind } from "./expression";
import type { KeySpan } from "./key";

/** A semitone-quantized note of the reference melody. Times are in seconds from the start of the audio. */
export interface SongNote {
  start: number;
  end: number;
  midi: number;
  /**
   * The syllable sung on this note, when lyrics were transcribed. "ー" holds the previous syllable onto a
   * new pitch; an empty or missing lyric means none is known.
   */
  lyric?: string;
  /** What may be wrong with a transcribed note, until someone has corrected it. */
  doubt?: Doubt[];
  /** How it is sung, where that was set by hand; without it, it is found from the contour (see expressionsOf). */
  expr?: Kind[];
  /** Where another part is sung along with this note, if there is one. */
  harmony?: Side;
}

export type Side = "above" | "below" | "both";

export type Doubt = "time" | "pitch";

/** Notes with the doubts that came with their transcription. */
export function withDoubts(notes: SongNote[], doubts: { note: number; why: Doubt }[] = []): SongNote[] {
  return notes.map((n, i) => {
    const doubt = doubts.filter((d) => d.note === i).map((d) => d.why);
    return doubt.length ? { ...n, doubt } : n;
  });
}

/** A line of lyrics as displayed (with kanji), over the song time it is sung in. */
export interface LyricLine {
  start: number;
  end: number;
  text: string;
}

/** A named part of the song (Aメロ, サビ, …) that can be practised on its own. */
export interface Section {
  name: string;
  start: number;
  end: number;
}

/** Analysis data that can be downloaded and opened again without re-analyzing. */
export interface Song {
  format: "domiso-karaoke";
  version: 1;
  title: string;
  /** Set once notes were corrected by hand: takes and practice plans made before stay with the song (see songKey). */
  key?: string;
  /** File name of the audio this was made from, to warn when opened with a different file. */
  audioName: string;
  /**
   * Where song time 0 is in the `audioName` file, in seconds, when silence at its start was skipped.
   * Tracks written by the CLI are already trimmed and start at 0.
   */
  audioStart?: number;
  /** File name of the separated vocal track, when the CLI made one (played as the reference voice). */
  vocalsFile?: string;
  /** File name of the instrumental track, when there is one (played as the backing track). */
  instFile?: string;
  /** File name of the original song cut to the same timeline, when the CLI made one. */
  originalFile?: string;
  /** Detected tempo and beat times (seconds); notes are snapped to `division` cells per beat, unless they follow lyrics. */
  tempo?: { bpm: number; beats: number[]; division: number };
  /** Keys set by hand (movable do follows them); absent means detect them from the notes. */
  keys?: KeySpan[];
  /** Lyric lines, when transcribed (each note's syllable is in `notes[].lyric`). */
  lyrics?: LyricLine[];
  /** Named parts to practise one at a time. */
  sections?: Section[];
  duration: number;
  /** Contour resolution in seconds. */
  hop: number;
  offsetCents: number;
  notes: SongNote[];
  /** Reference pitch (MIDI) per hop, null where there is no voice. */
  contour: (number | null)[];
}

/** `expressions`: what was found per note, for other programs; it is not read back, as it is found anew from the contour. */
export function serializeSong(song: Song, expressions?: Expression[][]): string {
  // One note per line keeps the file readable and diffable without bloating the contour.
  const notes = song.notes.map((n) => "    " + JSON.stringify(n)).join(",\n");
  const { notes: _n, contour, tempo, lyrics, sections, ...meta } = song;
  const head = JSON.stringify(meta, null, 2).slice(0, -2);
  // Hundreds of beat times stay on one line, like the contour.
  const beats = tempo ? `,\n  "tempo": ${JSON.stringify(tempo)}` : "";
  const list = (key: string, xs: object[] | undefined) =>
    xs ? `,\n  "${key}": [\n${xs.map((x) => "    " + JSON.stringify(x)).join(",\n")}\n  ]` : "";
  const found = expressions?.flatMap((es, note) => es.map((e) => ({ note, ...e })));
  return `${head}${beats}${list("sections", sections)}${list("lyrics", lyrics)}${list("expressions", found)},\n  "notes": [\n${notes}\n  ],\n  "contour": ${JSON.stringify(contour)}\n}\n`;
}

export function parseSong(text: string): Song {
  const d = JSON.parse(text);
  if (d?.format !== "domiso-karaoke") throw new Error("domiso の解析データではありません");
  if (d.version !== 1) throw new Error(`対応していないバージョンです (${d.version})`);
  if (!Array.isArray(d.notes) || !Array.isArray(d.contour)) throw new Error("解析データが壊れています");
  for (const k of ["key", "vocalsFile", "instFile", "originalFile"]) {
    if (d[k] !== undefined && typeof d[k] !== "string") throw new Error("解析データが壊れています");
  }
  if (d.audioStart !== undefined && typeof d.audioStart !== "number") throw new Error("解析データが壊れています");
  if (d.tempo !== undefined && (typeof d.tempo?.bpm !== "number" || !Array.isArray(d.tempo.beats))) {
    throw new Error("解析データが壊れています");
  }
  if (
    d.keys !== undefined &&
    (!Array.isArray(d.keys) ||
      !d.keys.every((k: any) => typeof k?.start === "number" && Number.isInteger(k.tonic) && (k.mode === "major" || k.mode === "minor")))
  ) {
    throw new Error("解析データが壊れています");
  }
  for (const n of d.notes) {
    if (typeof n?.start !== "number" || typeof n?.end !== "number" || typeof n?.midi !== "number") {
      throw new Error("解析データが壊れています");
    }
    if (n.lyric !== undefined && typeof n.lyric !== "string") throw new Error("解析データが壊れています");
    if (n.doubt !== undefined && !Array.isArray(n.doubt)) throw new Error("解析データが壊れています");
    if (n.harmony !== undefined && !["above", "below", "both"].includes(n.harmony)) throw new Error("解析データが壊れています");
    if (n.expr !== undefined && !(Array.isArray(n.expr) && n.expr.every((k: unknown) => typeof k === "string"))) throw new Error("解析データが壊れています");
  }
  for (const k of ["lyrics", "sections"]) {
    const list = d[k];
    if (list === undefined) continue;
    const label = k === "lyrics" ? "text" : "name";
    if (
      !Array.isArray(list) ||
      !list.every((x: any) => typeof x?.start === "number" && typeof x?.end === "number" && typeof x?.[label] === "string")
    ) {
      throw new Error("解析データが壊れています");
    }
  }
  delete d.expressions;
  return d as Song;
}

/** Index of the note sounding at `t`, or -1. Notes are sorted and non-overlapping. */
export function noteAt(notes: SongNote[], t: number): number {
  let lo = 0;
  let hi = notes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].end <= t) lo = mid + 1;
    else if (notes[mid].start > t) hi = mid - 1;
    else return mid;
  }
  return -1;
}
