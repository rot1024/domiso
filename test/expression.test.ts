import { describe, expect, it } from "vitest";
import { describe as tell, expressionsOf } from "../src/karaoke/expression";
import { parseSong, serializeSong, type Song, type SongNote } from "../src/karaoke/song";
import * as sh from "../src/karaoke/sheet";
import { songMarks } from "../src/progress/marks";

const hop = 0.01;
/** A song sung as `pitch` says, null for silence. */
function songOf(notes: SongNote[], pitch: (t: number) => number | null, offsetCents = 20): Song {
  const contour = Array.from({ length: 400 }, (_, i) => {
    const m = pitch(i * hop);
    return m === null ? null : Math.round((m + offsetCents / 100) * 10) / 10;
  });
  return { format: "domiso-karaoke", version: 1, title: "t", audioName: "a", duration: 4, hop, offsetCents, notes, contour };
}
const one: SongNote[] = [{ start: 1, end: 2, midi: 60 }];
const within = (t: number, f: (t: number) => number) => (t < 1 - 1e-6 || t >= 2 ? null : f(t - 1));
const sung = (f: (t: number) => number) => expressionsOf(songOf(one, (t) => within(t, f)))[0];
const kinds = (es: { kind: string }[]) => es.map((e) => e.kind);

describe("expressionsOf", () => {
  it("finds nothing in a plain note, or a wavering one", () => {
    expect(sung(() => 60)).toEqual([]);
    expect(sung((t) => 60 + 0.1 * Math.sin(t * 40))).toEqual([]);
    expect(sung((t) => 60 + 0.5 * Math.sin(t * 6))).toEqual([]);
  });
  it("measures a scoop", () => {
    const [e, ...more] = sung((t) => 60 - 2 * Math.max(0, 1 - t / 0.2));
    expect(more).toEqual([]);
    expect(e.kind).toBe("scoop");
    expect(e.cents).toBeGreaterThan(170);
    expect(e.cents).toBeLessThan(215);
    expect(e.sec).toBeGreaterThan(0.12);
    expect(e.sec).toBeLessThan(0.22);
  });
  it("does not take a moment's bend at a consonant or the end of the voice for an expression", () => {
    const into = (sec: number) => kinds(sung((t) => 60 - 2 * Math.max(0, 1 - t / sec)));
    expect([into(0.08), into(0.14)]).toEqual([[], ["scoop"]]);
    const away = (sec: number) => kinds(sung((t) => 60 - 2.5 * Math.max(0, 1 - (1 - t) / sec)));
    expect([away(0.1), away(0.2)]).toEqual([[], ["fall"]]);
    const dip = (sec: number) => kinds(sung((t) => 60 - (t > 0.5 && t < 0.5 + sec ? 1.6 * Math.sin(((t - 0.5) / sec) * Math.PI) : 0)));
    expect([dip(0.09), dip(0.14)]).toEqual([[], ["turn"]]);
  });
  it("does not take a dip later in the note for a scoop", () => {
    const dip = (at: number) => sung((t) => 60 - 1.3 * Math.max(0, 1 - Math.abs(t - at) / 0.1));
    expect(kinds(dip(0.15))).toContain("scoop");
    expect(kinds(dip(0.3))).not.toContain("scoop");
  });
  it("measures a fall and a rise at the end", () => {
    for (const [way, kind] of [[-1, "fall"], [1, "lift"]] as const) {
      const [e, ...more] = sung((t) => 60 + way * 3 * Math.max(0, (t - 0.85) / 0.15));
      expect(more).toEqual([]);
      expect(e.kind).toBe(kind);
      expect(Math.abs(e.cents! - 280)).toBeLessThan(40);
    }
  });
  it("measures a vibrato, whatever its pace", () => {
    for (const hz of [5, 6, 7]) {
      const [e, ...more] = sung((t) => 60 + (t < 0.3 ? 0 : 0.5 * Math.sin((t - 0.3) * 2 * Math.PI * hz)));
      expect(more).toEqual([]);
      expect(e.kind).toBe("vibrato");
      expect(Math.abs(e.hz! - hz)).toBeLessThan(0.6);
      expect(Math.abs(e.cents! - 50)).toBeLessThan(20);
      expect(Math.abs(e.from! - 0.35)).toBeLessThan(0.1);
    }
  });
  it("does not take a slight or short wavering for a vibrato", () => {
    const waver = (size: number, sec: number) => kinds(sung((t) => 60 + (t < 0.3 || t > 0.3 + sec ? 0 : size * Math.sin((t - 0.3) * 2 * Math.PI * 6))));
    expect([waver(0.25, 0.6), waver(0.5, 0.35), waver(0.5, 0.6)]).toEqual([[], [], ["vibrato"]]);
  });
  it("finds a turn in the middle of a note", () => {
    const [e, ...more] = sung((t) => 60 + (t > 0.5 && t < 0.62 ? 1.5 * Math.sin(((t - 0.5) / 0.12) * Math.PI) : 0));
    expect(more).toEqual([]);
    expect(e.kind).toBe("turn");
    expect(Math.abs(e.cents! - 150)).toBeLessThan(25);
    expect(Math.abs(e.from! - 0.5)).toBeLessThan(0.05);
  });
  it("does not take the detector's jumps for singing", () => {
    expect(sung((t) => (t < 0.06 ? 57 : 60))).toEqual([]);
    expect(sung((t) => (t > 0.5 && t < 0.6 ? 63 : 60))).toEqual([]);
    expect(sung((t) => (t > 0.94 ? 72 : 60))).toEqual([]);
  });
  it("tells a move to the next note from an expression", () => {
    const two: SongNote[] = [{ start: 1, end: 2, midi: 57 }, { start: 2, end: 3, midi: 60 }];
    const glide = (t: number) => (t < 1 || t >= 3 ? null : 57 + 3 * Math.min(1, Math.max(0, (t - 1.95) / 0.1)));
    expect(expressionsOf(songOf(two, glide))).toEqual([[], []]);
    const down = (t: number) => (t < 1 || t >= 3 ? null : 60 - 3 * Math.min(1, Math.max(0, (t - 1.95) / 0.1)));
    expect(expressionsOf(songOf([{ ...two[0], midi: 60 }, { ...two[1], midi: 57 }], down))).toEqual([[], []]);
  });
  it("is not misled by a gap that was sung through", () => {
    const two: SongNote[] = [{ start: 1, end: 1.9, midi: 60 }, { start: 2, end: 3, midi: 63 }];
    const glide = (t: number) => (t < 1 || t >= 3 ? null : 60 + 3 * Math.min(1, Math.max(0, (t - 1.9) / 0.1)));
    expect(expressionsOf(songOf(two, glide))).toEqual([[], []]);
  });
  it("finds a scoop within a line", () => {
    const two: SongNote[] = [{ start: 1, end: 2, midi: 60 }, { start: 2, end: 3, midi: 60 }];
    const dip = (t: number) => (t < 1 || t >= 3 ? null : t > 1.95 && t < 2.2 ? 60 - 1.5 * Math.sin(((t - 1.95) / 0.25) * Math.PI) : 60);
    expect(expressionsOf(songOf(two, dip)).map(kinds)).toEqual([[], ["scoop"]]);
    const leap = (t: number) => (t < 1 || t >= 3 ? null : t < 2 ? 53 : t < 2.15 ? 59 : Math.min(60, 59 + (t - 2.15) / 0.06));
    expect(expressionsOf(songOf([{ ...two[0], midi: 53 }, two[1]], leap)).map(kinds)).toEqual([[], ["scoop"]]);
  });
  it("has nothing to say without a contour", () => {
    expect(expressionsOf({ ...songOf(one, () => null), contour: [] })).toEqual([[]]);
  });
});

