import { describe, expect, it } from "vitest";
import { abilities, noteStates, standing, weakPatterns } from "../src/progress/abilities";
import { parseBackup } from "../src/progress/backup";
import { measure, songMarks, vowelOf, type Mark, type Point, type Run } from "../src/progress/marks";

/** A voice from `from` to `to`, whose pitch is given by the time since it started. */
const voice = (from: number, to: number, pitch: (t: number) => number | null): Point[] =>
  Array.from({ length: Math.round((to - from) / 0.025) }, (_, i) => ({ t: from + i * 0.025, m: pitch(i * 0.025) }));

describe("measuring a note", () => {
  it("tells coming in low and correcting from being low throughout", () => {
    const corrected = measure(voice(0, 1, (t) => (t < 0.3 ? 59 : 60)), 60, 0, 1, true)!;
    expect(corrected.entry).toBe(-100);
    expect(corrected.settle).toBe(300);
    expect(corrected.steady).toBe(0);
    const low = measure(voice(0, 1, () => 59.4), 60, 0, 1, true)!;
    expect(low).toMatchObject({ entry: -60, settle: null, steady: -60 });
  });

  it("finds a held note that sinks, and a late start", () => {
    const m = measure(voice(0, 2, (t) => (t < 0.2 ? null : 60 - t * 0.2)), 60, 0, 2, true)!;
    expect(m.drift).toBeLessThan(-10);
    expect(m.late).toBe(200);
  });

  it("sees no start where the voice went on through the rest", () => {
    expect(measure(voice(-0.5, 1, () => 60), 60, 0, 1, true)!.late).toBeNull();
  });

  it("does not take another octave for a wrong note", () => {
    expect(measure(voice(0, 1, () => 48.1), 60, 0, 1, true)).toMatchObject({ entry: 10, steady: 10 });
  });

  it("says nothing of a note that was not sung", () => {
    expect(measure(voice(0, 1, () => null), 60, 0, 1, true)).toBeNull();
    expect(measure([], 60, 0, 1, true)).toBeNull();
  });
});

describe("marks of a song", () => {
  const notes = [
    { start: 1, end: 2, midi: 60, lyric: "きゃ" },
    { start: 2, end: 3, midi: 64, lyric: "ー" },
    { start: 4, end: 5, midi: 62, lyric: "ソン" },
    { start: 5, end: 6, midi: 60, lyric: "ず", doubt: ["pitch" as const] },
  ];
  const sung = voice(0, 7, () => 60);

  it("know the interval, rests and vowels, and leave out doubtful notes", () => {
    const marks = songMarks(notes, notes, sung, 1);
    expect(marks.map((m) => [m.at, m.step, m.rest, m.vowel])).toEqual([
      [1, null, true, "あ"],
      [2, 4, false, "あ"],
      [4, null, true, "お"],
    ]);
  });

  it("know where in the key they are, also after a change of key", () => {
    expect(songMarks(notes, notes, sung, 1, [0, 0, 2, 2]).map((m) => m.degree)).toEqual([0, 4, 0]);
    expect(songMarks(notes, notes, sung, 1)[0]).not.toHaveProperty("degree");
  });

  it("leave out notes that were only partly heard", () => {
    expect(songMarks(notes, notes, sung.filter((p) => p.t > 1.5 && p.t < 4.5), 1).map((m) => m.at)).toEqual([2]);
  });

  it("give times as they passed for the singer, at any speed", () => {
    const slow = voice(0, 14, (t) => (t > 2.0 && t < 2.3 ? 59 : 60)).map((p) => ({ t: p.t * 0.5, m: p.m }));
    expect(songMarks(notes, notes, slow, 0.5)[0].settle).toBeGreaterThan(200);
  });

  it("have no vowel without a syllable", () => {
    expect(vowelOf([{ start: 0, end: 1, midi: 60, lyric: "ん" }], 0)).toBeUndefined();
    expect(vowelOf([{ start: 0, end: 1, midi: 60 }], 0)).toBeUndefined();
  });
});

