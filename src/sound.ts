import { CacheStorage, SplendidGrandPiano } from "smplr";
import { midiToFreq } from "./theory";

/** Piano playback, feedback sounds and speech. All timing is in AudioContext seconds. */
export class Sound {
  private piano: ReturnType<typeof SplendidGrandPiano> | null = null;
  private out: GainNode;
  private tones = new Set<GainNode>();
  /** Notes of the piano that are not over, also those yet to come, which stopping the piano would not take back. */
  private notes: { end: number; stop: () => void }[] = [];
  speech = true;

  constructor(readonly ctx: AudioContext) {
    this.out = ctx.createGain();
    this.out.connect(ctx.destination);
  }

  /** Loads the sampled piano. Falls back to a synth tone if the samples cannot be fetched. */
  async loadPiano(notes: number[], onProgress?: (loaded: number, total: number) => void) {
    try {
      const piano = SplendidGrandPiano(this.ctx, {
        destination: this.out,
        storage: new CacheStorage(),
        notesToLoad: { notes },
        onLoadProgress: (p) => onProgress?.(p.loaded, p.total),
      });
      await piano.ready;
      this.piano = piano;
    } catch (e) {
      console.warn("piano samples unavailable, using synth", e);
    }
  }

  playNote(midi: number, at = this.ctx.currentTime, duration = 1.2, velocity = 80) {
    if (this.piano) {
      // A sung pitch lies between the keys.
      const note = Math.round(midi);
      const stop = this.piano.start({ note, detune: (midi - note) * 100, time: at, duration, velocity });
      this.notes = [...this.notes.filter((n) => n.end > this.ctx.currentTime), { end: at + duration, stop: () => stop() }];
    } else {
      this.tone(midiToFreq(midi), at, duration, 0.25, "triangle");
    }
  }

  playChord(midis: number[], at = this.ctx.currentTime, duration = 1.6) {
    for (const m of midis) this.playNote(m, at, duration, 65);
  }

  stopAll() {
    for (const n of this.notes) n.stop();
    this.notes = [];
    this.piano?.stop();
    for (const g of this.tones) g.disconnect();
    this.tones.clear();
  }

  /** Short cue that tells the singer to start. */
  cue(at = this.ctx.currentTime) {
    this.tone(1760, at, 0.08, 0.12, "sine");
  }

  pass(at = this.ctx.currentTime) {
    this.tone(1318.5, at, 0.12, 0.15, "sine");
    this.tone(1760, at + 0.1, 0.25, 0.15, "sine");
  }

  /** Better than it had to be. */
  great(at = this.ctx.currentTime) {
    [1318.5, 1760, 2637].forEach((f, i) => this.tone(f, at + i * 0.1, i === 2 ? 0.4 : 0.12, 0.14, "sine"));
  }

  /** Goes up: that is where the voice has to go. */
  tooLow(at = this.ctx.currentTime) {
    this.tone(330, at, 0.35, 0.16, "triangle", 523);
  }

  tooHigh(at = this.ctx.currentTime) {
    this.tone(523, at, 0.35, 0.16, "triangle", 330);
  }

  /** Once more, without a direction. */
  again(at = this.ctx.currentTime) {
    for (const t of [0, 0.14]) this.tone(660, at + t, 0.08, 0.12, "triangle");
  }

  /** Something is over. */
  chime(at = this.ctx.currentTime) {
    [1046.5, 784, 1046.5].forEach((f, i) => this.tone(f, at + i * 0.22, 0.5, 0.12, "sine"));
  }

  /** Quiet, high and short so it doesn't disturb singing (and is above the pitch detector's range). */
  ping(at = this.ctx.currentTime) {
    this.tone(2637, at, 0.07, 0.06, "sine");
  }

  fail(at = this.ctx.currentTime) {
    this.tone(220, at, 0.3, 0.15, "square");
  }

  /** Plays the pitch the user sang, then the correct pitch, so they can hear the gap. */
  compare(sungFreq: number, targetMidi: number, at = this.ctx.currentTime): number {
    this.tone(sungFreq, at, 0.6, 0.22, "sine");
    this.tone(midiToFreq(targetMidi), at + 0.75, 0.6, 0.22, "sine");
    return at + 1.4;
  }

  tone(freq: number, at: number, duration: number, gain: number, type: OscillatorType, to = freq) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    osc.frequency.linearRampToValueAtTime(to, at + duration);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain, at + 0.01);
    g.gain.setValueAtTime(gain, at + Math.max(0.01, duration - 0.05));
    g.gain.linearRampToValueAtTime(0, at + duration);
    osc.connect(g).connect(this.out);
    this.tones.add(g);
    osc.onended = () => this.tones.delete(g);
    osc.start(at);
    osc.stop(at + duration + 0.02);
  }

  /** Speaks Japanese text and resolves when done (or immediately when speech is off). */
  say(text: string): Promise<void> {
    if (!this.speech || !("speechSynthesis" in window)) return Promise.resolve();
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "ja-JP";
      u.rate = 1.2;
      u.onend = () => resolve();
      u.onerror = () => resolve();
      // Some engines never fire onend; don't let that stall the session.
      setTimeout(resolve, 600 + text.length * 250);
      speechSynthesis.speak(u);
    });
  }

  /** iOS only allows speech after it has been started inside a user gesture. */
  unlockSpeech() {
    if ("speechSynthesis" in window) speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  }
}
