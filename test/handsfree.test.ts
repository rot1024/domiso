import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteCourse, MOVES } from "../src/handsfree/course";
import { HandsFreeSession } from "../src/handsfree/session";
import { Answer, judge, split } from "../src/handsfree/voice";
import type { Phrase } from "../src/karaoke/phrases";
import type { KaraokePlayer } from "../src/karaoke/player";
import type { PitchSample, PitchTracker } from "../src/pitch";
import { attention, abilities } from "../src/progress/abilities";
import type { Mark, Point, Run } from "../src/progress/marks";
import type { Sound } from "../src/sound";
import { midiToFreq } from "../src/theory";

/** e.g. sing([60, 0.5], [null, 0.1], [62, 0.5]): pitches held for so many seconds. */
const sing = (...held: [number | null, number][]): Point[] => {
  const points: Point[] = [];
  for (const [m, sec] of held) for (let i = 0; i < Math.round(sec / 0.025); i++) points.push({ t: points.length * 0.025, m });
  return points;
};

describe("hearing an answer", () => {
  const until = (notes: number, points: Point[]) => {
    const a = new Answer(notes);
    return points.find((p) => a.push(p.t, p.m))?.t ?? null;
  };

  it("ends once the note is over, and not at a pause between two", () => {
    expect(until(1, sing([60, 0.6], [null, 1]))).toBeCloseTo(0.95, 1);
    expect(until(2, sing([60, 0.5], [null, 0.5], [62, 0.5], [null, 1]))).toBeCloseTo(1.85, 1);
    expect(until(2, sing([60, 0.5], [null, 2]))).toBeCloseTo(1.5, 1);
    // Nor at a break inside the first.
    expect(until(2, sing([60, 0.3], [null, 0.1], [60, 0.3], [null, 0.6], [62, 0.5], [null, 1]))).toBeCloseTo(2.15, 1);
  });

  it("does not take a short noise for singing", () => {
    expect(until(1, sing([70, 0.075], [null, 3]))).toBeNull();
    expect(judge(sing([70, 0.125], [null, 0.1], [60, 0.6]), [60])[0]).toMatchObject({ off: 0, first: true });
  });

  it("tells two notes apart by the pause, or by the pitch when there is none", () => {
    expect(split(sing([60, 0.5], [null, 0.1], [62, 0.5]), 2).map((p) => p[0].m)).toEqual([60, 62]);
    expect(split(sing([60, 0.5], [64, 0.7]), 2).map((p) => [p[0].m, p.length])).toEqual([[60, 20], [64, 28]]);
    expect(split(sing([60, 0.2]), 2)).toHaveLength(1);
    // A note broken up, before or after a slide to the other.
    for (const sung of [
      sing([60, 0.3], [null, 0.1], [60, 0.3], [62, 0.5]),
      sing([60, 0.5], [62, 0.3], [null, 0.1], [62, 0.3]),
      sing([60, 0.3], [null, 0.2], [60, 0.3], [null, 0.1], [62, 0.5]),
    ])
      expect(split(sung, 2).map((p) => [...new Set(p.map((x) => x.m))])).toEqual([[60], [62]]);
  });

  it("says how far off each note was, in any octave", () => {
    const [a, b] = judge(sing([48.1, 0.6], [null, 0.1], [49.4, 0.6]), [60, 62]);
    expect(a).toMatchObject({ off: 10, first: true });
    expect(b).toMatchObject({ off: -60, first: false, mark: { step: 2, rest: false } });
    expect(judge(sing([60, 0.5]), [60, 67]).map((h) => h.off)).toEqual([0, null]); // the second was not sung
  });
});

