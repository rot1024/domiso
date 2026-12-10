import { describe, expect, it } from "vitest";
import { lineAt, lineGroups } from "../src/karaoke/lyric-panel";
import { parseSong, serializeSong, type Song, type SongNote } from "../src/karaoke/song";

const note = (midi: number, start: number, len: number, lyric?: string): SongNote => ({
  midi,
  start,
  end: start + len,
  ...(lyric !== undefined ? { lyric } : {}),
});

function song(notes: SongNote[], extra: Partial<Song> = {}): Song {
  return {
    format: "domiso-karaoke",
    version: 1,
    title: "t",
    audioName: "t.wav",
    duration: 20,
    hop: 0.01,
    offsetCents: 0,
    notes,
    contour: [],
    ...extra,
  };
}

describe("lyrics in song data", () => {
  it("round-trips lyrics, sections and per-note syllables", () => {
    const s = song([note(59, 0, 0.2, "は"), note(64, 0.2, 0.4, "な"), note(66, 1, 0.5)], {
      lyrics: [{ start: 0, end: 0.6, text: "花" }],
      sections: [{ name: "Aメロ", start: 0, end: 2 }],
    });
    const back = parseSong(serializeSong(s));
    expect(back.lyrics).toEqual(s.lyrics);
    expect(back.sections).toEqual(s.sections);
    expect(back.notes.map((n) => n.lyric)).toEqual(["は", "な", undefined]);
  });

  it("rejects malformed lyric lines", () => {
    const text = serializeSong(song([note(60, 0, 1)])).replace('"notes"', '"lyrics": [{"start": 0}],\n  "notes"');
    expect(() => parseSong(text)).toThrow();
  });
});

describe("lineGroups", () => {
  it("uses lyric lines where they exist and phrases between rests elsewhere", () => {
    const s = song(
      [
        note(59, 0, 0.2, "は"), note(64, 0.2, 0.4, "な"), // line 1
        note(64, 1.0, 0.3, "あ"), note(63, 1.3, 0.3, "い"), // line 2 (rest 0.4)
        note(60, 3.0, 0.6), note(62, 3.6, 0.6), // no lyrics: one phrase
        note(64, 5.0, 0.6), note(65, 5.6, 0.6), // another phrase after a long rest
      ],
      { lyrics: [{ start: 0, end: 0.6, text: "花" }, { start: 1.0, end: 1.6, text: "愛" }] },
    );
    const groups = lineGroups(s);
    expect(groups.map((g) => [g.first, g.last, g.text])).toEqual([
      [0, 1, "花"],
      [2, 3, "愛"],
      [4, 5, undefined],
      [6, 7, undefined],
    ]);
  });

  it("shows the coming line shortly before it starts", () => {
    const s = song([note(60, 0, 0.5, "あ"), note(62, 4, 0.5, "い")], {
      lyrics: [{ start: 0, end: 0.5, text: "あ" }, { start: 4, end: 4.5, text: "い" }],
    });
    const groups = lineGroups(s);
    expect(lineAt(groups, 0.2)?.text).toBe("あ");
    expect(lineAt(groups, 1.5)).toBeNull();
    expect(lineAt(groups, 3.0)?.text).toBe("い");
  });
});
