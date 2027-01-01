import { solfa } from "../karaoke/key";
import type { Phrase } from "../karaoke/phrases";
import type { KaraokePlayer } from "../karaoke/player";
import type { PitchSample, PitchTracker } from "../pitch";
import { degreeOf, type Help, type Mark } from "../progress/marks";
import type { Sound } from "../sound";
import { freqToMidi } from "../theory";
import { after, every } from "../ticking";
import type { NoteCourse, Task } from "./course";
import { Answer, judge, type Heard } from "./voice";

export type Phase = "listen" | "sing" | "ok" | "low" | "high" | "again" | "compare" | "rest" | "waiting" | "paused" | "sung" | "done";

export interface HandsFreeState {
  phase: Phase;
  /** What is being practised, for the header. */
  topic: string;
  /** Tasks sung so far, and those right at the first try. */
  sung: number;
  right: number;
  /** How it goes, in words. */
  tally: string;
  /** The names of the notes to be sung, if they are in a key. */
  names: string;
}

/** What is sung: notes after the piano, or the phrases of a song. */
export type Course =
  | { kind: "notes"; notes: NoteCourse }
  | {
      kind: "phrases";
      player: KaraokePlayer;
      /** In the order they are to be practised. */
      phrases: Phrase[];
      /** Whether the backing may play while singing: only if the microphone does not hear it. */
      backing: boolean;
    }
  | {
      kind: "whole";
      player: KaraokePlayer;
      /** What the song is made of, to tell where it went worst. */
      parts: { name: string; start: number; end: number }[];
      /** Whether the microphone hears the singer alone. */
      judged: boolean;
    };

export interface Options {
  /** 0 goes on until it is stopped. */
  minutes: number;
  /** Allowed deviation in cents. */
  tolerance: number;
  /** Whether the microphone hears the singer alone, and not what is played. */
  alone: boolean;
  onMark: (mark: Mark, help: Help) => void;
}

/** Short sets with a pause after each: it is a voice, not a keyboard. */
const SET = { notes: 12, phrases: 4 };
const REST_SEC = 20;
/** Tries at one task before going on; it comes back later. */
const TRIES = 3;
/** Without a voice for this long, the task is heard once more, and then it waits. */
const SILENT_SEC = 6;
/** The same mistake this many times in a row is worth words. */
const IN_A_ROW = 3;
/** How long the chord that tells the key is heard. */
const CHORD_SEC = 1;
/** Much better than it has to be. */
const PRECISE = 12;

const NOTE_SEC = 0.9;
const PAIR_SEC = 0.6;
/** The piano sounds on for half a second after a note, and reaches the microphone later still. */
const FADE_SEC = { alone: 0.35, heard: 0.95 };
/** Nothing plays any more when the song has not moved for this long. */
const STALLED_SEC = 5;

const PHRASE_OK = 70;
const LEAD_IN = 1.5;
const TAIL = 0.3;
const SLOW = 0.7;
/** In a whole song, notes going by for this long without a voice: nobody is singing along any more. */
const GONE_SEC = 15;
/** Goes on this long before the place where it was left. */
const BACK_SEC = 3;

class Interrupt extends Error {}

/**
 * Practice without looking or touching anything, next to other work: everything is told by sounds, it waits when the
 * singer falls silent and goes on when the voice is back.
 */
export class HandsFreeSession {
  state: HandsFreeState = { phase: "listen", topic: "", sung: 0, right: 0, tally: "", names: "" };
  onState: (s: HandsFreeState) => void = () => {};
  /** Why everything under way is to end. */
  private why: "stop" | "skip" | "pause" | null = null;
  private cancel: (() => void) | null = null;
  private resume: (() => void) | null = null;
  private listener: ((s: PitchSample) => void) | null = null;
  /** Practised so far, in seconds, without the time it waited. */
  private spent = 0;
  private stopClock = () => {};
  private failure = "";
  private told = false;
  private misses = { dir: 0, count: 0 };

