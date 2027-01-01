import type { SongNote } from "../karaoke/song";
import { solfa } from "../karaoke/key";
import { median } from "../pitch";
import { midiName } from "../theory";
import { degreeOf, ENTRY_OK, measurable, STEADY_OK, type Mark, type Run, type Vowel } from "./marks";

const DAY = 86400_000;
/** Changes are shown against the time before, as long as it is between two lessons. */
export const PERIOD_DAYS = 14;

/** With fewer notes than this, a figure says more about chance than about the singer. */
const ENOUGH = 30;
/** The limit below is strict enough for this few: a move comes about ten times in a song. */
const ENOUGH_FOR_PATTERN = 20;
/** Until so many were sung, what looks weak but is not certain goes on being looked into. */
const UNDECIDED = 50;

export interface Ability {
  id: string;
  label: string;
  /** Null while there are not enough notes to tell. */
  value: number | null;
  /** In the period before. */
  was: number | null;
  unit: "%" | "ms" | "¢";
  /** Whether more is better. */
  up: boolean;
}

/** Shorter notes are over before they can be corrected. */
const CORRECTABLE = 500;

const hit = (m: Mark) => m.entry !== null && Math.abs(m.entry) <= ENTRY_OK;
const numbers = (xs: (number | null)[]) => xs.filter((x) => x !== null);
const middle = (xs: number[], least = ENOUGH) => (xs.length >= least ? median(xs) : null);
/** Percent of the notes hit at once; null if there are too few to tell. */
export const firstHits = (ms: Mark[]) => {
  const known = ms.filter((m) => m.entry !== null);
  return known.length >= ENOUGH ? (known.filter(hit).length / known.length) * 100 : null;
};

/** How unevenly rests are ended: against the run's own average, which the delay of the device is part of. */
function unevenness(runs: Run[]): number | null {
  const all = runs.flatMap((r) => {
    const late = numbers(r.marks.map((m) => m.late));
    if (r.source !== "song" || late.length < 3) return [];
    const usual = median(late);
    return late.map((x) => Math.abs(x - usual));
  });
  return middle(all);
}

/** Later than this, in ms, and the next note is heard to be late. */
const LATE = 150;

/** Percent of the moves made late: against the run's own average, which the delay of the device is part of. */
function lateMoves(runs: Run[]): number | null {
  const all = runs.flatMap((r) => {
    const shifts = r.marks.flatMap((m) => (m.shift === undefined ? [] : [m.shift]));
    if (r.source !== "song" || shifts.length < 5) return [];
    const usual = median(shifts);
    return shifts.map((x) => x - usual > LATE);
  });
  return all.length >= ENOUGH ? (all.filter(Boolean).length / all.length) * 100 : null;
}

/** How differently the same note of a song is started each time. */
function variation(runs: Run[]): number | null {
  const same = new Map<string, number[]>();
  for (const r of runs) {
    for (const m of r.marks) {
      if (m.at === undefined || m.entry === null) continue;
      const key = `${r.songKey}|${m.at}|${m.midi % 12}`;
      same.set(key, [...(same.get(key) ?? []), m.entry]);
    }
  }
  const spread = [...same.values()].filter((xs) => xs.length >= 3).map((xs) => {
    const usual = median(xs);
    return median(xs.map((x) => Math.abs(x - usual)));
  });
  return middle(spread, 10);
}

