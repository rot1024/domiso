import type { PitchSample } from "../pitch";
import { centsOff, freqToMidi, midiToFreq } from "../theory";
import { doOf, keyAt, notesDo, solfa, songKeys, syllable, type Syllable } from "./key";
import { MELODY_ATTACK, MELODY_PARTIALS, melodyRelease } from "./melody";
import { noteAt, type Song, type SongNote } from "./song";
import { every } from "../ticking";
import { renderSyllable, syllableLead } from "./voice";

/** What plays while you sing; any combination. */
export interface Playback {
  /** The backing track. */
  inst: boolean;
  /** The reference singer's recording. */
  voice: boolean;
  /** A synthesized guide melody played from the bars. */
  melody: boolean;
  /** The original song (vocals and backing together). */
  original: boolean;
  /** A synthetic voice singing the bars' names (ドレミ). */
  solfa?: boolean;
  /** Your own recorded take (replay). */
  mine?: boolean;
  /** Put your take on the left and the reference voice on the right, to hear the difference. */
  split?: boolean;
}

/**
 * Audio elements rather than decoded buffers: they change speed while keeping pitch (preservesPitch),
 * and long songs don't have to be decoded into memory.
 */
export interface Tracks {
  /** The reference singer (the original vocal recording, or a separated vocal track). */
  voice: HTMLAudioElement | null;
  /** Where song time 0 is in the voice file, when silence at its start was skipped. */
  voiceOffset: number;
  /** The backing track. */
  inst: HTMLAudioElement | null;
  /** The original song, on the same timeline. */
  original: HTMLAudioElement | null;
  /** Your own take rendered onto the song timeline (replay only). */
  mine?: HTMLAudioElement | null;
  /** Where song time 0 is in the take, to fine-tune its alignment. */
  mineOffset?: number;
  /** Song seconds per second of the take (the speed it was sung at). */
  mineSpeed?: number;
}

/** A sound the player can play, each with its own volume. */
export type Channel = "original" | "inst" | "voice" | "melody" | "solfa" | "mine";
/** Volume per channel on top of the built-in balance: 1 is as is, 0 is silent. */
export type Volumes = Partial<Record<Channel, number>>;

/** One pitch sample of the singer, for recording a take: song time, raw MIDI pitch, AudioContext time. */
export interface SungPoint {
  t: number;
  midi: number | null;
  ctxTime: number;
}

interface ActiveTrack {
  el: HTMLAudioElement;
  /** Where song time 0 is in this element's media. */
  offset: number;
  /** Media seconds per song second (1 except for a take sung at another speed). */
  rate: number;
  gain: GainNode;
  /** The track's gain before the user's volume: 0 when muted, lower for a voice under the backing. */
  base: number;
  kind: "original" | "inst" | "voice" | "mine";
}

/** Elements further than this from the master clock are moved back in line. */
const RESYNC_SEC = 0.06;
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 1.5;

/** With the backing track also playing, the reference voice is a guide, so it sits lower. */
const VOICE_GAIN_UNDER_INST = 0.5;
const MELODY_GAIN = 0.22;
const SOLFA_GAIN = 0.9;

export interface PlayerOptions {
  play: Playback;
  /** Builds the backing and the voice next to the original too, for setMix to choose between them. */
  every?: boolean;
  /** Shift of the reference melody in octaves (e.g. -1 to sing a female part an octave down). */
  octave: number;
  tolerance: number;
  octaveFree: boolean;
  /** Extra delay compensation in seconds on top of what the browser reports. */
  extraLatency: number;
  /** Playback speed; 1 is normal. Pitch stays the same. */
  speed: number;
  /** Name notes with C as do instead of following the song's key. */
  fixedDo?: boolean;
  /** Whenever the guide melody is asked for, sing it in solfège instead (practice plans). */
  solfaGuide?: boolean;
  /** The user's volume for each channel. */
  volumes?: Volumes;
}

export interface NoteStat {
  /** Samples taken while the note was due. */
  total: number;
  /** Samples within tolerance. */
  hit: number;
  /** Sum and count of deviations of samples near the note (within 1.5 semitones), for bias. */
  devSum: number;
  devCount: number;
}

