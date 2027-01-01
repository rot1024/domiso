import type { PitchTracker } from "../pitch";
import type { KaraokePlayer } from "./player";
import { songKey, type Take, type TakePoint } from "./take";

/** Records your voice alongside the pitch, so the take can be replayed against the song. */
export class TakeRecorder {
  private recorder: MediaRecorder;
  private chunks: Blob[] = [];
  /** AudioContext time at which the recording started. */
  private start: number;
  private points: TakePoint[] = [];
  private done = false;

  constructor(
    ctx: AudioContext,
    tracker: PitchTracker,
    private player: KaraokePlayer,
    /** The part that is sung, if it is not the whole song. */
    private part: { start: number; end: number } | null = null,
  ) {
    this.start = ctx.currentTime;
    this.recorder = new MediaRecorder(tracker.stream);
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.recorder.onstart = () => (this.start = ctx.currentTime);
    this.recorder.start(1000);
    // The detector reports a frame about 20 ms after its middle; the recording has it at the real time.
    player.onPoint = (p) => this.points.push({ t: p.t, m: p.midi, r: p.ctxTime - 0.02 - this.start });
  }

  /** Stops the recording; the take, if anything was sung and it was not finished before. */
  async finish(): Promise<Take | null> {
    if (this.done) return null;
    this.done = true;
    const { recorder, points, chunks } = this;
    const { song } = this.player;
    // Scored now, over what was actually sung: going back to sing again would clear it.
    const last = points.at(-1);
    const from = this.part?.start ?? points.reduce((t, p) => Math.min(t, p.t), Infinity);
    const score = (last && this.player.rangeScore(from, Math.min(last.t, this.part?.end ?? Infinity))) ?? 0;
    const stopped = new Promise<void>((r) => (recorder.onstop = () => r()));
    if (recorder.state !== "inactive") {
      recorder.stop();
      await stopped;
    }
    const voiced = points.filter((p) => p.m !== null).length * 0.025;
    if (voiced < 2 || !chunks.length) return null;
    const mime = recorder.mimeType || chunks[0].type;
    return {
      id: crypto.randomUUID(),
      songKey: songKey(song),
      title: song.title,
      created: new Date().toISOString(),
      mime,
      audio: new Blob(chunks, { type: mime }),
      points,
      score,
    };
  }
}