const ABILITIES: (Omit<Ability, "value" | "was"> & { of: (runs: Run[], marks: Mark[]) => number | null })[] = [
  { id: "first", label: "一発で入る", unit: "%", up: true, of: (_, ms) => firstHits(ms) },
  { id: "settle", label: "外したあと直すまで", unit: "ms", up: false, of: (_, ms) => middle(ms.filter((m) => m.entry !== null && !hit(m) && m.length >= CORRECTABLE).map((m) => m.settle ?? Infinity)) },
  { id: "steady", label: "合ったあとのずれ", unit: "¢", up: false, of: (_, ms) => middle(numbers(ms.map((m) => m.steady)).map(Math.abs)) },
  { id: "drift", label: "伸ばす間のずれ", unit: "¢", up: false, of: (_, ms) => middle(numbers(ms.map((m) => m.drift)).map(Math.abs)) },
  { id: "move", label: "続けて次の音へ移る", unit: "%", up: true, of: (_, ms) => firstHits(ms.filter((m) => !m.rest && m.step)) },
  { id: "late", label: "次の音へ遅れて移る", unit: "%", up: false, of: lateMoves },
  { id: "start", label: "出だしのばらつき", unit: "ms", up: false, of: unevenness },
  { id: "same", label: "くり返したときの差", unit: "¢", up: false, of: variation },
];

/** Next to other work, singing goes worse: mixed in, it would look like getting worse. */
const focused = (runs: Run[]) => runs.filter((r) => !r.aside);

const usualRun = (r: Run) => r.source === "song" || !r.kind;

const within = (runs: Run[], from: number, to: number) => runs.filter((r) => Date.parse(r.at) > from && Date.parse(r.at) <= to);

/** What the singer can do, over all songs: in the last two weeks, and in the two before. */
export function abilities(all: Run[], now = Date.now()): Ability[] {
  // Of the exercises only the chord drill: others are chosen for being hard, and the more of them, the worse it would look.
  const runs = focused(all).filter(usualRun);
  const recent = within(runs, now - PERIOD_DAYS * DAY, now);
  const before = within(runs, now - 2 * PERIOD_DAYS * DAY, now - PERIOD_DAYS * DAY);
  return ABILITIES.map(({ of, ...a }) => {
    // Never both together: a drill is easier, and doing more of it would look like getting better.
    const from = (source: Run["source"]) => {
      const [value, was] = [recent, before].map((all) => {
        const rs = all.filter((r) => r.source === source);
        const x = of(rs, rs.flatMap((r) => r.marks));
        return x === null ? null : Math.round(x);
      });
      return { value, was };
    };
    const song = from("song");
    return { ...a, ...(song.value === null ? from("drill") : song) };
  });
}

const STEPS: [number, string][] = [
  [1, "半音"],
  [2, "全音"],
  [3, "短3度"],
  [4, "長3度"],
  [5, "4度"],
  [7, "5度"],
];

/** e.g. "半音上がる" */
export function moveName(step: number): string | null {
  const size = STEPS.find(([n]) => n === Math.abs(step))?.[1] ?? (Math.abs(step) > 7 ? "5度より大きい" : null);
  return size && `${size}${step > 0 ? "上がる" : "下がる"}`;
}

/** e.g. "ミからドへ下がる"; `from` in semitones above do. */
export function degreeMoveName(step: number, from: number, name = (midi: number) => solfa(midi)): string {
  return `${name(from)}から${name(from + step)}へ${step > 0 ? "上がる" : "下がる"}`;
}

const COMPARED = [
  { source: "song", help: "none" },
  { source: "song", help: "along" },
  { source: "drill", help: "cue" },
] as const;

export interface Attention {
  /** What was sung, and with what help: the same in both ways. */
  like: (typeof COMPARED)[number];
  focused: number;
  aside: number;
}

/** Percent hit at once with full attention and next to other work, for what was sung enough in both ways. */
export function attention(runs: Run[], now = Date.now()): Attention | null {
  const recent = within(runs, now - PERIOD_DAYS * DAY, now);
  for (const like of COMPARED) {
    const of = (aside: boolean) => firstHits(recent.filter((r) => (r.aside || r.kind === undefined || r.kind === "part" || r.kind === "plan") && r.source === like.source && r.help === like.help && !!r.aside === aside).flatMap((r) => r.marks));
    const [focused, aside] = [of(false), of(true)];
    if (focused !== null && aside !== null) return { like, focused: Math.round(focused), aside: Math.round(aside) };
  }
  return null;
}

