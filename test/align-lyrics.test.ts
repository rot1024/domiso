import { describe, expect, it } from "vitest";
import { analyzePart, analyzeWithLyrics } from "../src/karaoke/analyze";
import { draftNotes, keepApart, morae, phones, placeMorae, syllableEnds, type Heard } from "../src/karaoke/align-lyrics";

const NAMES = ["PAD", "a", "i", "k", "cl", "N", "pau"];
const HOP = 0.005;

/** What a phoneme model gives for these sounds one after another, each between moments of nothing. */
function heardAs(said: string, { steps = 2, quiet = 3 } = {}): Heard {
  const rows: string[] = [];
  const rest = () => rows.push(...new Array<string>(quiet).fill("PAD"));
  for (const sound of said.split(" ").filter(Boolean)) {
    rest();
    rows.push(...new Array<string>(steps).fill(sound));
  }
  rest();
  return { names: NAMES, stepSec: 0.02, likely: Float32Array.from(rows.flatMap((r) => NAMES.map((n) => Math.log(n === r ? 0.99 : 0.001)))) };
}

const joined = (...parts: Heard[]): Heard => ({ ...parts[0], likely: Float32Array.from(parts.flatMap((p) => [...p.likely])) });
const frames = (h: Heard) => (h.likely.length / NAMES.length) * 4;

function draft(pitch: (number | null)[], kana: string[], heard: Heard, level = new Float64Array(pitch.length)) {
  return draftNotes(pitch, level, HOP, { text: kana, kana }, heard, 5);
}

describe("lyrics in kana", () => {
  it("are split into morae", () => {
    expect(morae("どーっ、らーー")).toEqual(["ど", "ー", "っ", "ら", "ー", "ー"]);
    expect(morae("きょうは ずっとー、フォーク")).toEqual(["きょ", "う", "は", "ず", "っ", "と", "ー", "ふぉ", "ー", "く"]);
    expect(morae("ー夜!")).toEqual([]);
  });

  it("have the sounds the model names", () => {
    const sounds = ["か", "あ", "っ", "ん", "つ", "ふ", "じゃ", "きょ", "しゃ", "ちゅ", "うぃ", "ふぁ", "てぃ", "ゔ"].map((m) => phones(m).join(" "));
    expect(sounds).toEqual(["k a", "a", "cl", "N", "ts u", "f u", "j a", "ky o", "sh a", "ch u", "w i", "f a", "t i", "v u"]);
  });
});

describe("placeMorae", () => {
  it("places lyrics where their vowels are heard", () => {
    const { begins, sure } = placeMorae(heardAs("k a a i"), ["か", "あ", "い"]);
    [0.16, 0.26, 0.36].forEach((t, i) => expect(begins[i]).toBeCloseTo(t));
    expect(Math.min(...sure)).toBeGreaterThan(0.9);
  });

  it("is not sure of a mora that is not heard", () => {
    const { sure } = placeMorae(heardAs("k a i"), ["か", "ん", "い"]);
    expect(sure.map((p) => p < 0.1)).toEqual([false, true, false]);
  });

  it("avoids what is no singing, and refuses more lyrics than there is time for", () => {
    const sung = Array.from({ length: 13 }, (_, i) => i > 6);
    expect(placeMorae(heardAs("a a"), ["あ"], sung).begins[0]).toBeCloseTo(0.16);
    expect(() => placeMorae(heardAs("a", { steps: 1, quiet: 1 }), ["あ", "あ", "あ"])).toThrow("短すぎます");
  });
});

describe("syllables", () => {
  it("that are heard at once are moved apart", () => {
    const close = (a: number[], b: number[]) => b.forEach((t, i) => expect(a[i]).toBeCloseTo(t));
    close(keepApart([1, 2, 2.02, 3], 9), [1, 1.98, 2.04, 3]);
    close(keepApart([0, 0.01, 0.02], 9), [0, 0.06, 0.12]);
    close(keepApart([8.97, 8.99], 9), [8.88, 8.94]);
    expect(() => keepApart([0, 0.01], 0.1)).toThrow("短すぎます");
  });

  it("end where the voice goes away", () => {
    const pitch = Array.from({ length: 400 }, (_, i) => (i >= 150 && i < 260 ? null : 60));
    const ends = syllableEnds([0.1, 0.5, 1.3], pitch, new Float64Array(400), HOP);
    [0.5, 0.75, 2].forEach((t, i) => expect(ends[i]).toBeCloseTo(t));
  });
});

describe("a syllable without any voice", () => {
  it("does not last through the interlude after it", () => {
    const pitch = Array.from({ length: 4000 }, (_, i) => (i < 200 || i > 3600 ? 60 : null));
    const ends = syllableEnds([0.1, 1.2, 18.5], pitch, new Float64Array(4000), HOP);
    expect(ends[1]).toBeCloseTo(1.4);
    expect(syllableEnds([0.1, 1.2], pitch.slice(0, 2000), new Float64Array(2000), HOP)[1]).toBeCloseTo(1.4);
  });
});

