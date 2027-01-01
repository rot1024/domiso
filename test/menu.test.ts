import { describe, expect, it } from "vitest";
import type { Plan } from "../src/karaoke/plan";
import type { Take } from "../src/karaoke/take";
import { weakPatterns } from "../src/progress/abilities";
import type { Mark, Run } from "../src/progress/marks";
import { historyOf, makeMenu, testsOf, type MenuSong } from "../src/progress/menu";

const today = new Date(2027, 0, 20, 12).getTime();
const ago = (days: number, hour = 12) => new Date(2027, 0, 20 - days, hour).toISOString();
const mark = (patch: Partial<Mark>): Mark => ({ midi: 60, length: 800, step: null, rest: false, entry: 0, settle: 0, steady: 0, drift: null, late: null, ...patch });
let id = 0;
const run = (days: number, marks: Mark[], more: Partial<Run> = {}): Run => ({ id: String(id++), at: ago(days), source: "song", songKey: "s", speed: 1, help: "none", marks, ...more });

/** Two parts of ten notes each, a second a note. */
const notes = Array.from({ length: 20 }, (_, i) => ({ start: i, end: i + 1, midi: 60 }));
const song: MenuSong = {
  key: "s", title: "曲", notes, seconds: 200, plans: [], takes: [], seen: {}, backing: true, judged: true,
  parts: [{ name: "A", start: 0, end: 10, first: 0, last: 9 }, { name: "B", start: 10, end: 20, first: 10, last: 19 }],
};
const sung = (from: number, to: number, entry = 0) => notes.slice(from, to).map((n) => mark({ at: n.start, entry }));
const pass = (days: number, from: number, to: number, entry = 0, more: Partial<Run> = {}) => run(days, sung(from, to, entry), { span: [from, to], ...more });
const tested = (days: number, right = 30) => run(days, [], { source: "drill", songKey: undefined, kind: "test", trial: { of: "test", asked: 48, right } });
/** With the week's test just done, unless the runs say otherwise. */
const menu = (runs: Run[], s: MenuSong | null = song, finished: string[] = []) => makeMenu([tested(1), ...runs], s, finished, today);
const kinds = (runs: Run[], s: MenuSong | null = song) => menu(runs, s).map((i) => i.kind);
const item = (runs: Run[], kind: string, s: MenuSong | null = song) => menu(runs, s).find((i) => i.kind === kind);
/** Two notes at a time, of several moves, with how many of 10 were missed of each. */
const moved = (days: number, misses: Record<number, number>) =>
  run(days, Object.entries(misses).flatMap(([step, miss]) => Array.from({ length: 60 }, (_, i) => mark({ step: Number(step), midi: 55 + (i % 7), entry: (i * 3) % 10 < miss ? -80 : 0 }))), { source: "drill", songKey: undefined, kind: "moves", help: "cue" });
const take = (days: number, to = 20, hour = 12) => ({ id: `take${days}-${hour}`, created: ago(days, hour), score: 50, points: Array.from({ length: to * 2 }, (_, i) => ({ t: i / 2, m: 60, r: i / 2 })) }) as Take;
const plan = (days: number, finished = false) => ({ id: `plan${days}`, created: ago(days, 13), focus: ["a"], progress: {}, phrases: [], finished }) as unknown as Plan;

