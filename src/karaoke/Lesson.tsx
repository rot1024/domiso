import { useEffect, useState } from "react";
import { audioError, keepAwake, openAudio, type Audio } from "../audio";
import { Volumes } from "../controls";
import { SongLog } from "../progress/marks";
import { hearing, recordRun } from "../progress/records";
import { go } from "../nav";
import { finishedToday, getPrefs } from "../prefs";
import { voiceOffset, type Media } from "./files";
import { Graph } from "./Graph";
import { getLibrary, storedChanged } from "./library";
import { progressOf, type Plan } from "./plan";
import { KaraokePlayer, type Channel } from "./player";
import { PracticeSession, type PracticeState } from "./practice";
import { songKey } from "./take";
import { savePlan } from "./takes-db";

export interface LessonStart {
  plan: Plan;
  voice: Media | null;
  inst: Media | null;
  audio: Promise<Audio>;
}

/** Starts practising a plan. Called from a tap, so audio and the microphone can start. */
export function openLesson(plan: Plan) {
  const { files } = getLibrary();
  const { song } = plan;
  const start = { plan, voice: files.media(song.vocalsFile ?? song.audioName), inst: files.media(song.instFile), audio: openAudio() };
  start.audio.catch(() => {}); // shown by the screen, which waits for it too
  go({ id: "lesson", start });
}

export function Lesson({ start }: { start: LessonStart }) {
  const { plan, voice, inst } = start;
  const [session, setSession] = useState<{ run: PracticeSession; player: KaraokePlayer } | null>(null);
  const [s, setState] = useState<PracticeState | null>(null);
  const [message, setMessage] = useState("準備中…");
  const [, setProgress] = useState(0);

  useEffect(() => {
    let gone = false;
    let run: PracticeSession | null = null;
    let log: SongLog | null = null;
    let saving: number | undefined;
    const open = async () => {
      const { song } = plan;
      const prefs = getPrefs();
      const a = await start.audio;
      await Promise.all([voice?.unlocked, inst?.unlocked]);
      if (gone) return;
      setMessage("ピアノを読み込み中…");
      const midis = song.notes.map((n) => Math.round(n.midi + 12 * plan.octave));
      const lo = Math.min(...midis);
      await a.sound.loadPiano(Array.from({ length: Math.max(...midis) - lo + 1 }, (_, i) => lo + i));
      if (gone) return;
      a.sound.speech = prefs.speech;
      const player = new KaraokePlayer(
        a.ctx,
        song,
        { voice: voice?.el ?? null, voiceOffset: voiceOffset(song), inst: inst?.el ?? null, original: null },
        {
          // Every track the stages may want; each stage turns them on or off.
          play: { inst: true, voice: true, melody: false, original: false },
          octave: plan.octave,
          tolerance: plan.tolerance,
          octaveFree: prefs.octaveFree,
          extraLatency: prefs.latencyMs / 1000,
          speed: 1,
          fixedDo: prefs.fixedDo,
          solfaGuide: prefs.lessonSolfa,
          volumes: prefs.volumes,
        },
      );
      log = new SongLog(player, songKey(song), hearing(), (r) => recordRun({ ...r, kind: "plan", planId: plan.id }));
      run = new PracticeSession(plan, player, a.sound, a.tracker);
      run.onState = setState;
      run.onProgress = (pl) => {
        // Progress changes after every attempt; saving a little later batches them.
        clearTimeout(saving);
        saving = window.setTimeout(() => void savePlan(pl), 500);
        setProgress((n) => n + 1);
      };
      if (!inst) setMessage("伴奏の音声がないので、伴奏なしで練習します");
      setSession({ run, player });
      keepAwake(true);
      const was = plan.finished;
      await run.run();
      if (plan.finished && !was) finishedToday(`plan:${plan.id}`);
      await savePlan(plan);
    };
    open().catch((e) => {
      setState(null);
      setMessage(audioError(e));
    });
    return () => {
      gone = true;
      run?.stop();
      log?.stop();
      clearTimeout(saving);
      // The list would otherwise go on with the plan as it was read before, and save that over this progress.
      void savePlan(plan).then(storedChanged);
      keepAwake(false);
    };
  }, []);

  // Stages turn sounds on and off as they go, so the sliders cover every sound a stage may play.
  const channels: Channel[] = [...(inst ? (["inst"] as const) : []), ...(voice ? (["voice"] as const) : []), getPrefs().lessonSolfa ? "solfa" : "melody"];
  return (
    <main id="lesson" className="screen">
      <header className="status">
        <span>{plan.song.title}</span>
        <span>{s && s.lastScore !== null ? `${s.lastScore}点` : ""}</span>
      </header>
      <div className="lesson-head">
        <div id="lLabel">{s?.label}</div>
        <div id="lStage">{s?.stage ? `${s.stage}・${s.speed.toFixed(2)}倍` : ""}</div>
        <div id="lCount">{s?.needed ? `${s.attempt}回目・合格 ${s.passes}/${s.needed}` : s?.attempt ? `${s.attempt}回目` : ""}</div>
      </div>
      {session ? <Graph player={session.player} tolerance={plan.tolerance} showContour={getPrefs().showContour} /> : <canvas className="tall" />}
      <div className="message">{s?.message || message}</div>
      {session && <Volumes player={session.player} channels={channels} />}
      <div className="controls">
        {!s?.done && (
          <>
            <button onClick={() => session?.run.togglePause()}>{s?.paused ? "再開" : "一時停止"}</button>
            <button onClick={() => session?.run.skip()}>次へ</button>
          </>
        )}
        <button onClick={() => go({ id: "karaokeSetup" })}>やめる</button>
      </div>
      <section>
        <h2>練習するフレーズ</h2>
        {plan.focus.map((id) => (
          <PhraseRow key={id} plan={plan} id={id} />
        ))}
      </section>
    </main>
  );
}

/** A phrase in focus, with where it stands. */
function PhraseRow({ plan, id }: { plan: Plan; id: string }) {
  const ph = plan.phrases.find((x) => x.id === id)!;
  const prog = progressOf(plan, id);
  const status = prog.cleared ? "✓ クリア" : (plan.stages[prog.stage]?.name ?? "");
  return (
    <div className={prog.cleared ? "phrase-row cleared" : "phrase-row"}>
      {`${id}  ${status}  最高${prog.best}点${ph.score === null ? "" : `（最初${ph.score}点）`}${ph.issues[0] ? `・${ph.issues[0]}` : ""}`}
    </div>
  );
}
