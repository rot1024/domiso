import { describe, expect, it } from "vitest";
import { copyText } from "../src/karaoke/lyric-panel";

const cells = [
  { kana: "や", solfa: "シ" },
  { kana: "わ", solfa: "ド" },
  { kana: "ら", solfa: "ファ" },
];

describe("copyText", () => {
  it("runs syllables together as lyrics", () => {
    expect(copyText(cells, "kana")).toBe("やわら");
  });

  it("separates note names with spaces", () => {
    expect(copyText(cells, "solfa")).toBe("シ ド ファ");
  });

  it("gives lyrics and notes as two lines", () => {
    expect(copyText(cells, "both")).toBe("やわら\nシ ド ファ");
  });

  it("gives only the notes when there are no lyrics", () => {
    expect(copyText([{ kana: "", solfa: "ド" }], "both")).toBe("ド");
  });
});