  constructor(
    private course: Course,
    private sound: Sound,
    private tracker: PitchTracker,
    private opts: Options,
  ) {}

  private get player(): KaraokePlayer | null {
    return this.course.kind === "notes" ? null : this.course.player;
  }

  /** Seconds to go; null if there is no end. */
  get left(): number | null {
    return this.opts.minutes ? Math.max(0, this.opts.minutes * 60 - this.spent) : null;
  }

  async run() {
    this.tracker.onSample = (s) => this.listener?.(s);
    this.tracker.start();
    this.stopClock = every(1000, () => {
      const { phase } = this.state;
      if (phase === "done") return;
      // A call, or another device for the sound, may have stopped it.
      if (this.sound.ctx.state !== "running") void this.sound.ctx.resume?.();
      if (this.tracker.stream?.getTracks().every((t) => t.readyState === "ended")) this.fail("マイクが使えなくなりました。つなぎ直してから、もう一度始めてください");
      if (phase !== "waiting" && phase !== "paused") this.spent++;
    });
    try {
      const { course } = this;
      const hints = { notes: "ピアノのあとに、らーと歌ってください", phrases: "お手本のあとに、歌ってください", whole: "曲を通して歌います" };
      await this.guarded(() => this.say(hints[course.kind]));
      await (course.kind === "notes" ? this.notes(course.notes) : course.kind === "phrases" ? this.phrases(course) : this.whole(course));
      await this.finish();
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
      if (this.failure) {
        void this.sound.say(this.failure);
        throw new Error(this.failure);
      }
    } finally {
      this.stopClock();
      this.listener = null;
      this.tracker.stop();
      this.player?.stop();
    }
  }

  stop() {
    this.stopClock();
    this.interrupt("stop");
  }

  /** Ends it, with a word about why: the singer is not looking. */
  private fail(text: string) {
    this.failure ||= text;
    this.interrupt("stop");
  }

  skip() {
    this.interrupt("skip");
  }

  togglePause() {
    if (this.resume) this.resume();
    else this.interrupt("pause");
  }

  private interrupt(why: "stop" | "skip" | "pause") {
    const { phase } = this.state;
    if (this.why === "stop" || (why !== "stop" && (phase === "done" || phase === "paused"))) return;
    this.why = why;
    this.sound.stopAll();
    this.player?.stop();
    globalThis.speechSynthesis?.cancel();
    this.cancel?.();
  }

  /** Does one thing; when paused it is done anew afterwards, and when skipped not at all. */
  private async guarded(work: () => Promise<void>) {
    for (;;) {
      try {
        this.check();
        return await work();
      } catch (e) {
        if (!(e instanceof Interrupt) || this.why === "stop") throw e;
        const { why } = this;
        this.why = null;
        this.listener = null;
        if (why === "skip") return;
        this.set({ phase: "paused" });
        await this.hold<void>((done) => {
          this.resume = () => done();
          return () => (this.resume = null);
        });
        this.set({ phase: "listen" });
      }
    }
  }

  // --- Notes ---

  private async notes(course: NoteCourse) {
    for (let n = 0; this.left !== 0; n++) {
      const at = n % SET.notes;
      if (at === 0) {
        if (n) await this.guarded(() => this.rest());
        if (this.left === 0) return;
        course.newTheme();
      }
      const themed = at < SET.notes / 2;
      const topic = course.theme === null ? "1つの音" : themed ? course.topic() : "いろいろな2つの音";
      if (topic !== this.state.topic) {
        this.set({ topic });
        // A single note needs no words.
        if (course.theme !== null) await this.guarded(() => this.say(themed ? `${course.topic(true)}、${course.keyed ? "ドミソの和音のあとに歌います" : "2つの音です"}` : "混ぜます"));
      }
      const task = course.next(themed);
      const seen = { judged: false };
      await this.guarded(() => this.noteTask(course, task, seen));
    }
  }