describe("expressions set by hand", () => {
  const song = songOf(one, (t) => within(t, (x) => 60 - 2 * Math.max(0, 1 - x / 0.2)));
  const s = sh.sheetOf(song);
  const back = (x: sh.Sheet) => parseSong(serializeSong(sh.songOf(song, x)));
  it("stay, also when there are none", () => {
    const off = sh.toggleExpression(s, 0, song, "scoop");
    expect(back(off).notes[0].expr).toEqual([]);
    expect(expressionsOf(back(off))).toEqual([[]]);
    expect(kinds(expressionsOf(back(sh.toggleExpression(off, 0, song, "scoop")))[0])).toEqual(["scoop"]);
    expect(back(sh.findExpressions(off, 0)).notes[0]).not.toHaveProperty("expr");
  });
  it("keep what else was found", () => {
    const both = sh.toggleExpression(s, 0, song, "vibrato");
    expect(both.notes[0].expr).toEqual(["scoop", "vibrato"]);
    expect(tell(expressionsOf(back(both))[0][1])).toBe("ビブラート");
  });
  it("are measured where they are too faint to be found", () => {
    const faint = songOf(one, (t) => within(t, (x) => 60 - 0.55 * Math.max(0, 1 - x / 0.2)));
    expect(expressionsOf(faint)).toEqual([[]]);
    const set = sh.songOf(faint, sh.toggleExpression(sh.sheetOf(faint), 0, faint, "scoop"));
    expect(expressionsOf(set)[0][0].cents).toBeGreaterThan(30);
  });
  it("are measured anew when the note is changed", () => {
    const off = sh.toggleExpression(s, 0, song, "vibrato");
    const depth = (x: sh.Sheet) => expressionsOf(sh.songOf(song, x))[0][0].cents!;
    const low = songOf(one, (t) => within(t, (x) => 61 - 3 * Math.max(0, 1 - x / 0.2)));
    const t = sh.toggleExpression(sh.sheetOf(low), 0, low, "vibrato");
    expect(expressionsOf(sh.songOf(low, sh.setMidi(t, 0, 61)))[0][0].cents).toBeGreaterThan(depth(off) + 50);
  });
  it("are checked when a file is opened", () => {
    const bad = (expr: unknown) => () => parseSong(JSON.stringify({ ...song, notes: [{ ...one[0], expr }] }));
    expect(bad("x")).toThrow();
    expect(bad([1])).toThrow();
    expect(expressionsOf(bad(["later"])())).toEqual([[]]);
  });
});

