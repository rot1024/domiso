import { describe, expect, it } from "vitest";
import { isBacking } from "../src/karaoke/transcribe";

describe("dropped files", () => {
  it("are told apart by the names separators give them", () => {
    const backing = ["no_vocals.wav", "accompaniment.wav", "曲.inst.m4a", "曲 (Instrumental).flac", "曲_off vocal.mp3", "伴奏.wav", "曲_(Instrumental)_UVR-MDX-NET-Inst_HQ_3.wav"];
    const voices = ["vocals.wav", "曲.vocals.m4a", "曲_(Vocals)_UVR-MDX-NET-Inst_HQ_3.wav", "Against.wav", "声.wav", "曲.wav", "ボーカル_inst_HQ.wav".normalize("NFD")];
    expect(backing.filter((n) => !isBacking(n))).toEqual([]);
    expect(voices.filter(isBacking)).toEqual([]);
  });
});