  private async noteTask(course: NoteCourse, task: Task, seen: { judged: boolean }) {
    const { tolerance } = this.opts;
    for (let tries = 0; tries < TRIES; ) {
      // Once it went wrong, it is heard.
      const blind = !!task.blind && !tries && !seen.judged;
      const { heard, early } = await this.ask(task, blind);
      const wrong = heard.find((h) => h.off === null || Math.abs(h.off) > tolerance);
      if (!seen.judged) {
        // Only the first try tells what the singer can do alone: after it, the difference was heard.
        seen.judged = true;
        // Sung along with the piano, how the voice came in was not heard.
        if (!early) for (const h of heard) if (h.mark) this.opts.onMark(task.tonic === undefined ? h.mark : { ...h.mark, degree: degreeOf(h.mark.midi, task.tonic) }, blind ? "none" : "cue");
        const right = !wrong && heard.every((h) => h.first);
        course.result(task, right, heard.every((h) => h.off !== null));
        this.count(right);
      }
      if (!wrong) {
        const precise = heard.every((h) => h.first && Math.abs(h.off!) <= PRECISE);
        await this.praise(precise);
        return;
      }
      tries++;
      await this.tell(wrong.off);
      if (wrong.off === null) continue;
      this.set({ phase: "compare" });
      await this.play(task.notes);
      await this.play(heard.map((h, i) => h.midi ?? task.notes[i]));
      // The right one is heard last, by being asked again; or here, if it is not.
      if (tries === TRIES) await this.play(task.notes);
    }
    await this.wait(0.4);
  }

  /** Plays the notes and returns what was sung back. Waits as long as nobody sings. */
  private async ask(task: Task, blind = false): Promise<{ heard: Heard[]; early: boolean }> {
    for (let silent = 0; ; silent++) {
      this.set({ phase: "listen", names: task.tonic === undefined ? "" : task.notes.map((n) => solfa(n, task.tonic)).join(" → ") });
      if (task.tonic !== undefined) await this.key(task.tonic, blind);
      if (!blind) await this.play(task.notes);
      this.set({ phase: "sing" });
      const asked = this.sound.ctx.currentTime;
      const answer = await this.listen(task.notes.length);
      if (answer) {
        const heard = judge(answer.points, task.notes);
        // A cough or a word is no answer.
        if (heard.some((h) => h.off !== null)) return { heard, early: answer.points[0].t - asked < 0.05 };
      }
      if (silent >= 1) {
        await this.waitForVoice();
        silent = -1;
      }
    }
  }

  /** The chord of the key, near the voice. `last`: whether singing comes next. */
  private async key(tonic: number, last: boolean) {
    const { home } = (this.course as Course & { kind: "notes" }).notes;
    const low = home - 7 + degreeOf(tonic, home - 7);
    this.sound.playChord([low, low + 4, low + 7], this.sound.ctx.currentTime + 0.05, CHORD_SEC);
    await this.wait(CHORD_SEC + (last ? (this.opts.alone ? FADE_SEC.alone : FADE_SEC.heard) : 0.15));
  }

  private async play(midis: number[]) {
    const len = midis.length === 1 ? NOTE_SEC : PAIR_SEC;
    const at = this.sound.ctx.currentTime + 0.05;
    midis.forEach((m, i) => this.sound.playNote(m, at + i * len, len));
    // Until it has died away, as the microphone may hear it.
    await this.wait(midis.length * len + (this.opts.alone ? FADE_SEC.alone : FADE_SEC.heard));
  }