describe("today's menu", () => {
  it("begins with finding out", () => {
    expect(kinds([], null)).toEqual(["warmup", "moves"]);
    expect(item([], "moves", null)).toMatchObject({ step: null, done: false });
    expect(kinds([])).toEqual(["warmup", "moves", "whole"]);
    expect(item([], "whole")).toMatchObject({ first: true, minutes: 4 });
    // Sung before there were records: it is no new song.
    expect(item([], "whole", { ...song, takes: [take(5)] })).toMatchObject({ first: false });
  });

  it("is about the move that is missed, and warms up with its like", () => {
    const runs = [moved(2, { [-2]: 7, 5: 1, 4: 0 })];
    expect(item(runs, "moves")).toMatchObject({ step: -2, title: "「全音下がる」を直す", why: "一発で入れたのは30%、低く外しやすい" });
    expect(item(runs, "warmup")).toMatchObject({ tones: "down" });
  });

  it("takes turns between the two worst moves, whichever is worse by now", () => {
    const first = moved(3, { [-2]: 8, 5: 6, 4: 0, 2: 0, 1: 0 });
    expect(item([first], "moves")).toMatchObject({ step: -2 });
    const many = (step: number) => run(2, Array.from({ length: 20 }, () => mark({ step })), { source: "drill", kind: "moves", help: "cue" });
    const then = { ...first, at: ago(4), kind: undefined };
    const ranked = { ...moved(3, { [-2]: 8, 5: 6, 4: 0, 2: 0, 1: 0 }), kind: undefined };
    expect(item([then, ranked, many(-2)], "moves")).toMatchObject({ step: 5 });
    expect(item([then, ranked, many(5)], "moves")).toMatchObject({ step: -2 });
  });

  it("stays the same while it is worked through", () => {
    const past = [moved(2, { [-2]: 7, 5: 1, 4: 0 }), pass(1, 0, 20), pass(1, 10, 20, 90), pass(1, 10, 20, 90)];
    const now = [moved(0, { 5: 10 }), pass(0, 0, 20, 90), pass(0, 10, 20)];
    const same = (s: MenuSong, after: MenuSong, finished: string[] = []) => {
      const [begun, later] = [menu(past, s), menu([...past, ...now], after, finished)];
      const ids = (m: typeof begun) => m.map((i) => [i.kind, i.title]);
      expect(ids(later)).toEqual(ids(begun));
      expect(begun.every((i) => !i.done)).toBe(true);
      return later.map((i) => [i.kind, i.done]);
    };
    expect(same(song, { ...song, takes: [take(0)] })).toEqual([["warmup", false], ["moves", true], ["part", true], ["recall", true]]);
    // A take is looked at, and a plan is made from it.
    const s = { ...song, takes: [take(1)] };
    expect(same(s, { ...s, plans: [plan(0)], seen: { [take(1).id]: ago(0) } })[2]).toEqual(["step", true]);
    // A plan is finished, and there is a take newer than it.
    expect(same({ ...song, plans: [plan(3)], takes: [take(1)] }, { ...song, plans: [plan(3, true)], takes: [take(1)] }, ["plan:plan3"])[2]).toEqual(["step", true]);
    // A new plan is practised, next to one finished long ago.
    now.push(pass(0, 0, 20, 0, { kind: "plan", planId: "plan0" }));
    const old = { ...song, plans: [plan(9, true)], takes: [take(1)] };
    expect(same(old, { ...old, plans: [plan(0), plan(9, true)], seen: { [take(1).id]: ago(0) } })[2]).toEqual(["step", true]);
    expect(menu([...past, ...now], old)[2].title).toBe("歌った結果を見る");
  });

  it("does not take practice next to other work for practice with full attention", () => {
    const aside = [{ ...moved(0, { 5: 0 }), kind: undefined, aside: true }, pass(0, 0, 20, 0, { aside: true })];
    expect(menu(aside).some((i) => i.done)).toBe(false);
  });

  it("takes what was gone through to its end as done, however little was sung", () => {
    expect(menu([], null, ["moves"]).map((i) => i.done)).toEqual([false, true]);
  });

  it("asks for the worst part, then for the whole song again after some days", () => {
    const runs = [run(3, [...sung(0, 10), ...sung(10, 20, 90)], { span: [0, 20] })];
    expect(item(runs, "part")).toMatchObject({ part: { name: "B" } });
    expect(item(runs, "whole")).toMatchObject({ first: false, done: false });
    expect(kinds([...runs, pass(1, 0, 20, 90)])).not.toContain("whole");
    // Once over it is not enough for a part.
    expect(item([...runs, pass(0, 0, 20)], "part")).toMatchObject({ done: false });
    expect(item([...runs, pass(0, 0, 20)], "whole")).toMatchObject({ done: true });
    // Nor are parts, one by one, the whole song.
    expect(item([...runs, pass(0, 0, 10, 0, { kind: "part" }), pass(0, 10, 20, 0, { kind: "part" })], "whole")).toMatchObject({ done: false });
    expect(item([...runs, ...Array.from({ length: 6 }, () => pass(0, 0, 10))], "whole")).toMatchObject({ done: false });
  });

  it("goes by the last time a part was sung", () => {
    const runs = [pass(5, 0, 10), pass(4, 0, 10), pass(1, 0, 10, 90)];
    expect(item(runs, "part")).toMatchObject({ part: { name: "A" }, why: "曲で、いちばん外している所。前回合っていた音は0%" });
  });

  it("brings back a part that went well", () => {
    const runs = [pass(2, 0, 20), pass(1, 10, 20)];
    expect(item(runs, "recall")).toMatchObject({ part: { name: "A" }, done: false });
    expect(item([...runs, pass(0, 10, 20)], "recall")).toMatchObject({ done: false });
    expect(item([...runs, pass(0, 0, 10)], "recall")).toMatchObject({ part: { name: "A" }, done: true });
  });

  it("looks at a whole take once, and not at those of a part", () => {
    const runs = [pass(1, 0, 20, 90)];
    const takes = [take(1, 10, 15), take(1)];
    expect(item(runs, "step", { ...song, takes })).toMatchObject({ step: { kind: "review", take: takes[1] }, done: false });
    expect(kinds(runs, { ...song, takes, seen: { [takes[1].id]: ago(1, 18) } })).toContain("part");
  });

  it("looks at the very first take on the same day", () => {
    const s = { ...song, takes: [take(0)] };
    expect(menu([pass(0, 0, 20)], s).slice(2)).toMatchObject([{ kind: "whole", done: true }, { kind: "step", done: false }]);
  });

  it("does not ask for parts while nothing can be judged, but knows what was sung", () => {
    const s = { ...song, judged: false };
    const runs = [pass(4, 0, 10), pass(4, 10, 20, 90)];
    expect(kinds(runs, s)).toEqual(["warmup", "moves", "whole"]);
    const blind = (to: number) => run(0, [], { unjudged: to, span: [0, to] });
    expect(item([...runs, blind(20)], "whole", s)).toMatchObject({ done: true });
    expect(item([...runs, blind(10), blind(10), blind(10)], "whole", s)).toMatchObject({ done: false });
  });
});

