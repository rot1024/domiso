import type { NextStep } from "../karaoke/next-step";
import type { Plan } from "../karaoke/plan";
import type { SongNote } from "../karaoke/song";
import type { Part } from "../karaoke/SongShape";
import type { Take } from "../karaoke/take";
import type { Pattern as Tones } from "../theory";
import { phrasesOf, worstOf } from "../trials/cause";
import { abilities, noteStates, weakPatterns, type Pattern } from "./abilities";
import { measurable, type Run } from "./marks";

export interface MenuSong {
  key: string;
  title: string;
  notes: SongNote[];
  parts: Part[];
  /** How long singing all of it takes, in seconds. */
  seconds: number;
  plans: Plan[];
  takes: Take[];
  /** When each take was looked at first, by its id. If there is no plan from one of them, none was wanted. */
  seen: Record<string, string>;
  /** Whether there is a backing to sing to alone. */
  backing: boolean;
  /** Whether singing with the song is judged at present: if not, how its parts go is not known any more. */
  judged: boolean;
}

/** What to do, without what starting it takes. */
export type Task =
  /** The chord drill; `holdMs` if notes should be held longer than usual. */
  | { kind: "warmup"; tones: Tones; holdMs: number | null }
  /** Two notes at a time, about one move (`from` one place in the key, in semitones above do), or about whatever is missed most. */
  | { kind: "moves"; step: number | null; from?: number }
  /** Practise by plan, or find in a take what to practise. */
  | { kind: "step"; step: NextStep }
  | { kind: "part"; part: Part }
  /** Find out why a phrase goes wrong however often it is sung; `from`: where it starts. */
  | { kind: "cause"; from: number }
  /** Melodies never heard before. */
  | { kind: "test" }
  /** Is a part that went well before still there? */
  | { kind: "recall"; part: Part }
  | { kind: "whole"; first: boolean };

export type MenuItem = Task & { title: string; why: string; minutes: number; done: boolean };

/** Notes held for the day to count as done. */
const DONE = { warmup: 10, moves: 30, plan: 20 };
/** A part that went well is sung again after so many days, later each time it is still there. */
const INTERVALS = [1, 3, 7, 14, 30];
/** The whole song is sung this often, in days: every day would cost voice and show little that is new. */
const WHOLE_EVERY = 3;
/** From here on, holding a note is what to work on, in cents. */
const DRIFTING = 20;
/** After as many days without success, singing it again is not what helps. */
export const STUCK_DAYS = 3;
const CAUSE_EVERY = 14;
const TEST_EVERY = 7;
/** Tests less far apart than this, in percent, may be so by chance: there are about fifty notes in one. */
export const MEASURED = 15;

/** The tests with new melodies, newest first. */
export const testsOf = (runs: Run[]): { at: number; rate: number }[] =>
  runs
    .flatMap((r) => (r.kind === "test" && r.trial?.asked ? [{ at: Date.parse(r.at), rate: Math.round((r.trial.right / r.trial.asked) * 100) }] : []))
    .sort((a, b) => b.at - a.at);

const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
/** Days between two midnights, one of which may be an hour off in summer. */
const daysBetween = (a: number, b: number) => Math.round((b - a) / 86400_000);

/**
 * What to practise today. Chosen by what was known when the day began, so that it stays the same while it is worked
 * through; only what is done is taken from today. `finished`: what was gone through to its end, whatever was sung.
 */
export function makeMenu(all: Run[], song: MenuSong | null, finished: string[] = [], now = Date.now()): MenuItem[] {
  const today = midnight(now);
  const focused = all.filter((r) => !r.aside);
  const before = all.filter((r) => Date.parse(r.at) < today);
  const sungToday = focused.filter((r) => Date.parse(r.at) >= today);
  const { sure, open } = weakPatterns(before, today);
  const weak = sure.filter((p) => p.step !== undefined);
  const maybe = open.find((p) => p.step !== undefined);
  const done = (what: "warmup" | "moves", runs: Run[]) => finished.includes(what) || count(runs) >= DONE[what];
  const [test] = testsOf(before);
  const second: MenuItem =
    before.length && (!test || daysBetween(midnight(test.at), today) >= TEST_EVERY)
      ? { kind: "test", title: "初めての旋律を歌う", why: "週に1回のテスト。覚えた曲ではなく、歌の力そのものを測る", minutes: 3, done: finished.includes("test") }
      : { ...moves(turn(weak, before), maybe), done: done("moves", sungToday.filter((r) => r.kind === "moves")) };
  return [
    { ...warmUp(before, weak[0]?.step, today), done: done("warmup", sungToday.filter((r) => r.source === "drill" && !r.kind)) },
    second,
    ...(song ? ofSong(song, before, sungToday, today, finished) : []),
  ];
}