export interface KaraokeResult {
  /** Duration-weighted share of time in tune, 0-100. */
  score: number;
  notesHit: number;
  notesTotal: number;
  /** Mean deviation in cents while near the note; negative means flat. */
  bias: number | null;
}

/** Reaching this share of a note's time in tune counts the note as hit. */
const NOTE_HIT_RATIO = 0.5;

/** Plays a song (or a guide tone made from its notes) and scores the singer against it. */
export class KaraokePlayer {
  /**
   * The reference notes after the octave shift, in the recording's own tuning (midi may be fractional):
   * singing along with a recording that sits 15 cents sharp shouldn't be marked 15 cents off.
   */
  notes: SongNote[] = [];
  stats: NoteStat[] = [];
  /** Each note's movable-do name (ド, ミ♭, …) and the syllable sung for it. */
  names: string[] = [];
  syllables: Syllable[] = [];
  /** The singer's pitch over song time. */
  trace: { t: number; midi: number | null }[] = [];
  onEnd: () => void = () => {};
  /** Called for every scored pitch sample (raw pitch, before any octave folding). */
  onPoint: (p: SungPoint) => void = () => {};
  /** The same, for the record of how notes are sung. */
  onHeard: (p: SungPoint) => void = () => {};
  /** End of the range being played by playRange, and what to do there. */
  private range: { end: number; done: () => void } | null = null;

  /** Song time `pos` was at AudioContext time `ctx`; position runs on from there at `speed`. */
  private anchor = { ctx: 0, pos: 0 };
  private pausedAt = 0;
  private playing = false;
  private speedValue: number;
  /** Tracks that play this session; the first is the master clock. */
  private active: ActiveTrack[] = [];
  private melodyOut: GainNode | null = null;
  private melodyOn: boolean;
  private scheduledUntil = 0;
  private solfaOut: GainNode | null = null;
  private solfaOn: boolean;
  private solfaUntil = 0;
  private stopTimer = () => {};
  private volumes: Volumes;

  constructor(
    private ctx: AudioContext,
    public song: Song,
    tracks: Tracks,
    private opts: PlayerOptions,
  ) {
    this.takeNotes();
    this.speedValue = opts.speed;
    this.volumes = { ...opts.volumes };

    const { play } = opts;
    // The original already contains backing and voice, so it replaces them.
    const originalOn = play.original && !!tracks.original;
    const replaced = originalOn && !opts.every;
    const instOn = play.inst && !!tracks.inst && !replaced;
    const voiceOn = play.voice && !!tracks.voice && !replaced;
    const split = !!play.split;
    if (originalOn) this.addTrack("original", tracks.original!, 0, 1, split ? 1 : 0);
    if (instOn) this.addTrack("inst", tracks.inst!, 0, 1);
    if (voiceOn) this.addTrack("voice", tracks.voice!, tracks.voiceOffset, instOn ? VOICE_GAIN_UNDER_INST : 1, split ? 1 : 0);
    if (play.mine && tracks.mine) {
      this.addTrack("mine", tracks.mine, tracks.mineOffset ?? 0, 1, split ? -1 : 0, 1 / (tracks.mineSpeed ?? 1));
    }
    // Without the reference recording, a guide (tone or solfège) carries the tune instead.
    const guide = play.melody || (play.voice && !tracks.voice && !originalOn && !play.solfa);
    this.melodyOn = guide && !opts.solfaGuide;
    this.solfaOn = !!play.solfa || (guide && !!opts.solfaGuide);
  }

  private takeNotes() {
    const { song, opts } = this;
    const shift = 12 * opts.octave + song.offsetCents / 100;
    this.notes = song.notes.map((n) => ({ ...n, midi: n.midi + shift }));
    this.stats = this.notes.map(() => ({ total: 0, hit: 0, devSum: 0, devCount: 0 }));
    const dos = notesDo(song, !!opts.fixedDo);
    this.names = song.notes.map((n, i) => solfa(n.midi, dos[i]));
    this.syllables = song.notes.map((n, i) => syllable(n.midi, dos[i]));
  }

  /** Goes on with corrected notes of the same song, during playback too. Scores start over. */
  setSong(song: Song) {
    const was = { notes: this.notes, syllables: this.syllables };
    this.song = song;
    this.takeNotes();
    const same =
      was.notes.length === this.notes.length &&
      was.notes.every((n, i) => {
        const m = this.notes[i];
        return n.start === m.start && n.end === m.end && n.midi === m.midi && was.syllables[i] === this.syllables[i];
      });
    if (same || !this.playing) return; // words alone change nothing of what is heard
    if (this.melodyOut) this.startMelody();
    if (this.solfaOut) this.startSolfa();
    this.tick();
  }