  /** Null if nobody sang. */
  private listen(notes: number): Promise<Answer | null> {
    const answer = new Answer(notes);
    return this.hold((done) => {
      const from = Date.now();
      const guard = every(200, () => {
        // Not by the time of the sound, which may stand still, nor by samples, which may stop.
        const waited = (Date.now() - from) / 1000;
        if (waited > SILENT_SEC && !answer.points.length) done(null);
        else if (waited > 2 * SILENT_SEC) done(answer);
      });
      this.listener = (s) => {
        if (answer.push(s.time, s.freq === null ? null : freqToMidi(s.freq))) done(answer);
      };
      return () => {
        guard();
        this.listener = null;
      };
    });
  }

  // --- Phrases ---

  private async phrases(course: Course & { kind: "phrases" }) {
    const queue = [...course.phrases];
    for (let n = 0; this.left !== 0 && queue.length; n++) {
      if (n && n % SET.phrases === 0) await this.guarded(() => this.rest());
      if (this.left === 0) return;
      const ph = queue.shift()!;
      let ok = true;
      this.set({ topic: `${course.phrases.indexOf(ph) + 1}つ目のフレーズ` });
      const seen = { judged: false };
      await this.guarded(async () => {
        ok = await this.phraseTask(course, ph, seen);
      });
      // Missed, it comes back after two others; otherwise when all have had their turn.
      if (ok) queue.push(ph);
      else queue.splice(2, 0, ph);
    }
  }

  private async phraseTask({ player, backing }: Course & { kind: "phrases" }, ph: Phrase, seen: { judged: boolean }): Promise<boolean> {
    for (let tries = 0; tries < TRIES; tries++) {
      // Once it was heard whole, only what went wrong is heard again.
      if (tries === 0) await this.hearPhrase(player, ph.start, ph.end, 1, backing);
      const score = await this.singPhrase(player, ph.start, ph.end, 1, backing, () => this.hearPhrase(player, ph.start, ph.end, 1, backing));
      const ok = score >= PHRASE_OK;
      if (!seen.judged) this.count(ok);
      seen.judged = true;
      if (ok) {
        await this.praise(score >= 90);
        return true;
      }
      const worst = player.worstNote(ph.start, ph.end)!;
      await this.tell(this.direction(worst.bias));
      if (tries === TRIES - 1) break;
      const from = player.notes[Math.max(ph.first, worst.index - 1)].start;
      const to = player.notes[Math.min(ph.last, worst.index + 1)].end;
      const hear = () => this.hearPhrase(player, from, to, SLOW, false);
      await hear();
      const part = await this.singPhrase(player, from, to, SLOW, false, hear);
      if (part >= PHRASE_OK) await this.praise(false);
      else await this.tell(this.direction(player.worstNote(from, to)!.bias));
    }
    return false;
  }

  /** In tune on the whole, a note was missed by its time, or not sung: neither up nor down helps. */
  private direction(bias: number | null): number | null {
    return bias === null || Math.abs(bias) <= this.opts.tolerance ? null : bias;
  }

  private async hearPhrase(player: KaraokePlayer, from: number, to: number, speed: number, backing: boolean) {
    this.set({ phase: "listen" });
    // A part taken out is easier to follow as a plain melody.
    player.setMix({ voice: speed === 1, inst: backing, melody: speed !== 1 });
    player.speed = speed;
    await this.playRange(player, Math.max(0, from - 0.2), to + TAIL);
  }

