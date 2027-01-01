import { describe, expect, it } from "vitest";
import type { Song } from "../src/karaoke/song";
import { abilities, weakPatterns } from "../src/progress/abilities";
import { parseBackup } from "../src/progress/backup";
import type { Mark, Point, Run } from "../src/progress/marks";
import { dateOf, report } from "../src/progress/notebook";
import { hardestMove, phraseOf, phrasesOf, slowed, trialsOf, verdict, waysInOrder, type Trial } from "../src/trials/cause";
import { align, isRight, judgeMelody, newMelody, type Note } from "../src/trials/melody";

const melody: Note[] = [60, 62, 64, 60, 67].map((midi, i) => ({ midi, start: i * 0.5, end: (i + 1) * 0.5 }));
/** Singing the notes, moved by `shift` and stretched. */
const voice = (notes: Note[], { shift = 0, stretch = 1, by = (_: number) => 0 } = {}): Point[] =>
  Array.from({ length: 200 }, (_, i) => {
    const t = i * 0.025;
    const at = notes.findIndex((n) => t >= n.start * stretch + shift && t < n.end * stretch + shift);
    return { t, m: at < 0 ? null : notes[at].midi + by(at) };
  });

describe("judging a melody sung alone", () => {
  const right = (points: Point[]) => judgeMelody(points, melody)?.filter(isRight).length;
  it("minds the pitch, and not the time", () => {
    expect(right(voice(melody))).toBe(5);
    expect(right(voice(melody, { shift: 0.3, stretch: 1.1 }))).toBe(5);
    expect(right(voice(melody, { by: (i) => (i === 2 ? 1 : 0) }))).toBe(4);
    expect(right(voice(melody, { by: () => -12 }))).toBe(5);
  });
  it("judges the same notes at every speed", () => {
    const short = melody.map((n, i) => (i === 1 ? { ...n, end: n.start + 0.12 } : n));
    const slow = slowed(short);
    expect(judgeMelody(voice(slow), slow)).toHaveLength(5);
    expect(judgeMelody(voice(slow), slow, short)).toHaveLength(4);
  });
  it("does not move what was sung as asked", () => expect(align(voice(melody), melody)[0].start).toBeCloseTo(0));
  it("tells silence from wrong notes", () => {
    expect(judgeMelody(voice(melody).map((p) => ({ ...p, m: null })), melody)).toBeNull();
    expect(right(voice(melody, { by: () => 3 }))).toBe(0);
  });
});

it("makes melodies that are all as hard, within the range", () => {
  for (let i = 0; i < 200; i++) {
    const { notes } = newMelody(60);
    expect(notes).toHaveLength(6);
    for (const n of notes) expect(n.midi >= 55 && n.midi <= 69).toBe(true);
    const sizes = notes.slice(1).map((n, j) => Math.abs(n.midi - notes[j].midi)).sort((a, b) => a - b);
    expect(sizes[2]).toBeLessThanOrEqual(2); // three steps, a third and a fourth
    expect(sizes[4]).toBe(5);
  }
});

const song = {
  title: "曲", offsetCents: 0, contour: [], hop: 0.01, duration: 10,
  notes: [48, 50, 52, 53, 55, 52].map((midi, i) => ({ midi, start: 1 + i * 0.5, end: 1.5 + i * 0.5, lyric: "あ" })),
} as unknown as Song;

