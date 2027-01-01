import { describe, expect, it } from "vitest";
import { AudioFiles } from "../src/karaoke/files";
import { sortTracks } from "../src/karaoke/library";
import type { Song } from "../src/karaoke/song";

const song: Song = {
  format: "domiso-karaoke",
  version: 1,
  title: "がぎぐ",
  audioName: "がぎぐ.wav",
  vocalsFile: "がぎぐ.vocals.m4a",
  instFile: "がぎぐ.inst.m4a",
  duration: 1,
  hop: 0.01,
  offsetCents: 0,
  notes: [],
  contour: [],
};

// On a Mac a picked file may have its marks (゛) apart from the letters.
describe("names of picked files", () => {
  it("match those in the analysis data, however their letters are written", () => {
    const files = new AudioFiles();
    files.add(song.vocalsFile!.normalize("NFD"), new Blob());
    expect(files.has(song.vocalsFile!)).toBe(true);
    files.add(song.instFile!, new Blob());
    expect(files.has(song.instFile!.normalize("NFD"))).toBe(true);
    expect(files.has("別の曲.vocals.m4a")).toBe(false);
  });

  it("find the tracks among all the files of a folder", () => {
    const names = [song.vocalsFile!, "がぎぐ.guide.m4a", song.instFile!].map((name) => ({ name: name.normalize("NFD") }));
    const { own, others } = sortTracks(song, names);
    expect(own).toEqual([names[0], names[2]]);
    expect(others).toEqual([names[1]]);
  });
});