  /** Sings a part once and returns its score. Waits as long as nobody sings. */
  private async singPhrase(player: KaraokePlayer, from: number, to: number, speed: number, backing: boolean, hear: () => Promise<void>): Promise<number> {
    for (let silent = 0; ; silent++) {
      this.set({ phase: "sing" });
      player.setMix({ voice: false, inst: backing, melody: false });
      player.speed = speed;
      const start = Math.max(0, from - LEAD_IN * speed);
      const lead = (from - start) / speed;
      // "さん、はい", by the song's own clock, as the music may start late.
      const cues = [1, 0.5].map((before) => from - before * speed);
      if (lead < 1) {
        // At the very start of the song there is no room for it.
        for (const t of cues.splice(0)) this.sound.cue(this.sound.ctx.currentTime + 1 - (from - t) / speed);
        await this.wait(1 - lead);
      }
      this.listener = (s) => {
        if (player.position >= cues[0]) {
          cues.shift();
          this.sound.cue();
        }
        player.handleSample(s);
      };
      await this.playRange(player, start, to + TAIL);
      this.listener = null;
      const due = player.trace.filter((p) => player.notes.some((n) => n.start >= from && n.end <= to && p.t >= n.start && p.t < n.end));
      const sung = due.filter((p) => p.midi !== null).length;
      // A cough or a creaking chair is not singing; but a phrase may be no more than a shout.
      if (sung && sung >= Math.max(Math.min(6, due.length * 0.5), due.length * 0.2)) return player.rangeScore(from, to) ?? 0;
      if (silent >= 1) {
        await this.waitForVoice();
        silent = -1;
      }
      await hear();
    }
  }

  private playRange(player: KaraokePlayer, from: number, to: number): Promise<void> {
    return this.hold((done) => {
      player.playRange(from, to, done);
      return this.watch(player);
    });
  }

  /** Ends the practice when playback has stopped by itself: otherwise nothing would ever be heard again. */
  private watch(player: KaraokePlayer): () => void {
    // The position may go to and fro around a track that stands still: only getting further counts.
    let furthest = player.position;
    let since = Date.now();
    return every(1000, () => {
      if (player.position > furthest + 0.2) {
        furthest = player.position;
        since = Date.now();
      } else if (Date.now() - since > STALLED_SEC * 1000) this.fail("曲の音が止まりました。もう一度始めてください");
    });
  }

  // --- The whole song ---

  private async whole({ player, parts, judged }: Course & { kind: "whole" }) {
    const { title } = player.song;
    const length = player.duration / player.speed;
    this.set({ topic: title });
    for (let n = 0; n === 0 || this.left === null || this.left > length / 2; n++) {
      if (n) await this.guarded(() => this.rest());
      let from = 0;
      let ended = false;
      await this.guarded(async () => {
        while (!(await this.singOn(player, from, (t) => (from = Math.max(0, t - BACK_SEC))))) await this.waitForVoice();
        ended = true;
      });
      if (!ended) continue; // skipped
      const sung = this.state.sung + 1;
      await this.guarded(async () => {
        const score = judged ? player.rangeScore(0, player.duration) : null;
        const rate = score === null ? "" : `音程正解率${score}%`;
        this.set({ phase: "sung", sung, tally: rate });
        this.sound.chime();
        await this.wait(1);
        if (rate) await this.say(`${rate}。${worstPart(player, parts)}`);
      });
    }
  }

  /** Sings on to the end of the song; false if the singer fell silent. `left` is told where it was left. */
  private async singOn(player: KaraokePlayer, from: number, left: (t: number) => void): Promise<boolean> {
    this.set({ phase: "sing" });
    let heardAt: number | null = null;
    // Left before it got any further, it starts at the same place, and not ever earlier.
    const least = from + BACK_SEC;
    let quiet = 0;
    let before = this.sound.ctx.currentTime;
    const over = await this.hold<boolean>((done) => {
      player.playRange(from, player.duration, () => done(true));
      const unwatch = this.watch(player);
      this.listener = (s) => {
        player.handleSample(s);
        const t = player.position;
        if (s.freq !== null) {
          heardAt = t;
          quiet = 0;
        } else if (player.notes.some((n) => t >= n.start && t < n.end)) quiet += s.time - before;
        before = s.time;
        if (quiet > GONE_SEC) done(false);
      };
      return () => {
        unwatch();
        this.listener = null;
        // Silent, it goes on from the last voice; paused, from where it was.
        left(Math.max(least, quiet > GONE_SEC ? (heardAt ?? 0) : player.position));
      };
    });
    player.stop();
    return over;
  }

  // --- Answers ---