  private addTrack(kind: ActiveTrack["kind"], el: HTMLAudioElement, offset: number, gain: number, pan = 0, rate = 1) {
    // Routed through a gain node: element.volume is read-only on iOS.
    const g = this.ctx.createGain();
    g.gain.value = gain * this.volume(kind);
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    this.ctx.createMediaElementSource(el).connect(g).connect(p).connect(this.ctx.destination);
    el.preservesPitch = true;
    this.active.push({ el, offset, rate, gain: g, base: gain, kind });
  }

  private volume(c: Channel): number {
    return this.volumes[c] ?? 1;
  }

  /** What is playing, for a volume control per sound. */
  get channels(): Channel[] {
    const order: Channel[] = ["original", "inst", "voice", "melody", "solfa", "mine"];
    const on = new Set<Channel>(this.active.map((t) => t.kind));
    if (this.melodyOn) on.add("melody");
    if (this.solfaOn) on.add("solfa");
    return order.filter((c) => on.has(c));
  }

  /** Whether the melody can be heard now, in whatever sound. */
  get guided(): boolean {
    const tracks = this.active.some((t) => (t.kind === "original" || t.kind === "voice") && t.base > 0 && this.volume(t.kind) > 0);
    return tracks || (this.melodyOn && this.volume("melody") > 0) || (this.solfaOn && this.volume("solfa") > 0);
  }

  /** Changes one channel's volume, during playback too. */
  setVolume(c: Channel, v: number) {
    this.volumes[c] = v;
    for (const t of this.active) if (t.kind === c) t.gain.gain.value = t.base * v;
    if (c === "melody" && this.melodyOut) this.melodyOut.gain.value = MELODY_GAIN * v;
    if (c === "solfa" && this.solfaOut) this.solfaOut.gain.value = SOLFA_GAIN * v;
  }

  /**
   * Turns the original, backing, reference voice and guide melody on or off without rebuilding: the tracks keep
   * running (muted), so playback can start again without a tap on iOS. Only tracks the player was
   * built with can be turned on. `fullVoice` keeps the voice as loud as it is in the song, next to the backing.
   */
  setMix(mix: { voice: boolean; inst: boolean; melody: boolean; solfa?: boolean; original?: boolean; fullVoice?: boolean }) {
    const instOn = mix.inst && this.active.some((t) => t.kind === "inst");
    for (const t of this.active) {
      if (t.kind === "original") t.base = mix.original ? 1 : 0;
      if (t.kind === "inst") t.base = mix.inst ? 1 : 0;
      if (t.kind === "voice") t.base = mix.voice ? (instOn && !mix.fullVoice ? VOICE_GAIN_UNDER_INST : 1) : 0;
      t.gain.gain.value = t.base * this.volume(t.kind);
    }
    const guide = mix.melody || (mix.voice && !this.active.some((t) => t.kind === "voice") && !mix.solfa);
    const melodyWas = this.melodyOn;
    const solfaWas = this.solfaOn;
    this.melodyOn = guide && !this.opts.solfaGuide;
    this.solfaOn = !!mix.solfa || (guide && !!this.opts.solfaGuide);
    if (this.playing && this.melodyOn && !melodyWas) this.startMelody();
    if (this.playing && !this.melodyOn && melodyWas) {
      this.melodyOut?.disconnect();
      this.melodyOut = null;
    }
    if (this.playing && this.solfaOn && !solfaWas) this.startSolfa();
    if (this.playing && !this.solfaOn && solfaWas) {
      this.solfaOut?.disconnect();
      this.solfaOut = null;
    }
  }

  get speed(): number {
    return this.speedValue;
  }

  /** Changes the speed during playback; the guide melody is rescheduled to match. */
  set speed(v: number) {
    const s = Math.max(MIN_SPEED, Math.min(MAX_SPEED, v));
    if (this.playing) this.anchor = { ctx: this.ctx.currentTime, pos: this.position };
    this.speedValue = s;
    for (const t of this.active) t.el.playbackRate = s * t.rate;
    if (this.playing && (this.melodyOut || this.solfaOut)) {
      if (this.melodyOut) this.startMelody();
      if (this.solfaOut) this.startSolfa();
      this.tick();
    }
  }