describe("choosing what to sing", () => {
  it("stays in range and brings back what was missed", () => {
    const c = new NoteCourse(2, 60);
    c.newTheme();
    expect(MOVES).toContain(c.theme);
    const missed = c.next(true);
    c.result(missed, false);
    const later = [1, 2, 3, 4].map(() => c.next(false));
    expect(later).toContain(missed);
    for (let i = 0; i < 300; i++) for (const n of c.next(i % 2 === 0).notes) expect(n >= 55 && n <= 67).toBe(true);
  });

  it("asks for a place in the key in many keys, soon by name alone", () => {
    const c = new NoteCourse(2, 60, new Map(), Math.random, { step: -4, from: 4 });
    expect([c.topic(), c.keyed]).toEqual(["ミからドへ下がる", true]);
    c.newTheme();
    const set = Array.from({ length: 6 }, () => c.next(true));
    expect(set.map((t) => t.blind)).toEqual([false, false, true, true, true, true]);
    for (const { notes, tonic } of set) expect([notes[1] - notes[0], (notes[1] - tonic!) % 12]).toEqual([-4, 0]);
    expect(new Set(set.map((t) => t.notes[0])).size).toBeGreaterThan(1);
    for (let i = 0; i < 50; i++) {
      const { notes, tonic, blind } = c.next(false);
      expect(blind).toBeFalsy();
      for (const n of notes) expect([0, 2, 4, 5, 7, 9, 11]).toContain((((n - tonic!) % 12) + 12) % 12);
    }
    // What was missed is heard when it comes back.
    c.result(set[5], false);
    expect([c.next(true), c.next(true), c.next(true)].at(-1)).toMatchObject({ notes: set[5].notes, tonic: set[5].tonic, blind: false });
  });

  it("is about what is missed most", () => {
    const c = new NoteCourse(2, 60, new Map(MOVES.map((m) => [m, { n: 50, missed: m === -4 ? 40 : 2 }])));
    c.newTheme();
    expect(c.theme).toBe(-4);
    c.newTheme();
    expect(c.theme).not.toBe(-4);
  });
});

/** A singer who answers each time the piano has played, `off` semitones away, or not at all (null). */
function rig(answers: (number | null)[], minutes = 1, notes: 1 | 2 = 1) {
  const now = () => Date.now() / 1000;
  const tracker = { onSample: (_: PitchSample) => {}, start: () => {}, stop: () => {} };
  const heard: string[] = [];
  let voice: number | null = null;
  const phases: string[] = [];
  setInterval(() => tracker.onSample({ time: now(), freq: voice === null ? null : midiToFreq(voice), clarity: 1, rms: 1 }), 25);
  const tell = (name: string) => () => void heard.push(name);
  let asked: number[] = [];
  const sound = {
    ctx: { state: "running", get currentTime() { return now(); } },
    playNote: (m: number) => void asked.push(m),
    pass: tell("pass"), great: tell("great"), tooLow: tell("low"), tooHigh: tell("high"), again: tell("again"), chime: tell("chime"), cue: () => {},
    stopAll: () => {},
    say: (text: string) => { heard.push(`「${text}」`); return Promise.resolve(); },
  } as unknown as Sound;
  const marks: Mark[] = [];
  const session = new HandsFreeSession({ kind: "notes", notes: new NoteCourse(notes, 60) }, sound, tracker as unknown as PitchTracker, { minutes, tolerance: 30, alone: true, onMark: (m) => marks.push(m) });
  session.onState = ({ phase }) => {
    if (phases.at(-1) === phase) return;
    phases.push(phase);
    if (phase === "listen") asked = [];
    if (phase !== "sing") return;
    const off = answers.length ? answers.shift()! : 0;
    if (off === null) return;
    const [m] = asked;
    setTimeout(() => (voice = m + off), 300);
    setTimeout(() => (voice = null), 1000);
  };
  return { session, heard, phases, marks, sound, speak: (m: number | null) => (voice = m) };
}

