import { describe, expect, it } from "vitest";
import { KaraokePlayer, type PlayerOptions } from "../src/karaoke/player";
import type { Song } from "../src/karaoke/song";

/** Just enough Web Audio for the player to wire its tracks: gain nodes are kept to read their values. */
function fakeCtx() {
  const gains: { gain: { value: number } }[] = [];
  const node = () => ({ connect: (n: unknown) => n, disconnect: () => {} });
  const ctx = {
    currentTime: 0,
    destination: node(),
    createGain() {
      const g = { ...node(), gain: { value: 1 } };
      gains.push(g);
      return g;
    },
    createStereoPanner: () => ({ ...node(), pan: { value: 0 } }),
    createMediaElementSource: () => node(),
  };
  return { ctx: ctx as unknown as AudioContext, gains };
}

const song: Song = {
  format: "domiso-karaoke", version: 1, title: "t", audioName: "a", duration: 4, hop: 0.01, offsetCents: 0,
  notes: [{ start: 1, end: 2, midi: 64 }], contour: [],
};
const el = () => ({}) as HTMLAudioElement;
const opts = (o: Partial<PlayerOptions>): PlayerOptions => ({
  play: { inst: true, voice: true, melody: false, original: false },
  octave: 0, tolerance: 30, octaveFree: false, extraLatency: 0, speed: 1, ...o,
});

describe("volumes", () => {
  it("scales each track by its own volume, on top of the built-in balance", () => {
    const { ctx, gains } = fakeCtx();
    const p = new KaraokePlayer(ctx, song, { voice: el(), voiceOffset: 0, inst: el(), original: el() },
      opts({ volumes: { inst: 0.8 } }));
    const [inst, voice] = gains;
    expect(p.channels).toEqual(["inst", "voice"]);
    expect(inst.gain.value).toBeCloseTo(0.8);
    expect(voice.gain.value).toBeCloseTo(0.5); // the voice sits lower under the backing

    p.setVolume("voice", 1.2);
    expect(voice.gain.value).toBeCloseTo(0.6);
    p.setVolume("inst", 0);
    expect(inst.gain.value).toBe(0);
  });

  it("keeps the volume through muting and unmuting a track", () => {
    const { ctx, gains } = fakeCtx();
    const p = new KaraokePlayer(ctx, song, { voice: el(), voiceOffset: 0, inst: el(), original: null },
      opts({ volumes: { voice: 0.4 } }));
    const [inst, voice] = gains;
    p.setMix({ inst: false, voice: true, melody: false });
    expect(inst.gain.value).toBe(0);
    expect(voice.gain.value).toBeCloseTo(0.4); // alone, at full balance
    p.setMix({ inst: true, voice: true, melody: false });
    expect(voice.gain.value).toBeCloseTo(0.2);
  });

  it("lists the guide melody when it plays instead of a missing reference voice", () => {
    const { ctx } = fakeCtx();
    const p = new KaraokePlayer(ctx, song, { voice: null, voiceOffset: 0, inst: el(), original: null }, opts({}));
    expect(p.channels).toEqual(["inst", "melody"]);
  });

  it("switches between the original and its parts when it was built with every track", () => {
    const { ctx, gains } = fakeCtx();
    const play = { inst: true, voice: true, melody: false, original: true };
    const p = new KaraokePlayer(ctx, song, { voice: el(), voiceOffset: 0, inst: el(), original: el() }, opts({ play, every: true }));
    const values = () => gains.map((g) => g.gain.value); // original, backing, voice
    p.setMix({ inst: false, voice: false, melody: true, original: true });
    expect(values()).toEqual([1, 0, 0]);
    p.setMix({ inst: false, voice: true, melody: true, original: false });
    expect(values()).toEqual([0, 0, 1]);
    p.setMix({ inst: true, voice: true, melody: true, fullVoice: true });
    expect(values()).toEqual([0, 1, 1]); // the parts as loud as in the song
  });
});