const mark = (patch: Partial<Mark>): Mark => ({ midi: 60, length: 800, step: null, rest: false, entry: 0, settle: 0, steady: 0, drift: null, late: null, ...patch });
const now = Date.parse("2027-01-20T00:00:00Z");
const run = (marks: Mark[], daysAgo = 1): Run => ({
  id: String(Math.random()), at: new Date(now - daysAgo * 86400_000).toISOString(), source: "song", songKey: "s", speed: 1, help: "none", marks,
});
const times = (n: number, m: Mark) => Array.from({ length: n }, () => m);

describe("abilities", () => {
  it("compare two weeks with the two before", () => {
    const before = run([...times(20, mark({})), ...times(20, mark({ entry: -80 }))], 20);
    const after = run([...times(30, mark({})), ...times(10, mark({ entry: -80 }))]);
    expect(abilities([before, after], now).find((a) => a.id === "first")).toMatchObject({ value: 75, was: 50 });
  });

  it("stay open until there are enough notes", () => {
    expect(abilities([run(times(5, mark({})))], now).every((a) => a.value === null)).toBe(true);
  });

  it("find only weak spots that are not chance", () => {
    const good = times(300, mark({ step: 2 }));
    const semitones = Array.from({ length: 80 }, (_, i) => mark({ step: 1, entry: i % 2 ? 90 : 0, at: i % 8 }));
    const few = [...times(5, mark({ step: -4 })), ...times(7, mark({ step: -4, entry: -90 }))];
    expect(weakPatterns([run([...good, ...semitones, ...few])], now)).toEqual({
      sure: [{ name: "半音上がる", step: 1, count: 80, rate: 50, tends: "high" }],
      open: [{ name: "長3度下がる", step: -4, count: 12, rate: null }],
    });
  });
});

describe("weak patterns", () => {
  const many = (n: number, f: (i: number) => Partial<Mark>) => Array.from({ length: n }, (_, i) => mark({ at: i, ...f(i) }));

  it("name a combination only if it is harder than either part of it", () => {
    const vowels = ["あ", "い"] as const;
    // Going up a fourth, and い, are each fine without the other.
    const sung = many(400, (i) => ({ step: i % 4 < 2 ? 5 : 2, vowel: vowels[i % 2], entry: i % 4 === 1 && i % 5 ? -90 : 0 }));
    expect(weakPatterns([run(sung)], now).sure).toContainEqual({ name: "「い」で歌う音で、4度上がる", count: 100, rate: 20, tends: "low" });
    const all = many(400, (i) => ({ step: i % 4 < 2 ? 5 : 2, vowel: vowels[i % 2], entry: i % 4 < 2 && i % 5 ? -90 : 0 }));
    expect(weakPatterns([run(all)], now).sure.map((p) => p.name)).toEqual(["4度上がる"]);
  });

  it("find the end of the range where it goes wrong", () => {
    const sung = many(200, (i) => ({ midi: 55 + (i % 10), entry: i % 10 > 7 ? -90 : 0 }));
    expect(weakPatterns([run(sung)], now).sure.map((p) => p.name)).toEqual(["高い音（D4から上）"]);
  });

  it("forget what was put right", () => {
    const other = many(60, () => ({ step: 2 }));
    const was = run([...many(100, () => ({ step: 1, entry: 90 })), ...other], 20);
    expect(weakPatterns([was], now).sure.map((p) => p.name)).toEqual(["半音上がる"]);
    expect(weakPatterns([was, run([...many(100, () => ({ step: 1 })), ...other], 1)], now).sure).toEqual([]);
  });

  it("do not take all of a hard song for weak, nor a hard exercise", () => {
    const miss = (of: number) => (i: number): Partial<Mark> => ({ vowel: (["あ", "い", "う"] as const)[i % 3], step: [1, 2, 4][Math.floor(i / 3) % 3], entry: (i * 7) % 20 < of ? (i % 2 ? 90 : -90) : 0 });
    const easy = run(many(600, miss(1)), 10);
    const hard = { ...run(many(150, miss(8)), 2), songKey: "other" };
    expect(weakPatterns([easy, hard], now).sure).toEqual([]);
    const chords = { ...run(many(200, () => ({ step: 4 })), 2), source: "drill" as const };
    const moves = { ...run(many(120, (i) => ({ step: [5, 1][i % 2], entry: i % 8 < 2 ? 90 : 0 })), 2), source: "drill" as const, kind: "moves" as const };
    expect(weakPatterns([chords, moves], now).sure).toEqual([]);
  });

  it("do not compare a move with the first notes of two, which are easier", () => {
    const pairs = { ...run(many(300, (i) => (i % 2 ? { step: i % 4 === 1 ? 5 : [1, 2, 4][i % 3], entry: (i * 7) % 20 < 4 ? 90 : 0 } : { rest: true, at: undefined })), 2), source: "drill" as const, kind: "moves" as const };
    expect(weakPatterns([pairs], now).sure).toEqual([]);
  });

  it("are found by a singer who has become better at all else", () => {
    const then = run(many(300, (i) => ({ step: i % 3 ? 2 : 1, entry: (i * 7) % 10 < 4 ? 90 : 0 })), 30);
    const since = run(many(300, (i) => ({ step: i % 3 ? 2 : 1, entry: i % 3 === 0 && i % 9 === 0 ? 90 : 0 })), 2);
    expect(weakPatterns([then, since], now).sure.map((p) => p.name)).toEqual(["半音上がる"]);
  });
});