describe("practising next to other work", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1000 }));
  afterEach(() => vi.useRealTimers());

  it("praises, and shows the way when it was off", async () => {
    const { session, heard, marks, phases } = rig([0, -0.6, 0.2]);
    void session.run();
    await vi.advanceTimersByTimeAsync(12000);
    expect(heard.slice(1, 4)).toEqual(["great", "low", "pass"]);
    expect(phases.slice(0, 9)).toEqual(["listen", "sing", "ok", "listen", "sing", "low", "compare", "listen", "sing"]);
    // The second try, after having heard the difference, is no record.
    expect(marks.slice(0, 2).map((m) => m.entry)).toEqual([0, -60]);
    expect(session.state.sung).toBeGreaterThanOrEqual(2);
    session.stop();
  });

  it("goes on after three misses of the same note", async () => {
    const { session, heard } = rig([-0.6, -0.6, -0.6, 0]);
    void session.run();
    await vi.advanceTimersByTimeAsync(25000);
    expect(heard.slice(1, 6)).toEqual(["low", "low", "low", "「低めが続いています。少し上を狙ってください」", "great"]);
    session.stop();
  });

  it("waits when nobody sings, and goes on with the voice", async () => {
    const { session, phases, speak } = rig([null, null]);
    void session.run();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(phases.at(-1)).toBe("waiting");
    const { left } = session;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(session.left).toBe(left); // waiting is no practice
    speak(60);
    await vi.advanceTimersByTimeAsync(500);
    speak(null);
    await vi.advanceTimersByTimeAsync(3000);
    expect(phases.slice(phases.lastIndexOf("waiting"))).toEqual(["waiting", "listen", "sing"]);
    session.stop();
  });

  it("rests between sets and ends when the time is over", async () => {
    const { session, phases, heard } = rig([], 2);
    let over = false;
    void session.run().then(() => (over = true));
    await vi.advanceTimersByTimeAsync(150_000);
    expect(over).toBe(true);
    expect(phases).toContain("rest");
    expect(phases.at(-1)).toBe("done");
    expect(heard.at(-1)).toMatch(/^「終わりです。(\d+)回のうち、\1回/);
  });

  it("pauses, goes on with the same note, skips, and stops at once", async () => {
    const { session, phases } = rig([null, null, null, null]);
    let over = false;
    void session.run().then(() => (over = true));
    await vi.advanceTimersByTimeAsync(500);
    session.togglePause();
    await vi.advanceTimersByTimeAsync(5000);
    session.skip(); // nothing to skip while paused
    await vi.advanceTimersByTimeAsync(100);
    expect(phases.at(-1)).toBe("paused");
    session.togglePause();
    await vi.advanceTimersByTimeAsync(2000);
    expect(phases.at(-1)).toBe("sing");
    session.skip();
    await vi.advanceTimersByTimeAsync(100);
    expect(phases.at(-1)).toBe("listen");
    session.togglePause();
    await vi.advanceTimersByTimeAsync(100);
    session.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(over).toBe(true);
  });

  it("asks for the same notes again after a pause, and counts them once", async () => {
    const { session, sound, marks } = rig([-0.6]);
    const played: number[] = [];
    const { playNote } = sound;
    sound.playNote = (m, ...rest) => (played.push(m), playNote.call(sound, m, ...rest));
    void session.run();
    await vi.advanceTimersByTimeAsync(3000); // missed, and being compared
    expect([session.state.sung, marks.length]).toEqual([1, 1]);
    session.togglePause();
    await vi.advanceTimersByTimeAsync(1000);
    played.length = 0;
    session.togglePause();
    await vi.advanceTimersByTimeAsync(1500);
    expect(played).toEqual([marks[0].midi]);
    await vi.advanceTimersByTimeAsync(1500);
    expect([session.state.sung, marks.length]).toEqual([1, 1]);
    session.stop();
  });

  it("can be paused again after a pause during the words at the start", async () => {
    const { session, sound } = rig([]);
    sound.say = () => new Promise(() => {});
    void session.run();
    session.togglePause();
    await vi.advanceTimersByTimeAsync(100);
    session.togglePause();
    await vi.advanceTimersByTimeAsync(100);
    expect(session.state.phase).toBe("listen");
    session.togglePause();
    await vi.advanceTimersByTimeAsync(100);
    expect(session.state.phase).toBe("paused");
    session.stop();
  });

  it("works on the part of a phrase that went wrong before the whole again", async () => {
    const { sound } = rig([]);
    const played: string[] = [];
    const scores = [40, 80, 90];
    let mix = "";
    const player = {
      notes: [60, 62, 64, 65].map((midi, i) => ({ start: 2 + i, end: 3 + i, midi })),
      trace: [] as { t: number; midi: number }[],
      speed: 1,
      position: 0,
      setMix: (m: { voice: boolean; inst: boolean; melody: boolean }) => (mix = m.voice ? "voice" : m.melody ? "melody" : m.inst ? "inst" : "nothing"),
      playRange(from: number, to: number, done: () => void) {
        played.push(`${mix} ${from.toFixed(1)}-${to.toFixed(1)} x${this.speed}`);
        this.trace = Array.from({ length: 50 }, (_, i) => ({ t: from + ((to - from) * i) / 50, midi: 60 }));
        setTimeout(done, 1000);
      },
      rangeScore: () => scores.shift() ?? 90,
      worstNote: () => ({ index: 3, ratio: 0.1, bias: -50 }),
      handleSample: () => {},
      stop: () => {},
    } as unknown as KaraokePlayer;
    const phrases: Phrase[] = [{ id: "p1", start: 2, end: 6, first: 0, last: 3, block: 0 }];
    const tracker = { onSample: () => {}, start: () => {}, stop: () => {} } as unknown as PitchTracker;
    const session = new HandsFreeSession({ kind: "phrases", player, phrases, backing: true }, sound, tracker, { minutes: 1, tolerance: 30, alone: true, onMark: () => {} });
    void session.run();
    await vi.advanceTimersByTimeAsync(8000);
    expect(played.slice(0, 5)).toEqual([
      "voice 1.8-6.3 x1",
      "inst 0.5-6.3 x1",
      "melody 3.8-6.3 x0.7",
      "nothing 3.0-6.3 x0.7",
      "inst 0.5-6.3 x1",
    ]);
    session.stop();
  });
});