describe("finding out why", () => {
  it("takes a phrase out of the song, in the singer's octave", () => {
    const [{ phrase, ok }] = phrasesOf(song.notes, []);
    expect(ok).toBeNull();
    const hard = phraseOf(song, phrase, 1);
    expect(hard.notes[0]).toMatchObject({ start: 0, midi: 60 });
    expect(hard.words).toBe("ああああああ");
    expect(Math.abs(hard.chord[0] - 60)).toBeLessThanOrEqual(6);
  });

  it("sings it the usual way before and after the others, and hears it last", () => {
    const ways = waysInOrder();
    expect([ways[0], ways[4], ways[5], ways[6]]).toEqual(["base", "base", "first", "hear"]);
    expect([...ways.slice(1, 4)].sort()).toEqual(["la", "low", "slow"]);
  });

  const t = (of: Trial["of"], right: number, asked = 10, step?: number): Trial => ({ of, right, asked, from: 1, ...(step === undefined ? {} : { step }) });
  const texts = (...ts: Trial[]) => verdict(ts)!.found.map((f) => f.text).join();
  it("suspects what made it better", () => {
    expect(verdict([])).toBeNull();
    const base = [t("base", 5), t("base", 5)];
    expect(texts(...base, t("la", 9), t("slow", 6))).toMatch(/^「ら」なら/);
    expect(texts(...base, t("slow", 6))).toContain("はっきりした差は出ません");
    // One note more of three is no difference.
    expect(texts(t("base", 1, 3), t("base", 1, 3), t("slow", 2, 3))).toContain("はっきりした差は出ません");
    expect(texts(t("base", 9), t("base", 9), t("slow", 10))).toContain("ふつうに歌えています");
    const both = texts(...base, t("first", 9), t("hear", 10));
    expect(both).toContain("最初の音");
    expect(both).not.toContain("聴いた直後");
  });
  it("offers to practise the move that is missed by itself, if there is such a practice", () => {
    const base = [t("base", 5), t("base", 5)];
    expect(verdict([...base, t("pair", 1, 3, 5)])!.found[0]).toMatchObject({ step: 5 });
    expect(verdict([...base, t("pair", 1, 3, 9)])!.found[0].step).toBeUndefined();
    expect(texts(...base, t("pair", 3, 3, 5))).toContain("前後の旋律");
    expect(texts(...base, t("pair", 3, 3, 5), t("quiz", 3, 6, 5))).toContain("聴き分け");
  });

  it("does not blame one move for another", () => {
    expect(texts(t("base", 5), t("pair", 0, 3, 7), t("base", 5), t("pair", 3, 3, 2))).not.toContain("取り出しても外します");
  });

  it("looks at the move that was missed, or else at the largest", () => {
    const mark = (midi: number, step: number, entry: number) => ({ midi, step, entry, steady: entry }) as Mark;
    expect(hardestMove(melody, [])).toEqual([60, 67]);
    expect(hardestMove(melody, [[mark(62, 2, 90), mark(64, 2, 0), mark(60, -4, 0), mark(67, 7, 0)]])).toEqual([60, 62]);
    expect(hardestMove(melody, [[mark(62, 2, 0), mark(64, 2, 0), mark(67, 7, 0)]])).toEqual([64, 60]); // not sung
    expect(hardestMove([melody[0], { ...melody[0], start: 1, end: 2 }], [])).toBeNull();
  });
});

const now = new Date(2027, 0, 20, 12).getTime();
const mark = (at: number, entry = 0): Mark => ({ midi: 60, length: 500, step: 2, rest: false, entry, settle: 0, steady: entry, drift: null, late: null, at });
const run = (days: number, marks: Mark[], more: Partial<Run> = {}): Run => ({ id: `${days}-${Math.random()}`, at: new Date(2027, 0, 20 - days, 10).toISOString(), source: "song", songKey: "s", speed: 1, help: "none", marks, ...more });

describe("records of trials", () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ ...mark(i, i % 2 ? 90 : 0), step: i % 2 ? 2 : 5 }));
  it("would show weak points otherwise", () => expect(weakPatterns([run(1, many, { source: "drill", kind: "moves", help: "cue" })], now).sure).not.toEqual([]));
  it("are not taken for usual practice", () => {
    for (const kind of ["cause", "test"] as const) {
      const runs = [run(1, many, { source: "drill", kind })];
      expect(abilities(runs, now).every((a) => a.value === null)).toBe(true);
      expect(weakPatterns(runs, now)).toEqual({ sure: [], open: [] });
    }
  });
  it("are forgotten after a month", () => {
    const of = (days: number) => run(days, [], { kind: "cause", trial: { of: "base", from: 1, asked: 5, right: 2 } });
    expect(trialsOf([of(3), of(40)], "s", 1, now)).toHaveLength(1);
    expect(trialsOf([of(3)], "s", 9, now)).toHaveLength(0);
  });
});

describe("the notebook", () => {
  const lesson = { id: "a", date: dateOf(new Date(2027, 0, 15)), learned: "", todo: "", ask: "・高い音\n\n息" };
  const songs = [{ key: "s", title: "曲", notes: song.notes, parts: [{ name: "サビ", start: 1, end: 4, first: 0, last: 5 }] }];
  const bad = (day: number) => run(day, song.notes.map((n) => ({ ...mark(n.start, 90), midi: n.midi })), { span: [1, 4] });
  it("tells what to ask and what does not get better", () => {
    const text = report([bad(1), bad(2), bad(3)], songs, [lesson], now);
    expect(text).toContain("1月15日〜1月20日");
    expect(text).toContain("■ 聞きたいこと\n・高い音\n・息\n");
    expect(text).toContain("・曲「サビ」: 3日歌って、前回合っていた音は0%");
    expect(text).toContain("・3日、18音");
  });
  it("still asks what was to be asked while today's lesson is blank", () => {
    const blank = { ...lesson, id: "b", ask: "", date: dateOf(new Date(now)) };
    expect(report([], [], [blank, lesson], now)).toContain("・高い音");
    expect(report([], [], [{ ...blank, date: dateOf(new Date(2027, 0, 19)) }, lesson], now)).not.toContain("・高い音");
  });
  it("goes back two weeks without a lesson", () => expect(report([], [], [], now)).toContain("1月6日〜1月20日"));
  it("is part of a backup, and may be missing", () => {
    const b = { format: "domiso-backup", version: 1, created: "", songs: [], plans: [], runs: [] };
    expect(parseBackup(JSON.stringify(b))).not.toBeNull();
    expect(parseBackup(JSON.stringify({ ...b, lessons: [lesson] }))?.lessons).toEqual([lesson]);
  });
});
