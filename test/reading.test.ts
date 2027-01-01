import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { openDictionary, readLines, sungAs, unread } from "../src/karaoke/reading";

const loader = {
  loadArrayBuffer: async (name: string) => new Uint8Array(gunzipSync(readFileSync(`node_modules/@patdx/kuromoji/dict/${name}`))).buffer,
};

describe("the reading of lyrics", () => {
  it("is written as it is sung", async () => {
    const dictionary = await openDictionary(loader);
    expect(
      readLines(dictionary, ["私は今日も歩き出す", "愛情をこめて　花束を", "先生は遠い空へ行った", "「歌おうよ」って、二人で", "一人きり", "Hello 世界"]),
    ).toEqual(["わたしわきょーもあるきだす", "あいじょーをこめて はなたばを", "せんせいわとおいそらえいった", "うたおーよってふたりで", "ひとりきり", "Hello せかい"]);
  });

  it("keeps the spelling where it is no longer than the sound", () => {
    expect(sungAs("センセイ", "センセー")).toBe("せんせい");
    expect(sungAs("オモウ", "オモウ")).toBe("おもう");
  });

  it("shows what is no kana", () => {
    expect(unread("Hello せかい、２かい！")).toEqual(["Hello", "２"]);
    expect(unread("ふぉーえばー ヴぇーる")).toEqual([]);
  });
});