describe("singing a whole song", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1000 }));
  afterEach(() => vi.useRealTimers());

  it("stops with the singer, goes on a little before, and tells how it went", async () => {
    const { sound, heard } = rig([]);
    const now = () => Date.now() / 1000;
    const tracker = { onSample: (_: PitchSample) => {}, start: () => {}, stop: () => {} };
    let singing = true;
    setInterval(() => tracker.onSample({ time: now(), freq: singing ? 440 : null, clarity: 1, rms: 1 }), 25);
    const starts: number[] = [];
    let [at, since, timer] = [0, 0, 0 as unknown as ReturnType<typeof setTimeout>];
    let on = false;
    const player = {
      song: { title: "うた" },
      notes: [{ start: 0, end: 60, midi: 69 }],
      duration: 60,
      speed: 1,
      get position() { return on ? at + now() - since : at; },
      playRange(from: number, to: number, done: () => void) {
        starts.push(Math.round(from));
        [at, since, on] = [from, now(), true];
        timer = setTimeout(() => { [at, on] = [to, false]; done(); }, (to - from) * 1000);
      },
      stop() { at = this.position; on = false; clearTimeout(timer); },
      handleSample: () => {},
      rangeScore: (from: number) => (from === 30 ? 40 : 80),
    } as unknown as KaraokePlayer;
    const parts = [{ name: "Aメロ", start: 0, end: 30 }, { name: "サビ", start: 30, end: 60 }];
    const session = new HandsFreeSession({ kind: "whole", player, parts, judged: true }, sound, tracker as unknown as PitchTracker, { minutes: 1, tolerance: 30, alone: true, onMark: () => {} });
    let over = false;
    void session.run().then(() => (over = true));
    await vi.advanceTimersByTimeAsync(20_000);
    session.togglePause();
    await vi.advanceTimersByTimeAsync(5_000);
    session.togglePause();
    await vi.advanceTimersByTimeAsync(13_000);
    singing = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(session.state.phase).toBe("waiting");
    singing = true;
    await vi.advanceTimersByTimeAsync(35_000);
    expect(session.state).toMatchObject({ phase: "sung", sung: 1 });
    // Told again after a pause, but neither sung nor counted again.
    session.togglePause();
    await vi.advanceTimersByTimeAsync(1000);
    session.togglePause();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(starts).toEqual([0, 17, 27]);
    expect(over).toBe(true);
    expect(heard).toContain("「音程正解率80%。いちばん外したのは、「サビ」の所です」");
    expect(heard.at(-1)).toBe("「終わりです。1回、通して歌いました。最後は音程正解率80%です」");
  });
});

describe("records of it", () => {
  const mark: Mark = { midi: 60, length: 500, step: 2, rest: false, entry: 0, settle: 0, steady: 0, drift: null, late: null };
  const run = (aside: boolean, entry: number): Run => ({ id: `${aside}`, at: new Date().toISOString(), source: "drill", speed: 1, help: "cue", marks: Array(40).fill({ ...mark, entry }), ...(aside ? { aside } : {}) });

  it("are kept apart from what is sung with full attention", () => {
    const runs = [run(false, 0), run(true, 90)];
    expect(abilities(runs).find((a) => a.id === "first")?.value).toBe(100);
    expect(attention(runs)).toEqual({ like: { source: "drill", help: "cue" }, focused: 100, aside: 0 });
    expect(attention([run(true, 0)])).toBeNull();
  });
});