const count = (runs: Run[]) => runs.reduce((n, r) => n + r.marks.length + (r.unjudged ?? 0), 0);

type Chosen = Omit<MenuItem, "done">;

function warmUp(before: Run[], step: number | undefined, today: number): Chosen & { kind: "warmup"; tones: Tones; holdMs: number | null } {
  const drift = abilities(before, today).find((a) => a.id === "drift")!.value;
  const holdMs = drift !== null && drift > DRIFTING ? 2000 : null;
  // Steps are met in a scale, and larger moves in a chord.
  const tones: Tones = step === undefined || Math.abs(step) > 2 ? "triad" : step > 0 ? "five" : "down";
  const name = { triad: "ドミソ", five: "ドレミファソ", down: "ドシラソファ" }[tones];
  const why = holdMs ? `${name}。伸ばす間に${drift}¢ずれるので、2秒ずつ保つ` : `${name}。ピアノの音に、一発で入る`;
  return { kind: "warmup", tones, holdMs, title: "声を合わせる", why, minutes: 3 };
}

/**
 * The two worst take turns: coming back to one after a day keeps more of it than going on with it every day.
 * Chosen by which was practised longer ago, as their order changes with the practice.
 */
function turn(weak: Pattern[], before: Run[]): Pattern | undefined {
  const last = new Map<number, number>();
  for (const [day, runs] of byDay(before.filter((r) => r.kind === "moves"))) {
    const counts = new Map<number, number>();
    for (const m of runs.flatMap((r) => r.marks)) if (m.step) counts.set(m.step, (counts.get(m.step) ?? 0) + 1);
    const [most] = [...counts].sort((a, b) => b[1] - a[1]);
    if (most) last.set(most[0], day);
  }
  const since = (p: Pattern) => last.get(p.step!) ?? 0;
  // A move and one place of it are the same practice here.
  const moves = weak.filter((p, i) => weak.findIndex((q) => q.step === p.step) === i);
  return moves.slice(0, 2).sort((a, b) => since(a) - since(b))[0];
}

function moves(weak: Pattern | undefined, maybe: Pattern | undefined): Chosen & { kind: "moves"; step: number | null; from?: number } {
  const { step = null, from } = weak ?? maybe ?? {};
  const rest = { kind: "moves" as const, step, ...(from === undefined ? {} : { from }), minutes: 5 };
  if (weak) return { ...rest, title: `「${weak.name}」を直す`, why: `一発で入れたのは${weak.rate}%${weak.tends ? `、${TENDS[weak.tends]}` : ""}` };
  if (maybe) return { ...rest, title: `「${maybe.name}」を調べる`, why: "外しやすいかもしれない動き。回数を増やして確かめる" };
  return { ...rest, title: "2つの音をつなぐ", why: "はっきり外しやすい動きは、まだありません。いろいろな動きで調べる" };
}

export const TENDS = { low: "低く外しやすい", high: "高く外しやすい" };

/** How many times the notes that can be judged were gone over, and the share of them that were at all. */
function coverage(notes: SongNote[], runs: Run[]): { times: number; share: number } {
  const judged = notes.filter(measurable);
  const over = new Set<SongNote>();
  let times = 0;
  for (const r of runs) {
    const at = r.marks.flatMap((m) => (m.at === undefined ? [] : [m.at]));
    // Earlier runs do not tell, but were sung at least from the first note measured to the last.
    const [from, to] = r.span ?? (at.length ? [Math.min(...at), Math.max(...at) + 0.1] : [0, 0]);
    for (const n of judged) {
      if (n.start < from - 0.05 || n.start >= to) continue;
      over.add(n);
      times++;
    }
  }
  return judged.length ? { times: times / judged.length, share: over.size / judged.length } : { times: 0, share: 0 };
}