describe("drills and songs", () => {
  const drill = { ...run(times(300, mark({}))), source: "drill" as const };
  const sung = (miss: number) => run(Array.from({ length: 300 }, (_, i) => mark({ at: i, step: 2, vowel: (["あ", "い"] as const)[i % 2], entry: i % 10 < miss ? 90 : 0 })));

  it("are not mixed: what only songs have is not weak for that", () => {
    expect(weakPatterns([drill, sung(4)], now).sure).toEqual([]);
  });

  it("are not mixed in an ability either", () => {
    expect(abilities([drill, sung(4)], now)[0].value).toBe(60);
    expect(abilities([drill], now)[0].value).toBe(100);
  });

  it("do not take one hard place, sung over and over, for a pattern", () => {
    const loop = run(times(60, mark({ at: 500, step: 5, entry: 90 })));
    expect(weakPatterns([sung(1), loop], now)).toEqual({ sure: [], open: [{ name: "4度上がる", step: 5, count: 60, rate: null }] });
  });
});

describe("where a song stands", () => {
  const notes = [{ start: 1, midi: 60 }, { start: 2, midi: 62 }, { start: 3, midi: 64 }];
  it("follows the latest times each note was sung, in any octave", () => {
    const runs = [
      run([mark({ at: 1, midi: 48, entry: -90 }), mark({ at: 2, midi: 62, entry: 70 })], 3),
      run([mark({ at: 1, midi: 48 })], 2),
      run([mark({ at: 1, midi: 48 })], 1),
    ];
    expect(noteStates(notes, runs)).toEqual(["ok", "high", null]);
  });

  it("is open until half of it was sung, not counting notes too short to judge", () => {
    const long = (n: number) => Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, midi: 60 }));
    expect(standing(long(3), ["ok", null, null])).toBe("new");
    expect(standing(long(3), ["ok", "ok", null])).toBe("done");
    expect(standing([...long(1), { start: 1, end: 1.1, midi: 60 }, { start: 2, end: 2.1, midi: 60 }], ["ok", null, null])).toBe("done");
    expect(standing(long(4), ["low", "low", "ok", "high"])).toBe("low");
    expect(standing([], [])).toBe("new");
  });
});

describe("a backup", () => {
  it("is told from other files, and refused when damaged", () => {
    const good = { format: "domiso-backup", version: 1, created: "", songs: [], plans: [], runs: [run([mark({})])] };
    expect(parseBackup(JSON.stringify(good))).toEqual(good);
    expect(parseBackup('{"format":"domiso-karaoke"}')).toBeNull();
    expect(parseBackup("no json")).toBeNull();
    expect(() => parseBackup(JSON.stringify({ ...good, runs: [{}] }))).toThrow();
  });
});
