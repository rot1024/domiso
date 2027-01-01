import { describe, expect, it } from "vitest";
import { voicePitch } from "../src/karaoke/analyze";
import { compareExpressions, ownSong } from "../src/karaoke/own-voice";
import type { Song, SongNote } from "../src/karaoke/song";

const hop = 0.01;
type Sung = (t: number) => number | null;
const contourOf = (pitch: Sung, length = 1200) => Array.from({ length }, (_, i) => pitch(i * hop));
function songOf(notes: SongNote[], pitch: Sung): Song {
  return { format: "domiso-karaoke", version: 1, title: "t", audioName: "a", duration: 12, hop, offsetCents: 0, notes, contour: contourOf(pitch) };
}
/** Lines of three notes with rests between, each first note come up to from below as far as `deep`. */
const TUNE = [60, 64, 62];
const notes: SongNote[] = [0, 1, 2, 3].flatMap((line) => TUNE.map((midi, k) => ({ start: 1 + line * 2.5 + k * 0.6, end: 1.6 + line * 2.5 + k * 0.6, midi })));
const sing = (deep: number): Sung => (t) => {
  const i = notes.findIndex((n) => t >= n.start - 1e-6 && t < n.end - 1e-6);
  return i < 0 ? null : notes[i].midi - (i % 3 ? 0 : deep * Math.max(0, 1 - (t - notes[i].start) / 0.25));
};
const song = songOf(notes, sing(2.5));
const own = (pitch: Sung, speed = 1) => ({ contour: contourOf(pitch, Math.round(1200 / speed)), hop, speed });

describe("compareExpressions", () => {
  it("finds no difference in what is sung alike", () => {
    const c = compareExpressions(song, own(sing(2.5)));
    expect([c.compared, c.off, c.differences]).toEqual([12, 0, []]);
    expect(c.counts.scoop).toEqual({ original: 4, self: 4, both: 4 });
  });
  it("tells what only one of them does", () => {
    const plain = compareExpressions(song, own(sing(0)));
    expect(plain.differences.map((d) => [d.note, d.kind, d.by])).toEqual([0, 3, 6, 9].map((n) => [n, "scoop", "original"]));
    const more = compareExpressions(songOf(notes, sing(0)), own(sing(2.5)));
    expect(more.differences.map((d) => [d.note, d.by])).toEqual([0, 3, 6, 9].map((n) => [n, "self"]));
  });
  it("is not misled by another octave, a pitch a little off, a late voice or a slow one", () => {
    const at = sing(2.5);
    const moved = (by: number, late: number): Sung => (t) => (at(t - late) === null ? null : at(t - late)! + by);
    for (const [by, late] of [[-12, 0], [12.4, 0], [-0.5, 0], [0, 0.1], [0, 0.2], [-12.3, 0.15]]) {
      const c = compareExpressions(song, own(moved(by, late)));
      expect([by, late, c.compared, c.differences]).toEqual([by, late, 12, []]);
    }
    expect(compareExpressions(song, own((u) => at(u * 0.8), 0.8)).differences).toEqual([]);
    expect(compareExpressions(song, own(moved(0, 0.25)), 0.25).differences).toEqual([]);
  });
  it("is not misled about a late line by silence around it", () => {
    const at = sing(2.5);
    const c = compareExpressions(song, own((t) => (t < 3.4 || t > 5.6 ? null : at(t - 0.2))));
    expect([c.compared, c.off, c.differences]).toEqual([3, 0, []]);
  });
  it("takes an imitation of the slowed original for alike, whether stretched as that is or not", () => {
    const long: Sung = (t) => {
      const i = notes.findIndex((n) => t >= n.start - 1e-6 && t < n.end - 1e-6);
      return i < 0 ? null : notes[i].midi - (i % 3 ? 0 : 2.5 * Math.max(0, 1 - (t - notes[i].start) / 0.38));
    };
    const original = songOf(notes, long);
    expect(compareExpressions(original, own((u) => long(u * 0.6), 0.6)).differences).toEqual([]);
    // Too short for a mark at full speed, but not when it is sung slowly.
    const short: Sung = (t) => {
      const i = notes.findIndex((n) => t >= n.start - 1e-6 && t < n.end - 1e-6);
      return i < 0 ? null : notes[i].midi - (i % 3 ? 0 : 2 * Math.max(0, 1 - (t - notes[i].start) / 0.08));
    };
    expect(compareExpressions(songOf(notes, short), own((u) => short(u * 0.6), 0.6)).differences).toEqual([]);
  });
  it("does not make a difference of one that is just too short for a mark", () => {
    const faint: Sung = (t) => {
      const i = notes.findIndex((n) => t >= n.start - 1e-6 && t < n.end - 1e-6);
      return i < 0 ? null : notes[i].midi - (i % 3 ? 0 : 2 * Math.max(0, 1 - (t - notes[i].start) / 0.11));
    };
    const c = compareExpressions(song, own(faint));
    expect(c.differences).toEqual([]);
    expect(c.counts.scoop.both).toBe(4);
  });
  it("leaves out what was not sung, sung as another note, or is in doubt", () => {
    const at = sing(0);
    const c = compareExpressions({ ...song, notes: notes.map((n, i) => (i === 9 ? { ...n, doubt: ["pitch" as const] } : n)) }, own((t) => (t < 3 ? null : t < 5.5 ? at(t) && at(t)! + 3 : at(t))));
    expect([c.compared, c.off, c.unsure]).toEqual([5, 3, 1]);
    expect(c.differences.map((d) => d.note)).toEqual([6]);
  });
  it("keeps to what was set by hand in the song", () => {
    const c = compareExpressions({ ...song, notes: notes.map((n, i) => (i ? n : { ...n, expr: [] })) }, own(sing(2.5)));
    expect(c.differences.map((d) => [d.note, d.by])).toEqual([[0, "self"]]);
    expect(ownSong(song, own(sing(2.5))).song.notes.every((n) => !("expr" in n))).toBe(true);
  });
  it("has nothing to say of silence", () => {
    const c = compareExpressions(song, own(() => null));
    expect([c.compared, c.off, c.differences]).toEqual([0, 0, []]);
  });
});

describe("voicePitch", () => {
  it("hears a voice however quiet the microphone is", () => {
    const rate = 22050;
    const tone = (level: number) => Float32Array.from({ length: rate * 2 }, (_, i) => (i > rate / 2 ? level * (Math.sin((2 * Math.PI * 220 * i) / rate) + 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate)) : 0));
    for (const level of [0.3, 0.002]) {
      const { contour, hop } = voicePitch(tone(level), rate);
      expect(contour[Math.round(0.3 / hop)]).toBeNull();
      expect(Math.abs(contour[Math.round(1.2 / hop)]! - 57)).toBeLessThan(0.1); // a step of the pitch grid
    }
    // Only a little of the song was sung: the rest holds no sound at all.
    const part = new Float32Array(rate * 60);
    part.set(tone(0.002), rate * 30);
    const { contour, hop } = voicePitch(part, rate);
    expect(contour[Math.round(31.2 / hop)]).not.toBeNull();
    expect(voicePitch(new Float32Array(rate), rate).contour.every((m) => m === null)).toBe(true);
  });
});