  private count(right: boolean) {
    const now = { sung: this.state.sung + 1, right: this.state.right + (right ? 1 : 0) };
    this.set({ ...now, tally: `一発で合った ${now.right} / ${now.sung}` });
  }

  private async praise(precise: boolean) {
    this.misses = { dir: 0, count: 0 };
    this.set({ phase: "ok" });
    if (precise) this.sound.great();
    else this.sound.pass();
    await this.wait(precise ? 0.9 : 0.7);
  }

  /** Tells which way to go: up if it was too low. Null if it was something else. */
  private async tell(off: number | null) {
    const dir = off === null ? 0 : Math.sign(off);
    this.misses = { dir, count: dir && dir === this.misses.dir ? this.misses.count + 1 : 1 };
    this.set({ phase: dir < 0 ? "low" : dir > 0 ? "high" : "again" });
    if (dir < 0) this.sound.tooLow();
    else if (dir > 0) this.sound.tooHigh();
    else this.sound.again();
    await this.wait(0.55);
    if (dir && this.misses.count === IN_A_ROW) {
      this.misses.count = 0;
      await this.say(dir < 0 ? "低めが続いています。少し上を狙ってください" : "高めが続いています。少し下を狙ってください");
    }
  }

  private async rest() {
    this.set({ phase: "rest" });
    this.sound.chime();
    await this.wait(REST_SEC);
  }

  /** Waits without a sound until the singer is back: a voice for 0.3 s. */
  private async waitForVoice() {
    this.set({ phase: "waiting" });
    if (!this.told) await this.say("待っています。声を出すと再開します");
    this.told = true;
    await this.hold<void>((done) => {
      let since: number | null = null;
      this.listener = (s) => {
        if (s.freq === null) since = null;
        else if (s.time - (since ??= s.time) > 0.3) done();
      };
      return () => (this.listener = null);
    });
    // Let the voice end, so that it is not taken for an answer.
    this.sound.again();
    await this.wait(0.8);
  }

  private async finish() {
    const { sung, right } = this.state;
    this.stopClock();
    const tally = this.course.kind === "whole" ? [`${sung}回、通して歌いました`, this.state.tally && `最後は${this.state.tally}です`].filter(Boolean).join("。") : `${sung}回のうち、${right}回、一発で合いました`;
    this.set({ phase: "done", tally: sung ? tally : "" });
    this.sound.chime();
    await this.wait(1.2);
    await this.say(["終わりです", this.state.tally].filter(Boolean).join("。"));
  }

  // --- Time ---

  /** Waits for something that can be broken off at any moment. */
  private hold<T>(begin: (done: (v: T) => void) => () => void): Promise<T> {
    this.check();
    return new Promise((resolve, reject) => {
      let over = false;
      let end: (() => void) | null = null;
      const finish = (f: () => void) => {
        if (over) return;
        over = true;
        this.cancel = null;
        end?.();
        f();
      };
      this.cancel = () => finish(() => reject(new Interrupt()));
      end = begin((v) => finish(() => resolve(v)));
      if (over) end();
    });
  }

  private wait(sec: number): Promise<void> {
    return this.hold((done) => after(sec * 1000, done));
  }

  private say(text: string): Promise<void> {
    return this.hold((done) => {
      void this.sound.say(text).then(done);
      return () => {};
    });
  }

  private check() {
    if (this.why) throw new Interrupt();
  }

  private set(patch: Partial<HandsFreeState>) {
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }
}

/** Where a song went worst, unless it went well everywhere. */
function worstPart(player: KaraokePlayer, parts: { name: string; start: number; end: number }[]): string {
  const scored = parts.flatMap((p) => {
    const score = player.rangeScore(p.start, p.end);
    return score === null || score >= PHRASE_OK ? [] : [{ name: p.name, score }];
  });
  const worst = scored.sort((a, b) => a.score - b.score)[0];
  return worst ? `いちばん外したのは、「${worst.name}」の所です` : "";
}
