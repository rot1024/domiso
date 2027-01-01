import { describe, expect, it } from "vitest";
import * as sh from "../src/karaoke/sheet";
import { parseSong, serializeSong, type Song } from "../src/karaoke/song";
import { songKey } from "../src/karaoke/take";

/** Two lines: か き ー (right after each other), then く and け with rests. */
const song: Song = {
  format: "domiso-karaoke",
  version: 1,
  title: "t",
  audioName: "a.wav",
  duration: 10,
  hop: 0.01,
  offsetCents: 20,
  tempo: { bpm: 60, beats: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], division: 4 },
  lyrics: [
    { start: 1, end: 2.5, text: "柿" },
    { start: 4, end: 6, text: "毛" },
  ],
  notes: [
    { start: 1, end: 1.5, midi: 60, lyric: "か", doubt: ["pitch", "time"] },
    { start: 1.5, end: 2, midi: 62, lyric: "き" },
    { start: 2, end: 2.5, midi: 64, lyric: "ー" },
    { start: 4, end: 4.5, midi: 65, lyric: "く" },
    { start: 5, end: 6, midi: 67, lyric: "け" },
  ],
  contour: Array.from({ length: 1000 }, () => 60.2),
};
const s = sh.sheetOf(song);
const words = (x: sh.Sheet) => x.notes.map((n) => n.lyric ?? "").join("|");
const times = (x: sh.Sheet) => x.notes.map((n) => [n.start, n.end]);
const sound = (x: sh.Sheet) => x.notes.every((n, i) => n.end - n.start > 0.039 && (!i || n.start >= x.notes[i - 1].end));

describe("sheet", () => {
  it("gives the same song back when nothing was changed", () => {
    expect(sh.songOf(song, s)).toEqual({ ...song, key: songKey(song) });
  });

  it("keeps takes with a song whose notes were corrected", () => {
    const made = parseSong(serializeSong(sh.songOf(song, sh.removeNote(s, 4))));
    expect(songKey(made)).toBe(songKey(song));
  });

  it("moves the border between notes that touch", () => {
    expect(times(sh.moveEnd(s, 0, 1.7, 10)).slice(0, 2)).toEqual([[1, 1.7], [1.7, 2]]);
    expect(times(sh.moveStart(s, 1, 1.2)).slice(0, 2)).toEqual([[1, 1.2], [1.2, 2]]);
    expect(times(sh.moveEnd(s, 0, 9, 10)).slice(0, 2)).toEqual([[1, 1.96], [1.96, 2]]);
  });

  it("never lets notes overlap, however far they are dragged", () => {
    for (let i = 0; i < s.notes.length; i++) {
      for (const by of [-20, -0.3, 0.3, 20]) {
        expect(sound(sh.moveNote(s, i, by, 10))).toBe(true);
        expect(sound(sh.moveStart(s, i, s.notes[i].start + by))).toBe(true);
        expect(sound(sh.moveEnd(s, i, s.notes[i].end + by, 10))).toBe(true);
      }
    }
    expect(times(sh.moveNote(s, 3, 20, 10))[3]).toEqual([4.5, 5]);
    expect(times(sh.moveNote(s, 4, 20, 10))[4]).toEqual([9, 10]);
  });

  it("takes a doubt away once that was corrected", () => {
    expect(sh.setMidi(s, 0, 61).notes[0].doubt).toEqual(["time"]);
    expect(sh.moveStart(s, 0, 1.1).notes[0].doubt).toEqual(["pitch"]);
    expect("doubt" in sh.songOf(song, sh.confirmNote(s, 0)).notes[0]).toBe(false);
  });

  it("splits a note with its syllables, and joins them again", () => {
    const two = sh.splitNote(sh.setLyric(s, 4, "きゃっと"), 4, 5.4);
    expect(words(two)).toBe("か|き|ー|く|きゃっ|と");
    expect(words(sh.mergeNotes(two, 4))).toBe("か|き|ー|く|きゃっと");
    expect(words(sh.splitNote(s, 3, 4.2))).toBe("か|き|ー|く|ー|け");
    expect(words(sh.mergeNotes(s, 1))).toBe("か|き|く|け");
  });

  it("adds a note where there is room, in the line that is nearer", () => {
    const { sheet, index } = sh.addNote(s, 3.5, 5, 66, 10);
    expect(index).toBe(3);
    expect(sheet.notes[3]).toEqual({ start: 3.5, end: 4, midi: 66, line: 1 });
    expect(sh.addNote(s, 1.6, 1.9, 60, 10).index).toBeNull();
    expect(sh.addNote(s, 6, 20, 60, 10).sheet.notes[5].end).toBe(10);
  });

  it("gives a syllable to the note that held it, when its own is removed", () => {
    expect(words(sh.removeNote(s, 1))).toBe("か|き|く|け");
  });

  it("moves lyrics along within their line", () => {
    expect(words(sh.lyricsLater(s, 0))).toBe("ー|か|き|く|け");
    expect(words(sh.lyricsLater(s, 3))).toBe("か|き|ー|ー|くけ");
    expect(words(sh.lyricsEarlier(s, 4))).toBe("か|き|ー|くけ|ー");
    expect(sh.lyricsEarlier(s, 3)).toBe(s);
  });

  it("lets lines go as far as their notes", () => {
    const made = sh.songOf(song, sh.moveNote(sh.removeNote(s, 4), 3, 1, 10));
    expect(made.lyrics).toEqual([{ start: 1, end: 2.5, text: "柿" }, { start: 5, end: 5.5, text: "毛" }]);
  });

  it("hears the pitch in the tuning of the notes, and snaps to sixteenths", () => {
    expect(sh.heardMidi(song, 1, 2)).toBe(60);
    expect(sh.snap(1.27, song.tempo)).toBe(1.25);
    expect(sh.snap(1.37, song.tempo, 0.06)).toBe(1.37);
  });

  it("undoes letters typed into one field at once", () => {
    let h = sh.historyOf(s);
    h = sh.edited(h, sh.setLyric(h.now, 0, "k"), "lyric");
    h = sh.edited(h, sh.setLyric(h.now, 0, "か"), "lyric");
    h = sh.edited(h, sh.setMidi(h.now, 0, 61));
    expect(h.past.length).toBe(2);
    expect(sh.undone(sh.undone(h)).now).toBe(s);
    expect(sh.redone(sh.undone(h)).now).toBe(h.now);
  });

  it("changes nothing when a drag ends where it began", () => {
    expect(sh.setMidi(s, 0, 60.3)).toBe(s);
    expect(sh.moveNote(s, 0, 0.0002, 10)).toBe(s);
    expect(sh.moveStart(s, 1, 1.5)).toBe(s);
    expect(sh.moveEnd(s, 0, 1.5, 10)).toBe(s);
  });

  it("gives a line its notes back when they are drawn anew", () => {
    const emptied = sh.removeNote(sh.removeNote(s, 4), 3);
    const { sheet } = sh.addNote(emptied, 4.2, 4.6, 65, 10);
    expect(sh.songOf(song, sheet).lyrics).toEqual([song.lyrics![0], { start: 4.2, end: 4.6, text: "毛" }]);
  });

  it("does not stretch a line to a note far away from it", () => {
    expect(sh.addNote(s, 9, 9.5, 65, 10).sheet.notes[5].line).toBe(sh.NO_LINE);
    expect(sh.addNote(s, 6.2, 6.5, 65, 10).sheet.notes[5].line).toBe(1);
  });

  it("does not join notes of two lines", () => {
    expect(sh.mergeNotes(s, 2)).toBe(s);
  });
});
