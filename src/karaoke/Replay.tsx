import { useEffect, useRef, useState } from "react";
import { keepAwake, openPlayback } from "../audio";
import { Check, clock, Seek, Slider, Speed, Time, useLive, Volumes } from "../controls";
import { go } from "../nav";
import { median } from "../pitch";
import { getPrefs, sawTake, setPrefs, usePrefs } from "../prefs";
import type { Sound } from "../sound";
import { midiToFreq } from "../theory";
import { Compare, type HeardNote } from "./Compare";
import type { OwnVoice } from "./own-voice";
import { openMedia, voiceOffset } from "./files";
import { Graph } from "./Graph";
import { openLesson } from "./Lesson";
import type { Kind } from "./expression";
import { getLibrary, storedChanged } from "./library";
import { decodeForAnalysis, pitchInWorker, type Job } from "./load";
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
  /** The take's pitch as fine as the original's, and how far finding it has come. */
  const [own, setOwn] = useState<OwnVoice | null>(null);
  const [finding, setFinding] = useState("自分の声を調べています…");
  const [heard, setHeard] = useState<HeardNote | null>(null);
  const stopPair = useRef(() => {});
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
    let job: Job<unknown> | null = null;
    let gone = false;
    const analyse = async (wav: Blob, speed: number) => {
      const { samples } = await decodeForAnalysis(await wav.arrayBuffer());
      if (gone) return;
      const pitch = pitchInWorker(samples, (r) => setFinding(`自分の声を調べています… ${Math.round(r * 100)}%`));
      job = pitch;
      const found = await pitch.promise;
      if (!gone) setOwn({ ...found, speed });
    };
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
      analyse(laid.wav, laid.speed).catch((e) => gone || setFinding(`自分の声を調べられませんでした: ${e instanceof Error ? e.message : e}`));
      await rebuild();
    };
    open().catch((e) => {
      setMessage(`テイクを開けませんでした: ${e instanceof Error ? e.message : e}`);
      setFinding("テイクを開けなかったので、比べられませんでした。");
    });
    return () => {
      gone = true;
      job?.cancel();
      stopPair.current();
      building.current++;
      current.current?.stop();
      if (mine.current) URL.revokeObjectURL(mine.current.url);
      keepAwake(false);
    };
  }, []);

  /** Plays, looping between A and B when both are set. */
  const play = (p: KaraokePlayer, { a, b }: Loop) => {
    stopPair.current();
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
  /** Plays the original around a note, and then the take. Once more stops it. */
  const hearBoth = async (note: number, kind: Kind) => {
    const again = heard?.note === note && heard.kind === kind;
    stopPair.current();
    const { song, files } = getLibrary();
    if (again || !player || !mine.current || !song) return;
    player.stop();
    const n = song.notes[note];
    const [from, to] = [Math.max(0, n.start - 0.6), Math.min(song.duration, n.end + 0.5)];
    seek(n.start);
    const { url, speed } = mine.current;
    // Both inside the tap. At the speed the take was sung at, so that the two can be compared.
    const parts = [
      { who: "original", channel: "voice", media: files.media(song.vocalsFile ?? song.audioName), at: voiceOffset(song) + from, rate: speed },
      { who: "self", channel: "mine", media: openMedia(url), at: getPrefs().rOffsetMs / 1000 + from / speed, rate: 1 },
    ] as const;
    if (!parts[0].media) setMessage("お手本の音声がないので、自分の声だけを鳴らします");
    let on = true;
    let wake = () => {};
    const wait = (sec: number) =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, sec * 1000);
        wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    const stop = () => {
      on = false;
      for (const p of parts) p.media?.el.pause();
      wake();
      setHeard(null);
      stopPair.current = () => {};
    };
    stopPair.current = stop;
    try {
      const { ctx } = await openPlayback();
      await Promise.all(parts.map((p) => p.media?.unlocked));
      for (const { who, channel, media, at, rate } of parts) {
        if (!on) return;
        if (!media) continue;
        setHeard({ note, kind, who });
        // Through a gain, as an element's own volume cannot be set on iOS.
        const gain = ctx.createGain();
        gain.gain.value = getPrefs().volumes[channel] ?? 1;
        ctx.createMediaElementSource(media.el).connect(gain).connect(ctx.destination);
        media.el.currentTime = Math.max(0, at);
        media.el.playbackRate = rate;
        await media.el.play();
        await wait((to - from) / speed);
        media.el.pause();
        if (on) await wait(0.3);
      }
    } catch (e) {
      if (on) setMessage(`鳴らせませんでした: ${e instanceof Error ? e.message : e}`);
    }
    if (on) stop();
  };
  /** Plays what you sang on the note there, then the right pitch. */
  const compareAt = (t: number) => {
    stopPair.current();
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
        <span>{`${take.title}（${new Date(take.created).toLocaleString()}・音程正解率 ${take.score}%）`}</span>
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
      <section className="compare">
        <h2>お手本との表現の違い（タップでお手本 → 自分）</h2>
        {player && own ? (
          <Compare song={player.song} own={own} shift={prefs.rOffsetMs / 1000} names={player.names} heard={heard} onHear={(note, kind) => void hearBoth(note, kind)} />
        ) : (
          <p className="hint">{finding}</p>
        )}
        <p className="hint">イヤホンなしで録ったテイクでは、お手本の声がマイクに入り、自分の表現として数えることがあります。</p>
      </section>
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
