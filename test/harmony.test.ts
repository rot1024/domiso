import { describe, expect, it } from "vitest";
import { findHarmony, harmonySpans } from "../src/karaoke/harmony";
import * as sh from "../src/karaoke/sheet";
import { parseSong, serializeSong, type Side, type Song, type SongNote } from "../src/karaoke/song";

const RATE = 22050;
const MELODY = [64, 66, 68, 66, 64, 69, 68, 66];
/** Each note for half a second, with a rest after every fourth. */
const notes: SongNote[] = [...MELODY, ...MELODY].map((midi, i) => {
  const start = 0.5 + i * 0.5 + Math.floor(i / 4) * 0.5;
  return { start, end: start + 0.5, midi };
});
const duration = 11;
const contour = Array.from({ length: duration * 100 }, (_, i) => {
  const n = notes.find((n) => n.start <= i / 100 && i / 100 < n.end);
  return n ? n.midi + 0.1 : null;
});
const song: Song = { format: "domiso-karaoke", version: 1, title: "t", audioName: "a", duration, hop: 0.01, offsetCents: 10, notes, contour };

/** A voice with overtones and some vibrato, `step(i)` semitones from note i, or silent there. */
function sing(out: Float32Array, step: (i: number) => number | null, level: number, cents = 0, fundamental = 1) {
  notes.forEach((n, i) => {
    const by = step(i);
    if (by === null) return;
    const f = 440 * 2 ** ((n.midi + by + 0.1 + cents / 100 - 69) / 12);
    for (let s = Math.round(n.start * RATE); s < n.end * RATE; s++) {
      const t = s / RATE - n.start;
      const fade = Math.min(1, t / 0.02, (n.end - n.start - t) / 0.02);
      const phase = 2 * Math.PI * f * t + 0.04 * (f / 100) * Math.sin(2 * Math.PI * 5.5 * t);
      for (let k = 1; k <= 8; k++) out[s] += fade * level * (k === 1 ? fundamental : 1) * 0.75 ** k * Math.sin(k * phase);
    }
  });
}
const voice = (...others: [step: (i: number) => number | null, level: number, cents?: number, fundamental?: number][]) => {
  const out = new Float32Array(duration * RATE);
  sing(out, () => 0, 0.3);
  for (const o of others) sing(out, ...o);
  return out;
};
const sides = (x: Float32Array) => findHarmony(x, RATE, song).map((n) => n.harmony);
const all = (side?: Side) => notes.map(() => side);

describe("findHarmony", () => {
  it("finds nothing in one voice, or in several in unison", () => {
    expect(sides(voice())).toEqual(all());
    expect(sides(voice([() => 0, 0.25, 12], [() => 0, 0.25, -15], [() => -12, 0.2]))).toEqual(all());
  });
  it("finds a part below or above, also a soft one", () => {
    expect(sides(voice([() => -4, 0.15]))).toEqual(all("below"));
    expect(sides(voice([() => 3, 0.08]))).toEqual(all("above"));
  });
  it("finds a part below whose fundamental is weak", () => {
    expect(sides(voice([() => -4, 0.2, 0, 0.05]))).toEqual(all("below"));
  });
  it("finds parts on both sides", () => {
    expect(sides(voice([() => -5, 0.15], [() => 4, 0.15]))).toEqual(all("both"));
  });
  it("finds where the part is sung", () => {
    expect(sides(voice([(i) => (i >= 4 && i < 12 ? -3 : null), 0.15]))).toEqual(notes.map((_, i) => (i >= 4 && i < 12 ? "below" : undefined)));
  });
  it("finds where the part changes sides without a rest", () => {
    const tied = notes.map((n, i) => ({ ...n, start: 0.5 + i * 0.5, end: 1 + i * 0.5 }));
    const line = contour.map((_, i) => (i >= 50 && i < 850 ? tied[Math.floor((i - 50) / 50)].midi + 0.1 : null));
    const out = new Float32Array(duration * RATE);
    const keep = notes.splice(0, notes.length, ...tied);
    sing(out, () => 0, 0.3);
    sing(out, (i) => (i < 10 ? -4 : 4), 0.15);
    notes.splice(0, notes.length, ...keep);
    const found = findHarmony(out, RATE, { ...song, notes: tied, contour: line }).map((n) => n.harmony);
    expect(found).toEqual(tied.map((_, i) => (i < 10 ? "below" : "above")));
  });
  it("does not go on over a long rest into a note that can't be heard", () => {
    const late = { start: 15, end: 15.1, midi: 64 };
    const found = findHarmony(voice([() => -4, 0.15]), RATE, { ...song, notes: [...notes, late] });
    expect(found[15].harmony).toBe("below");
    expect(found[16].harmony).toBeUndefined();
  });
  it("copes with hardly any sound", () => {
    for (const n of [0, 1, 1001]) expect(sides(new Float32Array(n))).toEqual(all());
  });
  it("forgets what was set before, and copes with a song without notes", () => {
    const set: Song = { ...song, notes: notes.map((n) => ({ ...n, harmony: "above" })) };
    expect(findHarmony(voice(), RATE, set).map((n) => n.harmony)).toEqual(all());
    expect(findHarmony(voice(), RATE, { ...song, notes: [] })).toEqual([]);
  });
});