describe("singing along with a scoop", () => {
  const scoop = [[{ kind: "scoop" as const, cents: 200, sec: 0.2, from: 0 }]];
  const entry = (f: (t: number) => number, with_: typeof scoop | null = scoop) => {
    const heard = Array.from({ length: 100 }, (_, i) => i * 0.025).map((t) => ({ t, m: within(t, f) }));
    return songMarks(one, one, heard, 1, undefined, with_ ?? undefined)[0].entry;
  };
  const up = (t: number) => 60 - 2 * Math.max(0, 1 - t / 0.3);
  it("is not off where the original does it", () => {
    expect(entry(up, null)).toBeLessThan(-50);
    expect(Math.abs(entry(up)!)).toBeLessThan(50);
    expect(entry(() => 60)).toBe(0);
  });
  it("counts from where the original has arrived", () => {
    const early = [[{ kind: "scoop" as const, cents: 200, sec: 0.25, from: -0.2 }]];
    expect(entry((t) => (t < 0.3 ? 58.5 : 60), early)).toBe(-150);
  });
  it("does not judge a note that is over before it can tell", () => {
    const short = [{ start: 1, end: 1.35, midi: 60 }];
    const heard = Array.from({ length: 100 }, (_, i) => i * 0.025).map((t) => ({ t, m: t < 1 || t >= 1.35 ? null : 60 - 2 * Math.max(0, 1 - (t - 1) / 0.25) }));
    expect(songMarks(short, short, heard, 1, undefined, [[{ kind: "scoop", cents: 200, sec: 0.25, from: 0 }]])[0].entry).toBeNull();
  });
  it("is off all the same when it does not arrive, or comes from elsewhere", () => {
    expect(entry(() => 58.5)).toBe(-150);
    expect(entry((t) => (t < 0.3 ? 62 : 60))).toBe(200);
    expect(entry((t) => (t < 0.3 ? 56 : 60))).toBe(-400);
  });
});

describe("what other programs are told", () => {
  it("has the expressions by note, which are not read back", () => {
    const song = songOf(one, (t) => within(t, (t) => 60 - 2 * Math.max(0, 1 - t / 0.2)));
    const text = serializeSong(song, expressionsOf(song));
    expect(JSON.parse(text).expressions).toEqual([{ note: 0, ...expressionsOf(song)[0][0] }]);
    expect(parseSong(text)).toEqual(song);
    expect(JSON.parse(serializeSong(song, [[]])).expressions).toEqual([]);
  });
});
