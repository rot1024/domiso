import { describe, expect, it } from "vitest";
import { keptSinging, piecesOf, semitoneSteps } from "../src/karaoke/listen";
import { raiseLowOctaves, trackPitch } from "../src/karaoke/pyin";

const HOP = 0.005;
const SR = 22050;
const of = (...parts: [number | null, number][]) => parts.flatMap(([m, n]) => new Array<number | null>(n).fill(m));

describe("semitoneSteps", () => {
  it("follows the pitch but not a passing slide", () => {
    const slide = Array.from({ length: 10 }, (_, i) => 60 + (4 * i) / 9);
    const path = semitoneSteps([...of([60.1, 100]), ...slide, ...of([63.9, 100], [null, 20], [64.2, 100])], [0, 100], HOP);
    expect([50, 180, 220, 300].map((i) => path[i])).toEqual([60, 64, 64, 64]);
    expect(path.filter((p, i) => i > 0 && p !== path[i - 1])).toHaveLength(1);
  });

  it("lets a new syllable be a semitone off, but makes no note of a wobble inside one", () => {
    const starts = [0, 60, 110];
    const path = semitoneSteps(of([64, 60], [63.1, 50], [64, 60]), starts, HOP);
    expect([30, 85, 140].map((i) => path[i])).toEqual([64, 63, 64]);
    expect(new Set(semitoneSteps(of([64, 75], [63, 20], [64, 75]), starts, HOP))).toEqual(new Set([64]));
  });
});

describe("piecesOf", () => {
  it("gives a short piece to the next pitch, and the last one to the one before", () => {
    const steps = of([60, 40], [62, 10], [64, 40], [65, 5]) as number[];
    expect(piecesOf(steps, 0, 95, HOP)).toEqual([{ from: 0, to: 40, midi: 60 }, { from: 40, to: 95, midi: 64 }]);
  });
});

describe("keptSinging", () => {
  it("ignores what the backing left between the lines", () => {
    const at = (t: number) => Math.round(t / HOP);
    const pitch = new Array<number | null>(at(30)).fill(null);
    const level = new Float64Array(at(30)).fill(-80);
    const sing = (a: number, b: number, db: number) => {
      pitch.fill(60, at(a), at(b));
      level.fill(db, at(a), at(b));
    };
    sing(0, 8, -2);
    sing(4, 4.2, -14); // a quiet syllable within a line
    sing(12, 16, -11); // leaked
    sing(19, 19.3, -2); // loud, but short and alone
    sing(22, 30, -3);
    const kept = keptSinging(pitch, level, HOP, 5);
    expect(kept.slice(0, at(8.2)).every(Boolean) && kept.slice(at(22)).every(Boolean)).toBe(true);
    expect(kept.slice(at(9), at(21.5)).some(Boolean)).toBe(false);
    expect(keptSinging(pitch, level, HOP, 20).slice(at(12.5), at(15.5)).every(Boolean)).toBe(true);
  });
});

const tone = (sec: number, harmonics: [number, number][]) =>
  Float32Array.from({ length: Math.round(sec * SR) }, (_, i) =>
    harmonics.reduce((v, [hz, a]) => v + a * Math.sin((2 * Math.PI * hz * i) / SR), 0),
  );

describe("pitch", () => {
  const e4 = 69 + 12 * Math.log2(330 / 440);

  it("is raised an octave when there is no sound at the pitch itself", () => {
    const high: [number, number][] = [[330, 0.3], [660, 0.3], [990, 0.3]];
    const low = [...new Array<null>(10).fill(null), ...new Array<number>(70).fill(e4 - 12)];
    expect(raiseLowOctaves(low, tone(1, high), SR, 221)).toEqual(low.map((m) => (m === null ? null : m + 12)));
    // A voice may be weak at its pitch.
    expect(raiseLowOctaves(low, tone(1, [...high, [165, 0.015]]), SR, 221)).toEqual(low);
    const right = new Array<number>(80).fill(e4);
    expect(raiseLowOctaves(right, tone(1, high), SR, 221)).toEqual(right);
  });

  it("is tracked at the right octave, with a strong second harmonic and with a low voice", () => {
    for (const hz of [98, 165, 330, 587, 880]) {
      const got = trackPitch(tone(1, [[hz, 0.05], [2 * hz, 0.2], [3 * hz, 0.1]]), SR, 221).slice(10, -10);
      const want = 69 + 12 * Math.log2(hz / 440);
      expect(got.every((m) => m !== null && Math.abs(m - want) < 0.3), `${hz} Hz`).toBe(true);
    }
  });

  it("is nowhere in silence or a recording shorter than a frame", () => {
    expect(trackPitch(new Float32Array(SR), SR, 221).every((m) => m === null)).toBe(true);
    expect(trackPitch(new Float32Array(100), SR, 221)).toEqual([]);
  });
});