describe("harmony of notes", () => {
  const sheet = sh.sheetOf(song);
  const at = (s: sh.Sheet) => s.notes.map((n) => n.harmony);
  it("is put together to spans", () => {
    const set = notes.map((n, i): SongNote => (i === 1 || i === 2 ? { ...n, harmony: "below" } : i === 3 ? { ...n, harmony: "above" } : n));
    expect(harmonySpans(set)).toEqual([
      { first: 1, last: 2, start: 1, end: 2, side: "below" },
      { first: 3, last: 3, start: 2, end: 2.5, side: "above" },
    ]);
  });
  it("is set by hand, and for the notes after it", () => {
    const below = sh.toggleHarmony(sheet, 1, "below");
    const both = sh.toggleHarmony(below, 1, "above");
    expect([below, both, sh.toggleHarmony(both, 1, "below"), sh.toggleHarmony(below, 1, "below")].map((s) => at(s)[1])).toEqual(["below", "both", "above", undefined]);
    const spread = sh.spreadHarmony(below, 1, 3);
    expect(at(spread).slice(0, 5)).toEqual([undefined, "below", "below", "below", undefined]);
    expect(sh.spreadHarmony(spread, 1, 3)).toBe(spread);
  });
  it("is that of the longer note when two are joined", () => {
    const s = sh.moveEnd(sh.toggleHarmony(sheet, 1, "below"), 0, 0.7, duration);
    expect(at(sh.mergeNotes(s, 0))[0]).toBe("below");
    expect(at(sh.mergeNotes(sh.toggleHarmony(sheet, 2, "below"), 1))[1]).toBeUndefined();
  });
  it("includes a note added within it", () => {
    const set = sh.spreadHarmony(sh.toggleHarmony(sheet, 0, "below"), 0, 5);
    expect(sh.addNote(set, 2.55, 2.9, 64, duration).sheet.notes[4].harmony).toBe("below");
    expect(sh.addNote(set, 5.05, 5.4, 64, duration).sheet.notes.map((n) => n.harmony).slice(6)).not.toContain("below");
  });
  it("tells whether what was found still fits", () => {
    expect(sh.sameTimes(sheet.notes, sh.setLyric(sheet, 0, "あ").notes)).toBe(true);
    expect(sh.sameTimes(sheet.notes, sh.setMidi(sheet, 0, 50).notes)).toBe(false);
  });
  it("stays with both parts of a note, and is stored", () => {
    const s = sh.splitNote(sh.toggleHarmony(sheet, 0, "above"), 0, 0.75);
    expect(at(s).slice(0, 3)).toEqual(["above", "above", undefined]);
    const back = parseSong(serializeSong(sh.songOf(song, s)));
    expect(back.notes.slice(0, 3).map((n) => n.harmony)).toEqual(["above", "above", undefined]);
    expect("harmony" in back.notes[2]).toBe(false);
    expect(() => parseSong(serializeSong(back).replace('"above"', '"left"'))).toThrow();
  });
});