describe("a move at one place in the key", () => {
  // Ten others, mi-do missed, and la-fa, as large, not.
  const keyed = (days: number, missed: (degree: number) => boolean) =>
    run(days, Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? mark({ step: 2, degree: 2, at: i }) : mark({ step: -4, degree: i % 3 === 1 ? 0 : 5, at: i, entry: missed(i % 3 === 1 ? 0 : 5) ? -80 : 0 }))));
  const others = (days: number) => run(days, Array.from({ length: 40 }, (_, i) => mark({ step: 1, degree: 0, at: 100 + i })));
  it("is practised in its key if the same move goes well elsewhere", () => {
    const bad = [keyed(2, (d) => d === 0), others(2)];
    expect(item(bad, "moves")).toMatchObject({ step: -4, from: 4, title: "「ミからドへ下がる」を直す" });
    const { sure } = weakPatterns(bad, today);
    expect(sure.map((p) => p.name)).toEqual(["ミからドへ下がる"]);
  });
  it("is the move itself if it is missed everywhere", () => {
    const i = item([keyed(2, () => true), others(2)], "moves")!;
    expect(i).toMatchObject({ step: -4, title: "「長3度下がる」を直す" });
    expect(i).not.toHaveProperty("from");
  });
  it("is found next to a move that is hard anywhere, and through records without a key", () => {
    const of = (from: number, n: number, good: number, step: number, degree?: number) => Array.from({ length: n }, (_, i) => mark({ step, ...(degree === undefined ? {} : { degree }), at: from + i, entry: i % 10 < good ? 0 : -80 }));
    const names = (marks: Mark[]) => weakPatterns([run(2, marks)], today).sure.map((p) => p.name);
    expect(names([...of(0, 30, 1, -4, 0), ...of(100, 30, 5, -4, 5), ...of(200, 40, 9, 2, 2)])).toContain("ミからドへ下がる");
    expect(names([...of(0, 40, 4, -4), ...of(50, 20, 4, -4, 0), ...of(100, 20, 10, -4, 5), ...of(200, 40, 9, 2, 2)])).toContain("ミからドへ下がる");
    // Notes without a key do not tell that it goes well elsewhere.
    expect(names([...of(0, 40, 10, -4), ...of(50, 20, 1, -4, 0), ...of(200, 40, 9, 2, 2)])).not.toContain("ミからドへ下がる");
  });
  it("does not fail with few records", () => {
    for (let n = 0; n < 60; n++) {
      const marks = [mark({ step: -4, degree: 0, at: 0 }), mark({ step: -4, degree: 5, at: 1 }), ...Array.from({ length: n }, (_, i) => mark({ step: 2, degree: 2, at: 2 + i }))];
      expect(weakPatterns([run(2, marks)], today).sure).toEqual([]);
    }
  });
  it("leaves the other turn to another move", () => {
    const both = run(2, [
      ...Array.from({ length: 30 }, (_, i) => mark({ step: -4, degree: 0, at: i, entry: -80 })),
      ...Array.from({ length: 30 }, (_, i) => mark({ step: -4, degree: 5, at: 50 + i, entry: i % 2 ? -80 : 0 })),
      ...Array.from({ length: 30 }, (_, i) => mark({ step: 5, degree: 0, at: 100 + i, entry: i % 2 ? -80 : 0 })),
      ...Array.from({ length: 90 }, (_, i) => mark({ step: 2, degree: 2, at: 200 + i })),
    ]);
    const practised = run(1, Array.from({ length: 20 }, () => mark({ step: -4, degree: 0 })), { source: "drill", kind: "moves", help: "none" });
    // Hard from anywhere, it is not practised from one place alone.
    expect(weakPatterns([both], today).sure.map((p) => p.step)).toEqual(expect.arrayContaining([-4, -4, 5]));
    expect(item([both], "moves")).toMatchObject({ step: -4, title: "「長3度下がる」を直す" });
    expect(item([both, practised], "moves")).toMatchObject({ step: 5 });
  });
  it("cannot be told from the move without having sung it elsewhere", () => {
    const only = run(2, Array.from({ length: 20 }, (_, i) => mark({ step: -4, degree: 0, at: i, entry: -80 })));
    expect(weakPatterns([only, others(2)], today).sure.map((p) => p.name)).toEqual(["長3度下がる"]);
  });
});

