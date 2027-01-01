import { describe, expect, it } from "vitest";
import { piecesToHear } from "../src/karaoke/phonemes";

const SEC = 16000;

describe("the pieces a song is heard in", () => {
  it("cover every step once", () => {
    for (const length of [SEC, 20 * SEC, 20 * SEC + 100, 47.3 * SEC]) {
      let at = 0;
      for (const p of piecesToHear(length)) {
        expect(p.at).toBe(at);
        // What is heard begins at `begin`, so the steps to keep are those of the song.
        expect(p.begin / 320 + p.skip).toBe(p.at);
        expect(p.skip + p.steps).toBeLessThanOrEqual(Math.floor((p.length - 400) / 320) + 1);
        at += p.steps;
      }
      expect(at).toBe(Math.floor(length / 320));
    }
  });

  it("have a little of what is around them", () => {
    const [a, b] = piecesToHear(50 * SEC);
    expect([a.begin, a.length]).toEqual([0, 22 * SEC + 400]);
    expect([b.begin, b.length, b.skip]).toEqual([18 * SEC, 24 * SEC + 400, 100]);
  });
});
