import { expressionsOf, scoopOf, type Expression } from "../karaoke/expression";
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
  /** How late (negative: early) the voice went on to it from the note before. */
  shift?: number;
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

/** The original comes up to a note from this far below (cents), and has arrived this long after its beginning (real seconds). */
export interface Scoop {
  cents: number;
  lands: number;
}

/**
 * Measures a note that should sound from `start` to `end`; null if it was not sung, or not listened to throughout. Coming
 * in from below is not off where the original does it: what counts then is where the voice has come to in that time.
 */
export function measure(points: Point[], target: number, start: number, end: number, rest: boolean, scoop?: Scoop): Measured | null {
  if (end - start < SHORTEST - 1e-6) return null;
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
  const first = mid(from + ENTRY_FROM, Math.min(end, from + ENTRY_TO), 2);
  const like = scoop && first !== null && first < -ENTRY_OK && first >= -scoop.cents - ENTRY_OK;
  const way = like ? scoop.lands : 0;
  // A note that is over by then tells nothing about where the voice came in.
  const entry = like ? mid(from + way + ENTRY_FROM, Math.min(end, from + way + ENTRY_TO), 2) : first;
  return {
    length: Math.round((end - from) * 1000),
    entry,
    settle: settled === null ? null : Math.max(0, Math.round((settled - from - way) * 1000)),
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

/** So much earlier or later, in seconds, it is not the same note sung out of time any more. */
const OUT_OF_TIME = 0.4;
/** Out of time is believed only if it explains what was sung this much better, in cents: an uncertain pitch is no lateness. */
const DOUBT = 30;
/** Further off than this it is another note, however far. */
const ELSEWHERE = 150;

/** Each note keeps at least this much, if it is that long: the pitch it begins with is over by then. */
const KEPT = 0.2;

/** A note in real seconds; `midi` is null if it is not known for certain. */
interface Sounding {
  start: number;
  midi: number | null;
}

/**
 * When the voice went on to each of some notes sung without a rest. Found for all of them together, so that each keeps
 * a time of its own: one that was left out is then off, instead of being no note at all. The last may go on for `room`.
 */
export function moveTimes(points: Point[], notes: Sounding[], end: number, room = Infinity): number[] {
  const voiced = points.flatMap((p) => (p.m === null ? [] : [{ t: p.t, m: p.m }]));
  const before = (t: number) => {
    let [a, b] = [0, voiced.length];
    while (a < b) {
      const mid = (a + b) >> 1;
      if (voiced[mid].t < t - 1e-6) a = mid + 1;
      else b = mid;
    }
    return a;
  };
  const most = Math.round(OUT_OF_TIME / SAMPLE);
  const around = Array.from({ length: 2 * most + 1 }, (_, j) => j - most);
  /** For each time the note may begin: the least cost of all before it, and when the note before it then began. */
  let ways = [{ t: notes[0].start, cost: 0, from: -1 }];
  const all = [ways];
  for (let i = 1; i <= notes.length; i++) {
    const { midi, start } = notes[i - 1];
    const until = notes[i]?.start ?? end;
    const first = before(ways[0].t);
    const costs = [0];
    for (const p of voiced.slice(first, before(until + OUT_OF_TIME))) costs.push(costs[costs.length - 1] + (midi === null ? 0 : Math.min(ELSEWHERE, Math.abs(off(p.m, midi)))));
    const sum = (t: number) => costs[Math.min(costs.length - 1, Math.max(0, before(t) - first))];
    const least = Math.min(KEPT, until - start) - 1e-6;
    const sums = ways.map((w) => sum(w.t));
    // What is not known for certain would take in any wrong beginning or end of the notes next to it.
    const open = notes[i] && midi !== null && notes[i].midi !== null;
    ways = (notes[i] ? (open ? around : [0]) : around.filter((j) => j >= 0 && j * SAMPLE <= room + 1e-6)).map((j) => {
      const t = until + j * SAMPLE;
      let best = { t, cost: Infinity, from: -1 };
      ways.forEach((w, k) => {
        const cost = w.cost + sum(t) - sums[k] + (notes[i] ? DOUBT * Math.abs(j) : 0);
        if (t - w.t >= least && cost < best.cost) best = { t, cost, from: k };
      });
      return best;
    });
    all.push(ways);
  }
  const times: number[] = [];
  for (let i = notes.length, k = ways.reduce((a, w, j) => (w.cost < ways[a].cost ? j : a), 0); i > 0; i--) {
    k = all[i][k].from;
    times.unshift(all[i - 1][k].t);
  }
  return times;
}

/** The notes of a song sung in one stretch at one speed. Notes the transcription was unsure of tell nothing about the singer. */
export function songMarks(song: SongNote[], targets: { midi: number }[], heard: Heard[], speed: number, dos?: number[], expressions?: Expression[][]): Mark[] {
  if (!heard.length) return [];
  const points = heard.map((p) => ({ t: p.t / speed, m: p.m }));
  const [from, to] = [heard[0].t, heard[heard.length - 1].t];
  const joined = (i: number) => i > 0 && i < song.length && (song[i].start - song[i - 1].end) / speed < REST;
  // Sung out of time, a note is not out of tune: each is measured from when the voice went on to it, until it left.
  const starts: number[] = [];
  song.forEach((n, i) => {
    if (joined(i)) return;
    let last = i;
    while (joined(last + 1)) last++;
    const line = song.slice(i, last + 1).map((x, k) => ({ start: x.start / speed, midi: x.doubt?.length ? null : targets[i + k].midi }));
    if (song[last].end < from || n.start > to) return void starts.push(...line.map((x) => x.start));
    starts.push(...moveTimes(points, line, song[last].end / speed, song[last + 1] ? (song[last + 1].start - song[last].end) / speed : Infinity));
  });
  return song.flatMap((n, i) => {
    if (n.doubt?.length || n.start < from - SAMPLE || n.end > to + 2 * SAMPLE || (n.end - n.start) / speed < SHORTEST) return [];
    const before = song[i - 1];
    const gap = before ? (n.start - before.end) / speed : Infinity;
    const rest = gap >= REST;
    const start = starts[i];
    const moved = start - n.start / speed;
    const room = song[i + 1] ? Math.max(0, (song[i + 1].start - n.end) / speed) : Infinity;
    const original = expressions && scoopOf(expressions[i]);
    const scoop = original && { cents: original.cents, lands: original.lands / speed };
    const at = (from: number, to: number) => measure(points.filter((p) => p.t >= from - REST && p.t < to), targets[i].midi, from, to, rest, scoop);
    // The next note may begin sooner or later; before a rest, a late one may end as much later.
    const own = Math.max(n.end / speed, start + Math.min(KEPT, (n.end - n.start) / speed));
    const until = joined(i + 1) ? Math.min(starts[i + 1], own + Math.max(0, starts[i + 1] - song[i + 1].start / speed)) : Math.min(Math.max(own, n.end / speed + moved), n.end / speed + room, Math.max(n.end, to) / speed + SAMPLE);
    const near = Math.abs(moved) < OUT_OF_TIME - SAMPLE / 2 ? at(start, until) : null;
    // Where that tells nothing, the voice did not go on to it in time: then it counts as it was at its own time.
    const found = near?.entry != null;
    const made = found ? near : at(n.start / speed, n.end / speed);
    if (!made) return [];
    const vowel = vowelOf(song, i);
    // Nothing tells when the voice went on, if it was not heard before, or kept its pitch, or not near enough.
    const told = joined(i) && !before.doubt?.length && Math.round(n.midi - before.midi) % 12 !== 0 && found && made.entry !== null && Math.abs(off(targets[i].midi + made.entry / 100, targets[i - 1].midi)) > ENTRY_OK;
    const came = told && points.some((p) => p.m !== null && p.t < start - 1e-6 && p.t >= before.start / speed) ? points.find((p) => p.m !== null && p.t >= start - 1e-6)?.t : undefined;
    return [
      {
        midi: Math.round(targets[i].midi),
        step: gap < FORGOTTEN && !before.doubt?.length ? Math.round(n.midi - before.midi) : null,
        rest,
        ...(dos ? { degree: degreeOf(n.midi, dos[i]) } : {}),
        ...made,
        ...(came === undefined || Math.abs(came - n.start / speed) > OUT_OF_TIME ? {} : { shift: Math.round((came - n.start / speed) * 1000) + 0 }),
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
    const marks = alone ? songMarks(song.notes, notes, heard, speed, notesDo(song, false), expressionsOf(song)) : [];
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
