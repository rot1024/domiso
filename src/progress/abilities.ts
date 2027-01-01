import type { SongNote } from "../karaoke/song";
import { median } from "../pitch";
import { ENTRY_OK, measurable, STEADY_OK, type Mark, type Run, type Vowel } from "./marks";

const DAY = 86400_000;
/** Changes are shown against the time before, as long as it is between two lessons. */
export const PERIOD_DAYS = 14;

/** With fewer notes than this, a figure says more about chance than about the singer. */
const ENOUGH = 30;
const ENOUGH_FOR_PATTERN = 50;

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
  { id: "start", label: "出だしのばらつき", unit: "ms", up: false, of: unevenness },
  { id: "same", label: "くり返したときの差", unit: "¢", up: false, of: variation },
];

/** Next to other work, singing goes worse: mixed in, it would look like getting worse. */
const focused = (runs: Run[]) => runs.filter((r) => !r.aside);

const within = (runs: Run[], from: number, to: number) => runs.filter((r) => Date.parse(r.at) > from && Date.parse(r.at) <= to);

/** What the singer can do, over all songs: in the last two weeks, and in the two before. */
export function abilities(all: Run[], now = Date.now()): Ability[] {
  const runs = focused(all);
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
    const of = (aside: boolean) => firstHits(recent.filter((r) => r.source === like.source && r.help === like.help && !!r.aside === aside).flatMap((r) => r.marks));
    const [focused, aside] = [of(false), of(true)];
    if (focused !== null && aside !== null) return { like, focused: Math.round(focused), aside: Math.round(aside) };
  }
  return null;
}

function patternsOf(m: Mark): string[] {
  const names: string[] = [];
  if (m.rest && m.at !== undefined) names.push("休みのあとの1音目");
  if (m.step) {
    const name = moveName(m.step);
    if (name) names.push(name);
  }
  if (m.vowel) names.push(`「${m.vowel satisfies Vowel}」で歌う音`);
  return names;
}

export interface Pattern {
  name: string;
  /** Notes sung. */
  count: number;
  /** Percent hit at once; null while there are not enough notes to tell. */
  rate: number | null;
}

/** The highest rate that `hits` of `n` leaves likely (Wilson's 95% limit). */
function likelyAtMost(hits: number, n: number): number {
  const z = 1.96;
  const p = hits / n;
  return (p + (z * z) / (2 * n) + z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
}

/** As many different notes a pattern must be met on: one hard place sung again and again is no pattern. */
const PLACES = 5;

/**
 * What is missed more often than the rest, and not by chance; then what may be, but was not sung often enough yet.
 * Notes of songs are compared with those of songs, and of drills with those of drills, as drills are easier.
 */
export function weakPatterns(runs: Run[], now = Date.now()): Pattern[] {
  const recent = within(focused(runs), now - 4 * PERIOD_DAYS * DAY, now);
  const groups = new Map<string, { n: number; hits: number; expected: number; places: Set<string> }>();
  for (const source of ["song", "drill"] as const) {
    const marks = recent.filter((r) => r.source === source).flatMap((r) => r.marks.map((m) => ({ m, place: `${r.songKey}|${m.at ?? m.midi}` }))).filter(({ m }) => m.entry !== null);
    const usual = marks.filter(({ m }) => hit(m)).length / Math.max(1, marks.length);
    for (const { m, place } of marks) {
      for (const name of patternsOf(m)) {
        const g = groups.get(name) ?? { n: 0, hits: 0, expected: 0, places: new Set() };
        groups.set(name, { n: g.n + 1, hits: g.hits + (hit(m) ? 1 : 0), expected: g.expected + usual, places: g.places.add(place) });
      }
    }
  }
  const all = [...groups].map(([name, g]) => ({ name, ...g, share: g.hits / g.n, usual: g.expected / g.n })).sort((a, b) => a.share - a.usual - (b.share - b.usual));
  const enough = (g: (typeof all)[number]) => g.n >= ENOUGH_FOR_PATTERN && g.places.size >= PLACES;
  const sure = all.filter((g) => enough(g) && likelyAtMost(g.hits, g.n) < g.usual);
  const open = all.filter((g) => g.n >= 10 && !enough(g) && g.share < g.usual - 0.1);
  return [
    ...sure.slice(0, 5).map((g) => ({ name: g.name, count: g.n, rate: Math.round(g.share * 100) })),
    ...open.slice(0, 2).map((g) => ({ name: g.name, count: g.n, rate: null })),
  ];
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