/** A feature of a note that may make it hard; both of `parts` together, if it is a combination. */
interface Feature {
  name: string;
  /** Whether it is about how the note was reached. */
  move?: boolean;
  step?: number;
  parts?: [string, string];
  /** Where in the key the move starts, and the same move from anywhere. */
  from?: number;
  within?: string;
}

/** `high` and `low`: where the top and bottom quarter of what was sung begin. */
function featuresOf(m: Mark, { low, high }: { low: number; high: number }): Feature[] {
  const single: Feature[] = [];
  const move = m.step ? moveName(m.step) : null;
  // Larger moves are taken together, and there is no single one to practise.
  const step = move && Math.abs(m.step!) <= 7 ? { step: m.step! } : {};
  if (move) single.push({ name: move, move: true, ...step });
  if (m.rest && m.at !== undefined) single.push({ name: "休みのあとの1音目" });
  if (m.vowel) single.push({ name: `「${m.vowel satisfies Vowel}」で歌う音` });
  if (high > low && m.midi >= high) single.push({ name: `高い音（${midiName(high)}から上）` });
  if (high > low && m.midi <= low) single.push({ name: `低い音（${midiName(low)}から下）` });
  // Without a step: practising the move alone does not put a combination right.
  const both = move ? single.slice(1).map((f): Feature => ({ name: `${f.name}で、${move}`, move: true, parts: [move, f.name] })) : [];
  const placed: Feature[] =
    move && step.step !== undefined && m.degree !== undefined
      ? [step.step].map((s) => ({ s, from: degreeOf(m.degree! - s, 0) })).map(({ s, from }) => ({ name: degreeMoveName(s, from), move: true, step: s, from, within: move }))
      : [];
  return [...single, ...both, ...placed];
}

export interface Pattern {
  name: string;
  /** The move in semitones, if it is about one alone. */
  step?: number;
  /** Where in the key it starts, in semitones above do, if it is that which is hard and not the move anywhere. */
  from?: number;
  /** Notes looked at: the latest ones, so that what was put right is forgotten. */
  count: number;
  /** Percent hit at once; null while there are not enough notes to tell. */
  rate: number | null;
  /** Which way most of the misses go. */
  tends?: "low" | "high";
}