  get duration(): number {
    return this.song.duration;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Current song time in seconds, as heard by the singer. */
  get position(): number {
    if (!this.playing) return this.pausedAt;
    return Math.min(this.duration, this.anchor.pos + (this.ctx.currentTime - this.anchor.ctx) * this.speedValue);
  }

  /**
   * Time between a sound leaving the speakers and the matching pitch sample arriving: output latency,
   * plus about half the analysis window, plus the user's own correction.
   */
  private get latency(): number {
    const out = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return out + 0.03 + this.opts.extraLatency;
  }

  play() {
    if (this.playing) return;
    if (this.pausedAt >= this.duration) this.seek(0);
    this.playing = true;
    this.anchor = { ctx: this.ctx.currentTime, pos: this.pausedAt };
    for (const t of this.active) {
      t.el.playbackRate = this.speedValue * t.rate;
      if (this.isOver(t, this.pausedAt)) continue; // playing it would start it over
      t.el.currentTime = t.offset + this.pausedAt * t.rate;
      void t.el.play();
    }
    if (this.melodyOn) this.startMelody();
    if (this.solfaOn) this.startSolfa();
    this.stopTimer = every(100, () => this.tick());
    this.tick();
  }

  /** Whether a track is shorter than the song and has nothing left to play at song time `pos`. */
  private isOver(t: ActiveTrack, pos: number): boolean {
    return t.offset + pos * t.rate >= t.el.duration; // false while the duration is not known (NaN)
  }

  /** (Re)creates the melody bus; anything already scheduled on the old one goes silent with it. */
  private startMelody() {
    this.melodyOut?.disconnect();
    this.melodyOut = this.ctx.createGain();
    this.melodyOut.gain.value = MELODY_GAIN * this.volume("melody");
    this.melodyOut.connect(this.ctx.destination);
    this.scheduledUntil = this.position;
  }

  /** Like startMelody, for the solfège voice. */
  private startSolfa() {
    this.solfaOut?.disconnect();
    this.solfaOut = this.ctx.createGain();
    this.solfaOut.gain.value = SOLFA_GAIN * this.volume("solfa");
    this.solfaOut.connect(this.ctx.destination);
    this.solfaUntil = this.position;
  }

  pause() {
    if (!this.playing) return;
    this.pausedAt = Math.min(this.position, this.duration);
    this.playing = false;
    this.stopOutput();
  }

  seek(t: number) {
    const wasPlaying = this.playing;
    this.pause();
    this.pausedAt = Math.max(0, Math.min(t, this.duration));
    // Going back means singing that part again, so forget what was scored from there on.
    this.trace = this.trace.filter((p) => p.t < this.pausedAt);
    this.notes.forEach((n, i) => {
      if (n.end > this.pausedAt) this.stats[i] = { total: 0, hit: 0, devSum: 0, devCount: 0 };
    });
    if (wasPlaying) this.play();
  }

  stop() {
    this.range = null;
    this.pause();
  }

  /**
   * Plays song time [from, to) and calls `done` at the end (paused there). Scores inside the range are
   * cleared first, so each attempt is scored on its own.
   */
  playRange(from: number, to: number, done: () => void) {
    this.pause();
    this.range = null;
    this.clearScores(from, to);
    this.pausedAt = Math.max(0, Math.min(from, this.duration));
    this.range = { end: Math.min(to, this.duration), done };
    this.play();
  }

  /** Forgets scores and sung pitch inside [from, to). */
  clearScores(from: number, to: number) {
    this.trace = this.trace.filter((p) => p.t < from || p.t >= to);
    this.notes.forEach((n, i) => {
      if (n.end > from && n.start < to) this.stats[i] = { total: 0, hit: 0, devSum: 0, devCount: 0 };
    });
  }

  private stopOutput() {
    this.stopTimer();
    for (const t of this.active) t.el.pause();
    // Disconnecting the melody bus silences every oscillator already scheduled on it.
    this.melodyOut?.disconnect();
    this.melodyOut = null;
    this.solfaOut?.disconnect();
    this.solfaOut = null;
  }

  private tick() {
    this.syncToMedia();
    const pos = this.position;
    if (this.range && pos >= this.range.end) {
      const { end, done } = this.range;
      this.range = null;
      this.pause();
      this.pausedAt = end;
      done();
      return;
    }
    if (pos >= this.duration) {
      this.pause();
      this.pausedAt = this.duration;
      this.onEnd();
      return;
    }
    if (this.melodyOut) this.scheduleMelody(pos + 1);
    if (this.solfaOut) this.scheduleSolfa(pos + 1);
  }

  /**
   * Keeps the clock on the master track (media clocks drift, and playback takes a moment to start: the
   * bars wait for it) and pulls the other tracks back in line when they wander.
   */
  private syncToMedia() {
    // A track that has ended stands still: following it would hold the song there.
    const on = this.active.filter((t) => !t.el.error && !t.el.ended && !this.isOver(t, this.position));
    // One that is heard, so that it is never the one to be moved.
    const master = on.find((t) => t.base > 0) ?? on[0];
    if (!master || !this.playing) return;
    const songPos = (t: ActiveTrack) => (t.el.currentTime - t.offset) / t.rate;
    const mediaPos = songPos(master);
    if (Math.abs(mediaPos - this.position) > 0.03) this.anchor = { ctx: this.ctx.currentTime, pos: mediaPos };
    for (const t of on) {
      if (t !== master && Math.abs(songPos(t) - mediaPos) > RESYNC_SEC) t.el.currentTime = t.offset + mediaPos * t.rate;
    }
  }

  /** AudioContext time at which song time `pos` will be heard, at the current speed. */
  private ctxTimeOf(pos: number): number {
    return this.ctx.currentTime + (pos - this.position) / this.speedValue;
  }

  /**
   * Schedules guide-melody notes starting before `until` (song time). A soft flute-like tone (sine plus a
   * quiet octave) stays clear on top of a band without sounding like the singer.
   */
  private scheduleMelody(until: number) {
    const out = this.melodyOut!;
    for (const n of this.notes) {
      if (n.start < this.scheduledUntil || n.start >= until) continue;
      const at = Math.max(this.ctx.currentTime, this.ctxTimeOf(n.start));
      const end = this.ctxTimeOf(n.end);
      if (end <= at) continue;
      const release = melodyRelease(end - at);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(1, at + MELODY_ATTACK);
      g.gain.setValueAtTime(1, end - release);
      g.gain.linearRampToValueAtTime(0, end);
      g.connect(out);
      for (const [mult, level] of MELODY_PARTIALS) {
        const osc = this.ctx.createOscillator();
        osc.frequency.value = midiToFreq(n.midi) * mult;
        const lv = this.ctx.createGain();
        lv.gain.value = level;
        osc.connect(lv).connect(g);
        osc.start(at);
        osc.stop(end + 0.02);
      }
    }
    this.scheduledUntil = until;
  }

  /**
   * Sings the notes starting before `until` (song time) in solfège, each rendered for the current speed:
   * the consonant keeps its natural length and comes just before the note, the vowel fills the note.
   */
  private scheduleSolfa(until: number) {
    const out = this.solfaOut!;
    const rate = this.ctx.sampleRate;
    this.notes.forEach((n, i) => {
      if (n.start < this.solfaUntil || n.start >= until) return;
      const vowelAt = this.ctxTimeOf(n.start);
      const end = this.ctxTimeOf(n.end);
      if (end <= this.ctx.currentTime) return;
      const s = this.syllables[i];
      const samples = renderSyllable(s, n.midi, end - vowelAt, rate, i + 1);
      const buf = this.ctx.createBuffer(1, samples.length, rate);
      buf.copyToChannel(samples, 0);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(out);
      const at = vowelAt - syllableLead(s);
      // A note already under way starts partway in.
      const late = Math.max(0, this.ctx.currentTime - at);
      src.start(at + late, late);
    });
    this.solfaUntil = until;
  }

  handleSample(s: PitchSample) {
    if (!this.playing) return;
    // The sample was heard `latency` seconds of real time before it arrived; at speed s that is s times as
    // much song time.
    const t = this.position - (this.ctx.currentTime - s.time + this.latency) * this.speedValue;
    if (t < 0) return;
    const point = { t, midi: s.freq === null ? null : freqToMidi(s.freq), ctxTime: s.time };
    this.onPoint(point);
    this.onHeard(point);
    this.score(t, s.freq);
  }

  /** Scores one pitch sample at song time `t` and adds it to the trace. */
  private score(t: number, freq: number | null) {
    const i = noteAt(this.notes, t);
    let midi = freq === null ? null : freqToMidi(freq);
    if (i >= 0) {
      const target = this.notes[i].midi;
      const st = this.stats[i];
      st.total++;
      if (freq !== null) {
        const dev = centsOff(freq, target, this.opts.octaveFree);
        if (Math.abs(dev) <= this.opts.tolerance) st.hit++;
        if (Math.abs(dev) <= 150) {
          st.devSum += dev;
          st.devCount++;
        }
        // Draw the voice in the reference octave when octaves don't matter.
        if (this.opts.octaveFree) midi = target + dev / 100;
      }
    }
    this.trace.push({ t, midi });
  }

  /** Replays a recorded take's pitch through the scoring, for replay mode. */
  loadTrace(points: { t: number; midi: number | null }[]) {
    this.trace = [];
    this.stats.forEach((_, i) => (this.stats[i] = { total: 0, hit: 0, devSum: 0, devCount: 0 }));
    for (const p of points) this.score(p.t, p.midi === null ? null : midiToFreq(p.midi));
  }

  /** Duration-weighted share in tune (0-100) of the notes inside [from, to), or null if none were sung. */
  rangeScore(from: number, to: number): number | null {
    let weighted = 0;
    let total = 0;
    let any = false;
    this.notes.forEach((n, i) => {
      if (n.start < from || n.start >= to) return;
      const st = this.stats[i];
      if (st.total) any = true;
      weighted += (st.total ? st.hit / st.total : 0) * (n.end - n.start);
      total += n.end - n.start;
    });
    return any && total ? Math.round((weighted / total) * 100) : null;
  }

  /** The note in [from, to) sung worst, with its mean deviation in cents (null if never near it). */
  worstNote(from: number, to: number): { index: number; ratio: number; bias: number | null } | null {
    let worst: { index: number; ratio: number; bias: number | null } | null = null;
    this.notes.forEach((n, i) => {
      if (n.start < from || n.start >= to) return;
      const st = this.stats[i];
      const ratio = st.total ? st.hit / st.total : 0;
      if (!worst || ratio < worst.ratio) worst = { index: i, ratio, bias: st.devCount ? st.devSum / st.devCount : null };
    });
    return worst;
  }

  /** Deviation in cents from the note due at song time `t`, or null. */
  deviationAt(freq: number, t: number): { note: SongNote; index: number; cents: number } | null {
    const i = noteAt(this.notes, t - this.latency * this.speedValue);
    if (i < 0) return null;
    return { note: this.notes[i], index: i, cents: centsOff(freq, this.notes[i].midi, this.opts.octaveFree) };
  }

  result(): KaraokeResult {
    let weighted = 0;
    let totalDur = 0;
    let notesHit = 0;
    let devSum = 0;
    let devCount = 0;
    this.notes.forEach((n, i) => {
      const st = this.stats[i];
      const ratio = st.total ? st.hit / st.total : 0;
      weighted += ratio * (n.end - n.start);
      totalDur += n.end - n.start;
      if (ratio >= NOTE_HIT_RATIO) notesHit++;
      devSum += st.devSum;
      devCount += st.devCount;
    });
    return {
      score: totalDur ? Math.round((weighted / totalDur) * 100) : 0,
      notesHit,
      notesTotal: this.notes.length,
      bias: devCount >= 20 ? devSum / devCount : null,
    };
  }

  /** Share of a note's time sung in tune so far, or null if it hasn't been reached. */
  noteRatio(i: number): number | null {
    const st = this.stats[i];
    return st.total ? st.hit / st.total : null;
  }

  /** Pitch class of do at song time `t`. */
  doAt(t: number): number {
    return this.opts.fixedDo ? 0 : doOf(keyAt(songKeys(this.song), t));
  }

  midiOfContour(index: number): number | null {
    const m = this.song.contour[index];
    return m === null || m === undefined ? null : m + 12 * this.opts.octave;
  }
}
