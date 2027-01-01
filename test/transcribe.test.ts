import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isBacking, partToPlace } from "../src/karaoke/transcribe";

vi.mock("../src/karaoke/reading", async (original) => ({
  ...(await original<typeof import("../src/karaoke/reading")>()),
  openDictionary: async () => null,
  readLines: (_: unknown, lines: string[]) => lines.map(() => "じしょ"),
}));

describe("the reading of a part", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { baseURI: "http://localhost/" });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ file: "x" })));
  });
  afterEach(() => vi.unstubAllGlobals());
  const before = { text: ["蚊", "木"], kana: ["か", "き"] };
  const kana = async (lyrics: string, reading: string, paired = before) =>
    (await partToPlace(lyrics, reading, paired, { status: () => {}, signal: new AbortController().signal })).kana;

  it("stays as it is, or as it was corrected", async () => {
    expect(await kana("蚊\n木", "か\nき")).toEqual(["か", "き"]);
    expect(await kana("蚊\n木", "か\nぎ\n")).toEqual(["か", "ぎ"]);
  });
  it("follows lines that were put in or taken out", async () => {
    expect(await kana("蚊\n火\n木", "か\nき")).toEqual(["か", "じしょ", "き"]);
    expect(await kana("木", "か\nき")).toEqual(["き"]);
    expect(await kana("木", "か\n", { text: ["蚊", "木"], kana: ["か", ""] })).toEqual(["じしょ"]);
  });
  it("is filled in where it is empty", async () => {
    expect(await kana("蚊\n木", "か\n", { text: ["蚊", "木"], kana: ["か", ""] })).toEqual(["か", "じしょ"]);
    expect(await kana("蚊\n木", "")).toEqual(["じしょ", "じしょ"]);
  });
  it("may have empty rows between verses, like the lyrics", async () => {
    expect(await kana("蚊\n\n木", "が\n\nぎ")).toEqual(["が", "ぎ"]);
    expect(await kana("蚊\n\n木\n火", "が\n\n\nひ")).toEqual(["が", "じしょ", "ひ"]);
  });
  it("is refused when it can't be told which row is for which line", async () => {
    await expect(kana("蚊\n木\n火", "が\nぎ")).rejects.toThrow("歌詞は 3 行、読みは 2 行");
  });
});

describe("dropped files", () => {
  it("are told apart by the names separators give them", () => {
    const backing = ["no_vocals.wav", "accompaniment.wav", "曲.inst.m4a", "曲 (Instrumental).flac", "曲_off vocal.mp3", "伴奏.wav", "曲_(Instrumental)_UVR-MDX-NET-Inst_HQ_3.wav"];
    const voices = ["vocals.wav", "曲.vocals.m4a", "曲_(Vocals)_UVR-MDX-NET-Inst_HQ_3.wav", "Against.wav", "声.wav", "曲.wav", "ボーカル_inst_HQ.wav".normalize("NFD")];
    expect(backing.filter((n) => !isBacking(n))).toEqual([]);
    expect(voices.filter(isBacking)).toEqual([]);
  });
});