/** The highest rate that `hits` of `n` leaves likely (Wilson's limit, `z` standard deviations off). */
function likelyAtMost(hits: number, n: number, z: number): number {
  const p = hits / n;
  return (p + (z * z) / (2 * n) + z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
}

/** As many different notes a pattern must be met on: one hard place sung again and again is no pattern. */
const PLACES = 5;

const LATEST = 100;
/** There are many combinations, some of which are bound to look bad by chance. */
const Z_BOTH = 3;
/** Looked at again and again as the notes come in, 20 notes with this raise no more false alarms than 50 with 1.96 (about one in twenty moves). */
const Z = 2.3;
/** As many of the same move from elsewhere in the key it takes to tell that it is not the move itself. */
const SIBLINGS = 10;
/** As many other notes it takes to tell how well things go without what is looked at. */
const OTHERS = 30;
/** Less than this is not worth practising for, however certain. */
const NOTICEABLE = 0.05;

const quantile = (sorted: number[], q: number) => sorted[Math.floor((sorted.length - 1) * q)];

/** Which way the misses go, if it is not by chance. */
function tendency(low: number, high: number): Pattern["tends"] {
  if (Math.abs(low - high) < 2 * Math.sqrt(low + high) || low === high) return undefined;
  return low > high ? "low" : "high";
}

/**
 * What is missed more often than the rest, and not by chance; then what may be, but was not sung often enough yet.
 * Notes are compared with the others of the same song or exercise, sung with the same help in the same two weeks:
 * otherwise all that a hard song is full of would look weak, and so would what was sung before getting better.
 * A combination counts only if it is harder than either of its parts, and a move at one place of the key only if it is
 * harder than the same move elsewhere.
 */
export function weakPatterns(runs: Run[], now = Date.now()): { sure: Pattern[]; open: Pattern[] } {
  // Two notes sung by name alone are all about what is weak: there is nothing as hard to compare them with.
  const recent = within(focused(runs).filter((r) => r.kind !== "cause" && r.kind !== "test" && !(r.kind === "moves" && r.help === "none")), now - 4 * PERIOD_DAYS * DAY, now).sort((a, b) => a.at.localeCompare(b.at));
  const pitches = recent.flatMap((r) => r.marks).flatMap((m) => (m.entry === null ? [] : [m.midi])).sort((a, b) => a - b);
  const range = { low: quantile(pitches, 0.25), high: quantile(pitches, 0.75) };

  /** Notes sung alike, and how many of them were hit: all, and those with each feature. */
  interface Alike {
    all: { n: number; hits: number };
    /** Those right after another note: the first of two is easier. */
    moved: { n: number; hits: number };
    with: Map<string, { n: number; hits: number }>;
  }
  const alike = new Map<string, Alike>();
  /** `placed`: the move with its place in the key. */
  type Sung = { hit: boolean; entry: number; among: Alike; place: string; placed?: string };
  const groups = new Map<string, Feature & { sung: Sung[] }>();
  for (const r of recent) {
    const period = Math.floor((now - Date.parse(r.at)) / (PERIOD_DAYS * DAY));
    const key = [r.source, r.songKey, r.source === "drill" && r.kind, r.help, period].join("|");
    const among = alike.get(key) ?? { all: { n: 0, hits: 0 }, moved: { n: 0, hits: 0 }, with: new Map() };
    alike.set(key, among);
    for (const m of r.marks) {
      if (m.entry === null) continue;
      const ok = hit(m);
      const add = (c: { n: number; hits: number }) => ({ n: c.n + 1, hits: c.hits + (ok ? 1 : 0) });
      among.all = add(among.all);
      if (m.step) among.moved = add(among.moved);
      const features = featuresOf(m, range);
      const placed = features.find((f) => f.within)?.name;
      for (const f of features) {
        among.with.set(f.name, add(among.with.get(f.name) ?? { n: 0, hits: 0 }));
        const g = groups.get(f.name) ?? { ...f, sung: [] };
        g.sung.push({ hit: ok, entry: m.entry, among, place: `${r.songKey}|${m.at ?? m.midi}`, placed });
        groups.set(f.name, g);
      }
    }
  }
  /** Share of the others that were hit; null if there are too few. */
  const others = ({ all: every, moved, with: w }: Alike, { name, move }: Feature) => {
    const all = move ? moved : every;
    const own = w.get(name)!;
    return all.n - own.n >= OTHERS ? (all.hits - own.hits) / (all.n - own.n) : null;
  };
  /** The notes of a feature, each with how well the others of its kind went. */
  const known = ({ sung, ...f }: Feature & { sung: Sung[] }) =>
    sung.flatMap((x) => {
      // For one place in the key, the same move elsewhere is none of the others: it is compared with separately.
      const usual = others(x.among, f.within === undefined ? f : { name: f.within, move: true });
      return usual === null ? [] : [{ ...x, usual }];
    });
  const counted = [...groups.values()].flatMap((g) => {
    const { sung: _, ...f } = g;
    const latest = known(g).slice(-LATEST);
    const n = latest.length;
    if (!n) return [];
    const hits = latest.filter((x) => x.hit).length;
    const low = latest.filter((x) => !x.hit && x.entry < 0).length;
    const usual = latest.reduce((a, x) => a + x.usual, 0) / n;
    return [{ ...f, n, hits, tends: tendency(low, n - hits - low), share: hits / n, usual, places: new Set(latest.map((x) => x.place)).size }];
  });
  const shares = new Map(counted.map((g) => [g.name, g.share]));
  /** The same move from elsewhere in the key: how many, and how much less than usual was hit. */
  const siblings = (g: Feature) => {
    const rest = known(groups.get(g.within!)!).filter((x) => x.placed !== undefined && x.placed !== g.name).slice(-LATEST);
    return { n: rest.length, short: rest.reduce((a, x) => a + x.usual - (x.hit ? 1 : 0), 0) / Math.max(1, rest.length) };
  };
  const all = counted
    .flatMap((g) => {
      if (g.within === undefined) return [g];
      const same = siblings(g);
      // By how much the same move is missed more than usual elsewhere.
      return same.n >= SIBLINGS ? [{ ...g, usual: g.usual - Math.max(0, same.short) }] : [];
    })
    .map((g) => (g.parts ? { ...g, usual: Math.min(g.usual, ...g.parts.map((p) => shares.get(p) ?? 1)) } : g))
    .sort((a, b) => a.share - a.usual - (b.share - b.usual));
  const enough = (g: (typeof all)[number]) => g.n >= ENOUGH_FOR_PATTERN && g.places >= PLACES;
  const made = (g: (typeof all)[number], rate: number | null): Pattern => ({
    name: g.name,
    count: g.n,
    rate,
    ...(g.step === undefined ? {} : { step: g.step }),
    ...(g.from === undefined ? {} : { from: g.from }),
    ...(rate === null || !g.tends ? {} : { tends: g.tends }),
  });
  const certain = all.filter((g) => enough(g) && g.share < g.usual - NOTICEABLE && likelyAtMost(g.hits, g.n, g.parts || g.within ? Z_BOTH : Z) < g.usual);
  // A move that only looks weak for one place in the key is not weak itself.
  const sure = certain.filter((g) => !certain.some((p) => p.within === g.name && siblings(p).short < NOTICEABLE));
  const open = all.filter((g) => !g.parts && !g.within && !certain.includes(g) && g.n >= 10 && (g.n < UNDECIDED || !enough(g)) && g.share < g.usual - 0.1);
  return { sure: sure.map((g) => made(g, Math.round(g.share * 100))), open: open.map((g) => made(g, null)) };
}

export type NoteState = "ok" | "low" | "high" | null;

/** How each note of a song went, over the last three times it was sung. Null: not sung, or changed since. */
export function noteStates(notes: { start: number; midi: number }[], runs: Run[]): NoteState[] {
  const sung = new Map<string, number[]>();
  const key = (at: number, midi: number) => `${Math.round(at * 100)}|${((Math.round(midi) % 12) + 12) % 12}`;
  for (const r of [...runs].sort((a, b) => a.at.localeCompare(b.at))) {
    for (const m of r.marks) {
      if (m.at === undefined || (m.entry === null && m.steady === null)) continue;
      const dev = m.entry !== null && !hit(m) ? m.entry : m.steady !== null && Math.abs(m.steady) > STEADY_OK ? m.steady : 0;
      const k = key(m.at, m.midi);
      sung.set(k, [...(sung.get(k) ?? []), dev].slice(-3));
    }
  }
  return notes.map((n) => {
    const devs = sung.get(key(n.start, n.midi));
    if (!devs) return null;
    const dev = devs.length === 2 ? devs[1] : median(devs); // between two, the later one
    return dev === 0 ? "ok" : dev < 0 ? "low" : "high";
  });
}

export type Standing = "new" | "done" | "almost" | "low" | "high";
export const STANDINGS: Record<Standing, string> = {
  new: "まだ",
  done: "仕上がった",
  almost: "あと少し",
  low: "低くなる所が多い",
  high: "高くなる所が多い",
};

/** Where a part of a song stands, going by the notes that can be judged. */
export function standing(notes: SongNote[], all: NoteState[]): Standing {
  const states = all.filter((_, i) => measurable(notes[i]));
  const sung = states.filter((s) => s !== null);
  if (sung.length < states.length / 2 || !sung.length) return "new";
  const count = (s: NoteState) => sung.filter((x) => x === s).length;
  const ok = count("ok") / sung.length;
  if (ok >= 0.85) return "done";
  if (ok >= 0.7) return "almost";
  return count("low") >= count("high") ? "low" : "high";
}
