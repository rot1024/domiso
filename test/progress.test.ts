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

describe("singing out of time", () => {
  const line = [64, 60, 62, 67].map((midi, i) => ({ start: 1 + i * 0.5, end: 1.5 + i * 0.5, midi }));
  /** Each move so many seconds late, with a slide of 50 ms and a vibrato, which blur when it was. */
  const sing = (late: number[], { wrong = {} as Record<number, number>, wide = 0.3, speed = 1 } = {}) =>
    voice(0, 4 / speed, (t) => {
      const s = t * speed;
      if (s < 1 || s > 3.3) return null;
      const pitch = (i: number) => line[i].midi + (wrong[i] ?? 0);
      let i = 0;
      while (i < 3 && s >= line[i + 1].start + late[i] * speed) i++;
      const into = i ? t - (line[i].start / speed + late[i - 1]) : 1;
      return (into < 0.05 ? pitch(i - 1) + ((pitch(i) - pitch(i - 1)) * into) / 0.05 : pitch(i)) + wide * Math.sin(t * 2 * Math.PI * 5.5);
    }).map((p) => ({ ...p, t: p.t * speed }));
  const marks = (...of: Parameters<typeof sing>) => songMarks(line, line, sing(...of), of[1]?.speed ?? 1);
  const hits = (ms: Mark[]) => ms.map((m) => m.entry !== null && Math.abs(m.entry) <= 50);

  it("is not singing out of tune", () => {
    for (const late of [[0, 0, 0], [0.25, 0.25, 0.25], [0.3, 0, 0], [-0.2, 0, -0.2], [0.1, -0.1, 0.35]]) {
      const ms = marks(late);
      expect(hits(ms), late.join()).toEqual([true, true, true, true]);
      for (const m of ms) expect(Math.abs(m.steady ?? 0), late.join()).toBeLessThanOrEqual(30);
      ms.slice(1).forEach((m, i) => expect(Math.abs(m.shift! - late[i] * 1000), late.join()).toBeLessThanOrEqual(100));
    }
    expect(marks([0.2, 0.2, 0.2], { speed: 0.7 }).slice(1).every((m) => Math.abs(m.shift! - 200) <= 75)).toBe(true);
  });

  it("is still out of tune if the note was wrong, late or not", () => {
    expect(hits(marks([0, 0, 0], { wrong: { 1: 1 } }))).toEqual([true, false, true, true]);
    expect(hits(marks([0.25, 0, 0], { wrong: { 1: 1 } }))).toEqual([true, false, true, true]);
  });

  it("is no excuse for a move that was not made", () => {
    // The voice stays on mi where it should go down to do.
    const ms = marks([0, 0, 0], { wrong: { 1: 4 } });
    expect(hits(ms)).toEqual([true, false, true, true]);
    expect(ms[1].shift).toBeUndefined();
  });

  /** Short notes, sung as [pitch, seconds]. */
  const short = (midis: number[], length: number, sung: [number | null, number][]) => {
    const song = midis.map((midi, i) => ({ midi, start: 1 + i * length, end: 1 + (i + 1) * length }));
    const points: Point[] = [];
    let end = 1;
    for (let t = 0; t < 0.999; t += 0.025) points.push({ t, m: null });
    for (const [m, sec] of [...sung, [null, 0.6] as const]) {
      for (const from = end; end < from + sec - 1e-6; end += 0.025) points.push({ t: end, m });
    }
    return songMarks(song, song, points, 1);
  };
  it("does not make a note disappear that was left out", () => {
    expect(hits(short([64, 60, 62], 0.25, [[64, 0.5], [62, 0.25]]))).toEqual([true, false, true]); // stayed on mi
    expect(hits(short([65, 64, 62], 0.5, [[65, 0.65], [62, 0.85]]))).toEqual([true, false, true]); // from fa to re at once
    expect(hits(short([64, 60, 62, 60], 0.5, [[64, 1], [62, 0.5], [60, 0.5]]))).toEqual([true, false, true, true]);
  });
  it("does not lose a move that was not made where the voice stops", () => {
    expect(hits(short([64, 60], 0.5, [[64, 1]]))).toEqual([true, false]);
    expect(hits(short([64, 60, 62], 0.5, [[64, 0.9], [null, 0.1], [62, 0.5]]))).toEqual([true, false, true]);
    // The recording ends with the note.
    const two = [{ start: 1, end: 1.5, midi: 64 }, { start: 1.5, end: 2, midi: 60 }];
    expect(hits(songMarks(two, two, voice(0.9, 2, () => 64), 1))).toEqual([true, false]);
  });
  it("leaves room for notes that are a little apart", () => {
    const apart = [{ start: 1, end: 1.5, midi: 64 }, { start: 1.5, end: 1.85, midi: 60 }, { start: 1.95, end: 2.5, midi: 62 }];
    const at = (move: number) => songMarks(apart, apart, voice(0, 3, (t) => (t < 1 || t > 2.5 ? null : t < move ? 64 : t < 1.95 ? 60 : 62)), 1);
    expect(hits(at(1.95))).toEqual([true, false, true]);
    expect(hits(at(1.7))).toEqual([true, true, true]);
  });
  it("has its limits", () => {
    const late = (sec: number, silent = false) => short([64, 60], 1, [[64, silent ? 1 : 1 + sec], [null, silent ? sec : 0], [60, 1 - sec]])[1];
    expect(hits([late(0.35), late(0.5), late(0.55)])).toEqual([true, false, false]);
    expect(late(0.5)).not.toHaveProperty("shift");
    expect(late(0.6, true)).not.toHaveProperty("shift");
  });
  it("does not excuse a wrong beginning after a doubtful note", () => {
    const song = [{ start: 1, end: 1.5, midi: 60, doubt: ["pitch" as const] }, { start: 1.5, end: 2.5, midi: 64 }];
    expect(songMarks(song, song, voice(0, 3, (t) => (t < 1 ? null : t < 1.8 ? 63 : 64)), 1)[0].entry).toBe(-100);
  });
  it("is found in fast passages, too", () => {
    const ms = short([64, 62, 60, 62, 64], 0.25, [[64, 0.45], [62, 0.25], [60, 0.25], [62, 0.25], [64, 0.25]]);
    expect(hits(ms)).toEqual([true, true, true, true, true]);
    for (const m of ms.slice(1)) expect(m.shift).toBeCloseTo(200, -1);
  });
  it("does not excuse a pitch in between", () => {
    const [, m] = short([64, 63], 0.8, [[64, 0.8], [63.6, 0.3], [63, 0.5]]);
    expect([m.entry, m.shift]).toEqual([60, undefined]);
    expect(hits(short([60, 61, 63], 0.3, [[60.35, 0.3], [60.7, 0.3], [63, 0.3]]))).toEqual([true, true, true]);
  });
  it("counts from when the voice comes back after a breath", () => {
    expect(short([64, 60], 0.8, [[64, 0.75], [null, 0.3], [60, 0.55]])[1]).toMatchObject({ entry: 0, shift: 250 });
    expect(short([64, 60], 0.8, [[null, 0.8], [60, 0.8]])[0]).not.toHaveProperty("shift");
  });

  it("is told apart from the delay of the device", () => {
    const late = (...of: number[][]) => {
      const run = (l: number[], i: number): Run => ({ id: String(i), at: new Date(1000 + i).toISOString(), source: "song", speed: 1, help: "none", marks: [...marks(l), ...marks(l)] });
      return abilities(Array.from({ length: 12 }, (_, i) => run(of[i % of.length], i)), 10_000).find((a) => a.id === "late")!.value;
    };
    expect(late([0.2, 0.2, 0.2])).toBe(0);
    expect(late([0.3, 0, 0])).toBe(33);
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