/** Sung through, but for a pause or a few skipped seconds. */
const THROUGH = 0.8;
/** Parts sung one by one do not count. With or without the voice to follow does not matter: the song was gone over. */
const throughout = (notes: SongNote[], runs: Run[]) => coverage(notes, runs.filter((r) => !r.kind)).share >= THROUGH;

/** Takes are also made of parts sung again and again, and of songs broken off. */
function ofWhole(take: Take, notes: SongNote[]): boolean {
  const seconds = new Set(take.points.map((p) => Math.floor(p.t)));
  return notes.filter((n) => seconds.has(Math.floor(n.start))).length >= notes.length * THROUGH;
}

function byDay(runs: Run[]): [number, Run[]][] {
  const days = new Map<number, Run[]>();
  for (const r of runs) {
    const day = midnight(Date.parse(r.at));
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  return [...days].sort(([a], [b]) => a - b);
}

/** Share of the notes sung that were right; null if too few were sung. */
function share(notes: SongNote[], runs: Run[]): number | null {
  const states = noteStates(notes, runs).filter((_, i) => measurable(notes[i]));
  const sung = states.filter((s) => s !== null);
  return sung.length && sung.length >= states.length / 2 ? sung.filter((s) => s === "ok").length / sung.length : null;
}

/** How a part went when it was last sung, and when to sing it again if it went well. */
export interface History {
  ok: number;
  due: number | null;
  /** On how many days it was sung since it last went well. */
  tries: number;
  /** The day it last went well. */
  since: number;
}

const GOOD = 0.85;

/** `backing`: whether the song can be sung without a voice to follow. Then only that proves that a part is remembered. */
export function historyOf(notes: SongNote[], runs: Run[], backing: boolean): History | null {
  let level = 0;
  let due = 0;
  let since = 0;
  let tries = 0;
  let last: number | null = null;
  for (const [day, rs] of byDay(runs.filter((r) => r.kind !== "plan" && !r.aside))) {
    const ok = share(notes, rs);
    if (ok === null) continue;
    last = ok;
    if (ok < GOOD) {
      level = 0;
      tries++;
      continue;
    }
    since = day;
    tries = 0;
    if (level) {
      // Sung again too early, or along with the song, it proves nothing.
      const own = share(notes, backing ? rs.filter((r) => r.help === "none") : rs);
      if (day < due || own === null || own < GOOD) continue;
    }
    level = Math.min(level + 1, INTERVALS.length);
    due = new Date(day).setDate(new Date(day).getDate() + INTERVALS[level - 1]);
  }
  return last === null ? null : { ok: last, due: level ? due : null, tries, since };
}

/** Where the worst phrase of a part starts; null if the part was looked into lately, or has none that can be. */
function phraseToAsk(song: MenuSong, part: Part, past: Run[], before: Run[], start: number): number | null {
  const inside = (t: number | undefined) => t !== undefined && t >= part.start - 0.1 && t < part.end;
  const lately = before.some((r) => r.kind === "cause" && r.songKey === song.key && inside(r.trial?.from) && daysBetween(midnight(Date.parse(r.at)), start) < CAUSE_EVERY);
  const worst = worstOf(phrasesOf(song.notes, past).filter((p) => inside(p.phrase.start)));
  return lately || !worst ? null : worst.phrase.start;
}

function ofSong(song: MenuSong, before: Run[], today: Run[], start: number, finished: string[]): MenuItem[] {
  const { notes } = song;
  const mine = (runs: Run[]) => runs.filter((r) => r.source === "song" && r.songKey === song.key);
  const [past, now] = [mine(before), mine(today)];
  const isPast = (x: { created: string }) => Date.parse(x.created) < start;
  const parts = song.judged
    ? song.parts.flatMap((part) => {
        const of = notes.slice(part.first, part.last + 1);
        const history = historyOf(of, past, song.backing);
        return history ? [{ part, history, sung: coverage(of, now.filter((r) => r.kind !== "plan")) }] : [];
      })
    : [];
  const alone = song.backing ? "お手本なしで、" : "";

  const plan = song.plans.find(isPast);
  const planned = now.filter((r) => plan && r.planId === plan.id);
  const endedToday = !!plan && finished.includes(`plan:${plan.id}`);
  const takes = song.takes.filter((t) => ofWhole(t, notes));
  const look = (take: Take): MenuItem => ({
    kind: "step",
    step: { kind: "review", take },
    title: "歌った結果を見る",
    why: `${song.title}、前回の音程正解率は${take.score}%。直すフレーズを選び出す`,
    minutes: 2,
    done: !!song.seen[take.id],
  });
  const take = takes.find(isPast);
  const unseen = take && !(Date.parse(song.seen[take.id] ?? "") < start) && (!plan || take.created > plan.created);
  const weak = parts.filter((p) => p.history.due === null).sort((a, b) => a.history.ok - b.history.ok)[0];
  const stuck = weak && weak.history.tries >= STUCK_DAYS ? phraseToAsk(song, weak.part, past, before, start) : null;
  const items: MenuItem[] = [];
  if (plan && (!plan.finished || endedToday)) {
    const cleared = plan.focus.filter((id) => plan.progress[id]?.cleared).length;
    const left = plan.focus.length - cleared;
    const why = plan.finished ? "最後まで終わりました" : left > 0 ? `直すフレーズ、あと${left}つ` : "直したフレーズをつなげて歌う";
    // Unjudged notes include those of the examples heard in between.
    const sung = planned.reduce((n, r) => n + r.marks.length + (r.unjudged ?? 0) / 3, 0);
    items.push({ kind: "step", step: { kind: "practise", plan, cleared }, title: `${song.title}の練習プラン`, why, minutes: 8, done: endedToday || sung >= DONE.plan });
  } else if (unseen) items.push(look(take));
  else if (weak && stuck !== null) {
    items.push({
      kind: "cause",
      from: stuck,
      title: "外す原因を調べる",
      why: `${song.title}の「${weak.part.name}」は、${weak.history.tries}日歌っても直っていない。歌い方を変えて比べる`,
      minutes: 4,
      done: finished.includes(`cause:${song.key}|${stuck}`),
    });
  } else if (weak) {
    items.push({
      kind: "part",
      part: weak.part,
      title: `「${weak.part.name}」をくり返す`,
      why: `${song.title}で、いちばん外している所。前回合っていた音は${Math.round(weak.history.ok * 100)}%`,
      minutes: 5,
      // More than once: singing the whole song goes over it, too.
      done: weak.sung.times >= 1.8,
    });
  }

  const whole = byDay(past.filter((r) => !r.aside)).filter(([, rs]) => throughout(notes, rs)).at(-1)?.[0];
  if (whole === undefined || daysBetween(whole, start) >= WHOLE_EVERY) {
    const first = !past.length && !song.takes.some(isPast) && !plan;
    const why = first
      ? "最後まで歌って、難しい所を見つける。うまく歌えなくて大丈夫"
      : `${whole === undefined ? "" : `前に通してから${daysBetween(whole, start)}日。`}${alone}どこまで歌えるか`;
    const done = throughout(notes, now);
    items.push({ kind: "whole", first, title: `${song.title}を通しで歌う`, why, minutes: Math.max(1, Math.ceil(song.seconds / 60)), done });
    // A take of today is for another day, but on the first there is nothing else to go on with.
    const made = first && done && takes.at(-1);
    if (made) items.push(look(made));
    return items;
  }
  const again = parts.filter((p) => p.history.due !== null && p.history.due <= start).sort((a, b) => a.history.due! - b.history.due!)[0];
  if (again) {
    items.push({
      kind: "recall",
      part: again.part,
      title: `「${again.part.name}」のおさらい`,
      why: `前に歌えてから${daysBetween(again.history.since, start)}日。${alone}覚えているか`,
      minutes: 2,
      done: again.sung.share >= THROUGH,
    });
  }
  return items;
}
