import { useEffect, useRef, useState } from "react";
import { keepAwake, openPlayback } from "../audio";
import { Check, clock, Seek, Slider, Speed, Time, useLive, Volumes } from "../controls";
import { go } from "../nav";
import { median } from "../pitch";
import { getPrefs, sawTake, setPrefs, usePrefs } from "../prefs";
import type { Sound } from "../sound";
import { midiToFreq } from "../theory";
import { voiceOffset } from "./files";
import { Graph } from "./Graph";
import { openLesson } from "./Lesson";
import { getLibrary, storedChanged } from "./library";
import { makePlan, type Plan, type PlanPhrase } from "./plan";
import { KaraokePlayer } from "./player";
import { noteAt } from "./song";
import { takeOnTimeline, type Take } from "./take";
import { savePlan } from "./takes-db";

interface Loop {
  a: number | null;
  b: number | null;
}
const NO_LOOP: Loop = { a: null, b: null };
const MIXER = [
  ["rMine", "自分の声"],
  ["rVoice", "お手本の声"],
  ["rInst", "伴奏"],
  ["rMelody", "ガイドメロディ"],
  ["rSolfa", "ドレミの声"],
  ["rSplit", "左右に分ける（左: 自分、右: お手本）"],
] as const;

/** Plays a take against the song. */
export function Replay({ take }: { take: Take }) {
  const prefs = usePrefs();
  const [player, setPlayer] = useState<KaraokePlayer | null>(null);
  const [message, setMessage] = useState("読み込み中…");
  const [dragged, setDragged] = useState<number | null>(null);
  const [loop, setLoop] = useState<Loop>(NO_LOOP);
  /** Phrases and weak spots found in this take; becomes a practice plan on request. */
  const [plan, setPlan] = useState<Plan | null>(null);
  const playing = useLive(() => !!player?.isPlaying);
  const sound = useRef<Sound | null>(null);
  /** The take laid on the song, and the speed it was sung at; replay starts there so your voice plays naturally. */
  const mine = useRef<{ url: string; speed: number } | null>(null);
  const current = useRef<KaraokePlayer | null>(null);
  const building = useRef(0);
  useEffect(() => sawTake(take.id), [take]);
  const trace = () => take.points.map((p) => ({ t: p.t, midi: p.m }));

  /** Recreates the player with the current mixer settings (an audio element feeds Web Audio only once). */
  const rebuild = async () => {
    const { song, files } = getLibrary();
    if (!mine.current || !song) return;
    const own = ++building.current;
    const voice = files.media(song.vocalsFile ?? song.audioName);
    const inst = files.media(song.instFile);
    const mineEl = new Audio(mine.current.url);
    mineEl.preload = "auto";
    await Promise.all([voice?.unlocked, inst?.unlocked]);
    const { ctx } = await openPlayback();
    if (own !== building.current) return; // changed again meanwhile, or closed
    const before = current.current;
    const p = getPrefs();
    const made = new KaraokePlayer(
      ctx,
      song,
      {
        voice: voice?.el ?? null,
        voiceOffset: voiceOffset(song),
        inst: inst?.el ?? null,
        original: null,
        mine: mineEl,
        mineOffset: p.rOffsetMs / 1000,
        mineSpeed: mine.current.speed,
      },
      {
        play: { inst: p.rInst, voice: p.rVoice, melody: p.rMelody, solfa: p.rSolfa, original: false, mine: p.rMine, split: p.rSplit },
        octave: p.octave,
        tolerance: p.tolerance,
        octaveFree: p.octaveFree,
        extraLatency: 0,
        speed: p.rSpeed,
        fixedDo: p.fixedDo,
        volumes: p.volumes,
      },
    );
    const [at, on] = [before?.position ?? 0, !!before?.isPlaying];
    before?.stop();
    made.seek(at);
    made.loadTrace(trace()); // after seeking, which clears it from there on
    current.current = made;
    setPlayer(made);
    setPlan((old) => old ?? makePlan(song, made.notes, take.points, { octave: p.octave, tolerance: p.tolerance, names: made.names }));
    if (on) play(made, loop);
  };

  useEffect(() => {
    const open = async () => {
      const { song } = getLibrary();
      if (!song) return;
      const own = building.current;
      const a = await openPlayback();
      sound.current = a.sound;
      const laid = await takeOnTimeline(take, a.ctx, song.duration);
      if (own !== building.current) return;
      mine.current = { url: URL.createObjectURL(laid.wav), speed: laid.speed };
      setPrefs({ rSpeed: laid.speed });
      setMessage("線をタップすると、その音の「自分の声 → 正しい音」を聞き比べられます");
      keepAwake(true);
      await rebuild();
    };
    open().catch((e) => setMessage(`テイクを開けませんでした: ${e instanceof Error ? e.message : e}`));
    return () => {
      building.current++;
      current.current?.stop();
      if (mine.current) URL.revokeObjectURL(mine.current.url);
      keepAwake(false);
    };
  }, []);

  /** Plays, looping between A and B when both are set. */
  const play = (p: KaraokePlayer, { a, b }: Loop) => {
    if (a === null || b === null || b <= a) return p.play();
    // Range playback clears scores in the range; replay keeps the take's, so reload them each pass.
    const pass = (start: number) => {
      p.playRange(start, b, () => pass(a));
      p.loadTrace(trace());
    };
    pass(p.position >= a && p.position < b ? p.position : a);
  };
  /** The take's pitch stays, unlike when singing, where going back means singing that part again. */
  const seek = (t: number) => {
    player?.seek(t);
    player?.loadTrace(trace());
  };
  const toggle = () => {
    if (!player) return;
    if (player.isPlaying) return player.stop();
    if (player.position >= player.duration) seek(0);
    play(player, loop);
  };
  const mark = (which: "a" | "b") => {
    if (!player) return;
    let next = { ...loop, [which]: player.position };
    if (next.a !== null && next.b !== null && next.b < next.a) next = { a: next.b, b: next.a };
    setLoop(next);
    if (player.isPlaying && next.a !== null && next.b !== null) play(player, next);
  };
  const clearLoop = () => {
    setLoop(NO_LOOP);
    if (!player?.isPlaying) return;
    player.stop();
    player.play();
  };
  const loopPhrase = (ph: PlanPhrase) => {
    if (!player) return;
    const next = { a: Math.max(0, ph.start - 0.5), b: ph.end + 0.3 };
    setLoop(next);
    player.stop();
    player.seek(next.a);
    play(player, next);
  };
  const setSpeed = (rSpeed: number) => {
    setPrefs({ rSpeed });
    if (player) player.speed = rSpeed;
  };
  /** Plays what you sang on the note there, then the right pitch. */
  const compareAt = (t: number) => {
    const i = player ? noteAt(player.notes, t) : -1;
    if (!player || i < 0) return;
    const n = player.notes[i];
    const sung = take.points.filter((p) => p.t >= n.start && p.t < n.end && p.m !== null).map((p) => p.m!);
    if (!sung.length) return setMessage("この音は声が拾えていません");
    const pitch = median(sung);
    const cents = Math.round((pitch - n.midi) * 100);
    setMessage(`この音: ${cents > 0 ? "+" : ""}${cents}¢（自分の声 → 正しい音）`);
    sound.current?.compare(midiToFreq(pitch), n.midi);
  };
  const practise = () => {
    if (!plan) return;
    openLesson(plan); // inside the tap; it is saved from there on
    void savePlan(plan).then(storedChanged);
  };
  const at = (t: number | null) => (t === null ? "--:--" : clock(t));

  return (
    <main id="replay" className="screen">
      <header className="status">
        <span>{`${take.title}（${new Date(take.created).toLocaleString()}・${take.score}点）`}</span>
        {player && <Time player={player} dragged={dragged} />}
      </header>
      {player ? <Graph player={player} tolerance={prefs.tolerance} showContour={prefs.showContour} onTap={compareAt} /> : <canvas className="tall" />}
      {player && <Seek player={player} dragged={dragged} onDrag={setDragged} onSeek={seek} />}
      <div className="message">{message}</div>
      <Speed value={prefs.rSpeed} onChange={setSpeed} />
      {player && <Volumes player={player} />}
      <div className="controls">
        <button onClick={() => player && seek(player.position - 5)}>⏪ 5秒</button>
        <button className="primary" onClick={toggle}>
          {playing ? "一時停止" : "再生"}
        </button>
        <button onClick={() => go({ id: "karaokeSetup" })}>もどる</button>
      </div>
      <div className="loop">
        <button onClick={() => mark("a")}>A</button>
        <button onClick={() => mark("b")}>B</button>
        <span>{`A ${at(loop.a)} – B ${at(loop.b)}`}</span>
        <button onClick={clearLoop}>解除</button>
      </div>
      <section>
        <h2>苦手フレーズ（タップで繰り返し再生）</h2>
        {plan?.focus.map((id) => {
          const ph = plan.phrases.find((x) => x.id === id)!;
          return (
            <button key={id} className="phrase-row" onClick={() => loopPhrase(ph)}>
              {`${clock(ph.start)}  ${ph.score ?? "-"}点${ph.issues.length ? `・${ph.issues.join("・")}` : ""}`}
            </button>
          );
        })}
        <button className="primary plan" onClick={practise}>
          この苦手フレーズで練習する
        </button>
      </section>
      <section className="toggles">
        <h2>聴く音</h2>
        {MIXER.map(([key, label]) => (
          <Check key={key} of={key} onChange={() => void rebuild()}>
            {label}
          </Check>
        ))}
      </section>
      <section>
        <h2>自分の声の位置 {`${prefs.rOffsetMs > 0 ? "+" : ""}${prefs.rOffsetMs}ms`}</h2>
        <Slider label="自分の声の位置" min={-300} max={300} step={10} value={prefs.rOffsetMs} onSlide={(rOffsetMs) => setPrefs({ rOffsetMs })} onDone={() => void rebuild()} />
        <p className="hint">自分の声がお手本より遅れて聞こえるなら左へ。</p>
      </section>
    </main>
  );
}