describe("tests and causes in the menu", () => {
  it("asks for a test once a week, but not on the first day", () => {
    const second = (runs: Run[], finished: string[] = []) => makeMenu(runs, null, finished, today)[1];
    expect(second([]).kind).toBe("moves");
    expect(second([pass(0, 0, 20)]).kind).toBe("moves");
    expect(second([pass(2, 0, 20)])).toMatchObject({ kind: "test", done: false });
    expect(second([tested(6)]).kind).toBe("moves");
    expect(second([tested(7)]).kind).toBe("test");
    // It stays there on the day it is done.
    expect(second([tested(7), tested(0)], ["test"])).toMatchObject({ kind: "test", done: true });
    expect(testsOf([tested(7, 24), tested(0, 36)]).map((t) => t.rate)).toEqual([75, 50]);
  });

  it("looks for the cause where singing it again did not help", () => {
    const bad = [1, 2, 3].map((d) => pass(d, 10, 20, 90));
    expect(item(bad.slice(1), "part")).toMatchObject({ part: { name: "B" } });
    const parted = { ...song, notes: notes.map((n) => (n.start === 9 ? { ...n, end: 9.3 } : n)) };
    expect(item(bad, "cause", parted)).toMatchObject({ from: 10, done: false });
    const looked = run(2, [], { source: "drill", kind: "cause", trial: { of: "base", from: 10, asked: 10, right: 2 } });
    expect(item([...bad, looked], "part", parted)).toMatchObject({ part: { name: "B" } });
  });

  it("finds it for a phrase that starts with the song", () => {
    const bad = [1, 2, 3].map((d) => pass(d, 0, 10, 90));
    expect(item(bad, "cause")).toMatchObject({ from: 0, done: false });
    // Another phrase looked into is not this one.
    expect(menu(bad, song, ["cause:s|7"]).some((i) => i.done)).toBe(false);
    expect(menu(bad, song, ["cause:s|0"]).find((i) => i.kind === "cause")?.done).toBe(true);
  });
});

describe("when a part comes back", () => {
  const part = notes.slice(0, 10);
  const days = (sungOn: [number, number, Partial<Run>?][], backing = true) => {
    const due = historyOf(part, sungOn.map(([d, entry, more]) => pass(d, 0, 10, entry, more)), backing)!.due;
    return due === null ? null : Math.round((new Date(2027, 0, 20).getTime() - due) / 86400_000);
  };
  it("is later each time it is still there, but not for singing it again at once", () => {
    expect(days([[10, 0]])).toBe(9);
    expect(days([[10, 0], [9, 0]])).toBe(6);
    expect(days([[10, 0], [9, 0], [8, 0], [7, 0]])).toBe(6);
    expect(days([[10, 0], [9, 0], [6, 0]])).toBe(-1);
  });
  it("is not later for singing along", () => {
    expect(days([[10, 0], [9, 0, { help: "along" }]])).toBe(9);
    expect(days([[10, 0], [9, 0, { help: "along" }]], false)).toBe(6);
  });
  it("does not go by what was sung next to other work", () => {
    expect(days([[10, 0], [9, 90, { aside: true }]])).toBe(9);
  });
  it("is not set while it goes wrong", () => {
    expect(days([[10, 0], [9, 90]])).toBeNull();
    expect(days([[9, 90], [8, 0]])).toBe(7);
  });
});