describe("analyzeWithLyrics", () => {
  const SR = 22050;
  const voice = (sec: number, hz: (t: number) => number) => {
    let phase = 0;
    return Float32Array.from({ length: sec * SR }, (_, i) => {
      phase += (2 * Math.PI * hz(i / SR)) / SR;
      return hz(i / SR) ? 0.2 * Math.sin(phase) + 0.1 * Math.sin(2 * phase) : 0;
    });
  };
  const heard: Heard = (() => {
    const rows = new Array<string>(200).fill("PAD");
    rows[25] = rows[26] = "a"; // 0.5 s
    rows[100] = rows[101] = "i"; // 2 s
    return { names: NAMES, stepSec: 0.02, likely: Float32Array.from(rows.flatMap((r) => NAMES.map((n) => Math.log(n === r ? 0.99 : 0.001)))) };
  })();

  it("puts syllables on a recording that is tuned a little high", () => {
    const up = 2 ** (20 / 1200);
    const x = voice(4, (t) => (t < 0.5 || t > 3.5 ? 0 : (t < 2 ? 261.63 : 329.63) * up));
    const r = analyzeWithLyrics(x, SR, { text: ["愛"], kana: ["あい"] }, heard);
    expect(r.offsetCents).toBeGreaterThan(10);
    expect(r.offsetCents).toBeLessThan(30);
    expect(r.notes.map((n) => [n.lyric, n.midi])).toEqual([["あ", 60], ["い", 64]]);
    [0.5, 2].forEach((t, i) => expect(r.notes[i].start).toBeCloseTo(t, 1));
    expect(r.lines[0].end).toBeCloseTo(3.5, 1);
  });

  it("finds the same in a part of the song alone", () => {
    const x = voice(4, (t) => (t < 0.5 || t > 3.5 ? 0 : t < 2 ? 261.63 : 329.63));
    const whole = analyzeWithLyrics(x, SR, { text: ["愛"], kana: ["あい"] }, heard);
    const first = Math.round(1.8 / whole.hop);
    const rest = { ...heard, likely: heard.likely.slice(90 * NAMES.length) };
    const part = analyzePart(x, SR, { lyrics: { text: ["愛"], kana: ["い"] }, heard: rest, first, frames: whole.contour.length - first, offsetCents: whole.offsetCents });
    const [, i] = whole.notes;
    expect(part.notes).toHaveLength(1);
    expect(part.notes[0]).toMatchObject({ lyric: "い", midi: 64 });
    expect(part.notes[0].start).toBeCloseTo(i.start, 1);
    expect(part.notes[0].end).toBeCloseTo(i.end, 1);
    const at = Math.round(3 / whole.hop);
    expect(part.contour[at - first]).toBeCloseTo(whole.contour[at]!, 1);
  });

  it("refuses a recording without a voice", () => {
    expect(() => analyzeWithLyrics(new Float32Array(4 * SR), SR, { text: ["愛"], kana: ["あい"] }, heard)).toThrow("声が見つかりません");
  });
});

describe("draftNotes", () => {
  const sung = (notes: { lyric?: string; midi: number }[]) => notes.map((n) => [n.lyric, n.midi]);

  it("makes no syllable of a vowel that is only drawn out", () => {
    const heard = joined(heardAs("a", { quiet: 10 }), heardAs("a", { quiet: 20 }), heardAs("i", { quiet: 20 }));
    const same = new Array<number>(frames(heard)).fill(64);
    const higher = same.map((_, i) => (i < 120 ? 64 : 66));
    expect(sung(draft(same, ["あーい"], heard).notes)).toEqual([["あー", 64], ["い", 64]]);
    expect(sung(draft(higher, ["あーい"], heard).notes)).toEqual([["あー", 64], ["ー", 66], ["い", 66]]);
    expect(sung(draft(same, ["ああい"], heard).notes)).toEqual([["あ", 64], ["あ", 64], ["い", 64]]);
  });

  it("does not jump by an octave within a syllable", () => {
    const heard = joined(heardAs("a", { quiet: 10 }), heardAs("", { quiet: 90 }));
    const pitch = Array.from({ length: frames(heard) }, (_, i) => (i < 140 ? 68 : i < 220 ? 80 : i < 300 ? 66 : 78));
    const { notes } = draft(pitch, ["あ"], heard);
    expect(sung(notes)).toEqual([["あ", 68], ["ー", 66]]);
    expect(notes[0].end).toBe(notes[1].start);
  });

  it("keeps quiet singing where words are placed, and drops other quiet sounds", () => {
    const heard = joined(
      heardAs("", { quiet: 400 }), heardAs("a", { quiet: 10 }), heardAs("", { quiet: 300 }),
      heardAs("i", { quiet: 10 }), heardAs("", { quiet: 100 }),
    );
    const pitch = new Array<number | null>(frames(heard)).fill(null);
    const level = new Float64Array(pitch.length).fill(-80);
    for (const [a, b, db] of [[0, 1000, -2], [1600, 2000, -12], [2300, 2600, -12], [2800, 3000, -12]]) {
      pitch.fill(60, a, b);
      level.fill(db, a, b);
    }
    const r = draft(pitch, ["あ", "い"], heard, level);
    expect(sung(r.notes)).toEqual([["あ", 60], ["い", 60]]);
    expect(r.doubts).toEqual([]);
    expect(r.notes[0].end).toBeCloseTo(10, 1);
  });

  it("gives every line its time, and names a line that cannot be read", () => {
    const heard = heardAs("a i k a", { quiet: 10 });
    const pitch = new Array<number>(frames(heard)).fill(60);
    const r = draftNotes(pitch, new Float64Array(pitch.length), HOP, { text: ["愛", "蚊"], kana: ["あい", "か"] }, heard, 5);
    expect(r.lines.map((l) => l.text)).toEqual(["愛", "蚊"]);
    expect(r.lines[1].start).toBe(r.notes[2].start);
    expect(r.lines[0].end).toBeLessThanOrEqual(r.lines[1].start);
    expect(() => draft(pitch, ["あ", "!"], heard)).toThrow("2 行目");
  });
});
