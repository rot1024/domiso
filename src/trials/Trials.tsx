import { useEffect, useMemo, useState, type ReactNode } from "react";
import { audioError, keepAwake, openAudio, type Audio } from "../audio";
import { Back, useLive } from "../controls";
import { startHandsFree } from "../handsfree/HandsFree";
import { useLibrary } from "../karaoke/library";
import type { Song } from "../karaoke/song";
import { songKey } from "../karaoke/take";
import { currentView, go } from "../nav";
import { finishedToday, getPrefs } from "../prefs";
import { MEASURED, testsOf } from "../progress/menu";
import type { Mark, Run } from "../progress/marks";
import { getRuns, recordRun, useRecords } from "../progress/records";
import { VOICE_PRESETS } from "../theory";
import { hardestMove, LOWER, moved, pairOf, PAIRS, phraseOf, phrasesOf, QUESTIONS, SLOW, slowed, trialOf, trialsOf, verdict, WAYS, waysInOrder, worstOf, type Alone, type Hard, type Trial, type Way } from "./cause";
import { chordOf, newMelody, type Note } from "./melody";
import { Runner, Stopped, type Phase, type RunnerState } from "./runner";

export interface CauseStart {
  audio: Audio;
  songKey: string;
  title: string;
  hard: Hard;
}

export interface TestStart {
  audio: Audio;
  home: number;
}

const homeNow = () => VOICE_PRESETS.find((p) => p.id === getPrefs().voice)!.home;

async function openWithPiano(from: number, to: number, onLoading: (text: string) => void): Promise<Audio> {
  const audio = await openAudio();
  onLoading("ピアノ読み込み中…");
  const notes = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  await audio.sound.loadPiano(notes, (loaded, total) => onLoading(`ピアノ読み込み中… ${loaded}/${total}`));
  return audio;
}

/** Called from a tap, so audio and the microphone can start. */
async function startCause(song: Song, hard: Hard, onLoading: (text: string) => void) {
  const view = currentView();
  const midis = [...hard.notes.map((n) => n.midi), ...hard.chord];
  const audio = await openWithPiano(Math.round(Math.min(...midis)) + LOWER - 1, Math.round(Math.max(...midis)) + 1, onLoading);
  if (currentView() !== view) return; // left while the piano was loading
  go({ id: "causeTrials", start: { audio, songKey: songKey(song), title: song.title, hard } });
}

/** Called from a tap, so audio and the microphone can start. */
export async function startTest(onLoading: (text: string) => void, wanted = () => true) {
  const view = currentView();
  const home = homeNow();
  const audio = await openWithPiano(home - 5, home + 9, onLoading);
  if (currentView() !== view || !wanted()) return;
  go({ id: "test", start: { audio, home } });
}

const percent = (x: number) => `${Math.round(x * 100)}%`;

// --- Finding out why a phrase goes wrong ---

/** Which phrase to look into, and what came of it before. `from`: one phrase, by where it starts. */
export function CauseSetup({ from }: { from?: number }) {
  const { song } = useLibrary();
  const { runs } = useRecords();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(from);
  const key = song && songKey(song);
  const all = useMemo(() => (song ? phrasesOf(song.notes, (runs ?? []).filter((r) => r.songKey === key)) : []), [song, runs, key]);
  const at = all.find((p) => p.phrase.start === chosen) ?? worstOf(all) ?? all[0];
  const { octave } = getPrefs();
  const hard = useMemo(() => (song && at ? phraseOf(song, at.phrase, octave) : null), [song, at, octave]);
  const trials = key && hard ? trialsOf(runs ?? [], key, hard.phrase.start) : [];
  const start = async () => {
    setError("");
    setLoading("準備中…");
    try {
      await startCause(song!, hard!, setLoading);
    } catch (e) {
      setError(audioError(e));
      setLoading(null);
    }
  };
  return (
    <main id="cause" className="screen tabbed">
      <Back to="karaokeSetup">{song?.title ?? "曲"}</Back>
      <h1>外す原因を調べる</h1>
      <p>同じフレーズを、歌い方を1つずつ変えて歌い比べます。3分ほどです。</p>
      {!hard && <p className="hint">{song ? "調べられる長さのフレーズがありません。" : "先に曲を開いてください。"}</p>}
      {hard && (
        <>
          <section>
            <h2>調べるフレーズ</h2>
            <select aria-label="調べるフレーズ" disabled={loading !== null} value={hard.phrase.start} onChange={(e) => setChosen(Number(e.target.value))}>
              {all.map(({ phrase, ok }, i) => (
                <option key={phrase.start} value={phrase.start}>
                  {`${i + 1}. ${song ? phraseOf(song, phrase, 0).words || "（歌詞なし）" : ""}${ok === null ? "" : `（合う音 ${percent(ok)}）`}`}
                </option>
              ))}
            </select>
            <p className="hint">伴奏は流れません。毎回、キーの和音と3つの合図のあとに、ひとりで歌います。</p>
          </section>
          <button className="primary" disabled={loading !== null} onClick={start}>
            {loading ?? "始める"}
          </button>
          <Findings trials={trials} />
        </>
      )}
      <p className="error" role="alert">
        {error}
      </p>
    </main>
  );
}

function Findings({ trials }: { trials: Trial[] }) {
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const v = verdict(trials);
  if (!v) return null;
  const practise = (step: number) => {
    setLoading("準備中…");
    startHandsFree(setLoading, { step, minutes: 5 }).catch((e) => {
      setError(audioError(e));
      setLoading(null);
    });
  };
  return (
    <section className="card findings">
      <h2>わかったこと</h2>
      {v.found.map((f) => (
        <div key={f.text} className="finding">
          <p>{f.text}</p>
          <p className="advice">練習: {f.advice}</p>
          {f.step !== undefined && (
            <button className="secondary" disabled={loading !== null} onClick={() => practise(f.step!)}>
              {loading ?? "この動きを5分練習する"}
            </button>
          )}
        </div>
      ))}
      {v.rates.map(({ of, rate }) => (
        <div key={of} className="figure">
          <span>{WAYS[of].label}</span>
          <b>{percent(rate)}</b>
        </div>
      ))}
      <p className="hint">
        合っていた音（聴き分けは正解）の割合です。この30日の{v.times}回分から出しています。
        {v.times < 2 && "1回だけではたまたまの差もあるので、日を変えてもう一度調べると確かになります。"}
      </p>
      <p className="error" role="alert">
        {error}
      </p>
    </section>
  );
}

/** Starts a runner for as long as the screen is there. `work` is what it goes through. */
function useRunner(audio: Audio, work: (r: Runner) => Promise<void>) {
  const [runner, setRunner] = useState<Runner | null>(null);
  const [state, setState] = useState<RunnerState>({ phase: "ready", from: 0, length: 0 });
  const [error, setError] = useState("");
  useEffect(() => {
    const r = new Runner(audio);
    r.onState = setState;
    setRunner(r);
    keepAwake(true);
    r.start();
    work(r)
      .catch((e) => {
        if (e instanceof Stopped) return;
        console.error(e);
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => keepAwake(false));
    return () => r.stop();
  }, []);
  return { runner, state, error };
}

const keep = (run: Pick<Run, "kind" | "trial" | "help"> & Partial<Run>, marks: Mark[]) =>
  recordRun({ id: crypto.randomUUID(), at: new Date().toISOString(), source: "drill", speed: 1, marks, ...run });

export function CauseTrials({ start: { audio, songKey: key, title, hard } }: { start: CauseStart }) {
  const { runs } = useRecords();
  const [at, setAt] = useState<{ n: number; way: Way | Alone }>({ n: 0, way: "base" });
  const [done, setDone] = useState(false);
  const from = hard.phrase.start;
  const ways = useMemo(() => waysInOrder(), []);
  const { runner, state, error } = useRunner(audio, async (r) => {
    let n = 0;
    const show = async (way: Way | Alone) => {
      setAt({ n: n++, way });
      await r.ready();
    };
    const until = async (sing: () => Promise<Mark[] | null>): Promise<Mark[]> => {
      for (;;) {
        const marks = await sing();
        if (marks) return marks;
        await r.ask("silent");
      }
    };
    const base: Mark[][] = [];
    // Kept at the end or not at all: half of it would say that nothing else helped.
    const sung: (() => void)[] = [];
    const note = (...of: Parameters<typeof keep>) => void sung.push(() => keep(...of));
    for (const way of ways) {
      await show(way);
      const notes = way === "slow" ? slowed(hard.notes) : way === "low" ? moved(hard.notes, LOWER) : hard.notes;
      const chord = way === "low" ? hard.chord.map((m) => m + LOWER) : hard.chord;
      const marks = await until(() => r.sing(notes, chord, { first: way === "first", hear: way === "hear", usual: hard.notes }));
      if (way === "base") base.push(marks);
      // By the notes as they are: slower, more of them would be long enough to be judged.
      note({ kind: "cause", songKey: key, speed: way === "slow" ? SLOW : 1, help: way === "hear" ? "cue" : "none", trial: trialOf(way, hard.notes, marks, { from }) }, marks);
    }
    const move = hardestMove(hard.notes, base);
    if (move) {
      const step = Math.round(move[1] - move[0]);
      const pair = pairOf(move);
      await show("pair");
      for (let i = 0; i < PAIRS; i++) {
        const marks = await until(() => r.sing(pair, hard.chord, { hear: true }));
        const second = marks.filter((m) => m.step !== null);
        note({ kind: "cause", songKey: key, help: "cue", trial: trialOf("pair", pair.slice(1), second, { from, step }) }, marks);
      }
      await show("quiz");
      const same = Array.from({ length: QUESTIONS }, (_, i) => i < QUESTIONS / 2).sort(() => Math.random() - 0.5);
      let right = 0;
      for (const isSame of same) {
        const other = isSame ? pair : pairOf([move[0], move[1] + (Math.random() < 0.5 ? 1 : -1)]);
        await r.play(pair);
        await r.wait(0.4);
        await r.play(other);
        if (((await r.ask("quiz")) === "same") === isSame) right++;
      }
      note({ kind: "cause", songKey: key, help: "none", trial: { of: "quiz", from, step, asked: QUESTIONS, right } }, []);
    }
    for (const f of sung) f();
    finishedToday(`cause:${key}|${from}`);
    setDone(true);
  });
  if (done) {
    return (
      <Over title="調べ終わりました" back={() => go({ id: "cause", from })}>
        <Findings trials={trialsOf(runs ?? [], key, from)} />
      </Over>
    );
  }
  const total = ways.length + (hard.notes.some((n) => n.midi !== hard.notes[0].midi) ? 2 : 0);
  return (
    <Trial
      title={title}
      step={`${at.n + 1} / ${total}`}
      ask={WAYS[at.way].ask}
      words={at.way === "quiz" || at.way === "pair" ? "" : at.way === "la" ? "ら" : hard.words}
      notes={at.way === "pair" || at.way === "quiz" ? null : at.way === "slow" ? slowed(hard.notes) : hard.notes}
      runner={runner}
      state={state}
      error={error}
      back={() => go({ id: "cause", from })}
    />
  );
}

// --- Melodies never heard before ---

const MELODIES = 8;

export function Test({ start: { audio, home } }: { start: TestStart }) {
  const { runs } = useRecords();
  const [n, setN] = useState(0);
  const [done, setDone] = useState(false);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const { runner, state, error } = useRunner(audio, async (r) => {
    await r.ready();
    const sung: Mark[] = [];
    const sum = { of: "test" as const, asked: 0, right: 0 };
    for (let i = 0; i < MELODIES; i++) {
      setN(i);
      for (;;) {
        // After a try nobody sang at, another one: this would be the second time it is heard.
        const made = newMelody(home);
        setNotes(made.notes);
        const marks = await r.sing(made.notes, chordOf(made.tonic), { hear: true });
        if (!marks) {
          await r.ask("silent");
          continue;
        }
        const t = trialOf("test", made.notes, marks);
        sung.push(...marks);
        sum.asked += t.asked;
        sum.right += t.right;
        break;
      }
    }
    keep({ kind: "test", help: "cue", trial: sum }, sung); // whole or not at all: a part of a test cannot be compared
    finishedToday("test");
    setDone(true);
  });
  if (done) {
    const [now, before] = testsOf(runs ?? getRuns());
    return (
      <Over title="テストは終わりです" back={() => go({ id: "home" })}>
        <section className="card">
          <h2>初めての旋律</h2>
          <div className="figure">
            <span>合っていた音</span>
            <b>{now ? `${now.rate}%` : ""}</b>
            <small>{before ? change(now.rate, before.rate) : "次からは、今回と比べます"}</small>
          </div>
          <p className="hint">毎回新しい旋律なので、覚えた曲の出来ではなく、歌の力そのものの目安になります。</p>
        </section>
      </Over>
    );
  }
  return (
    <Trial
      title="初めての旋律"
      step={`${n + 1} / ${MELODIES}`}
      ask="ピアノの旋律を1回聴いて、「ら」で同じように歌う"
      words=""
      notes={notes}
      runner={runner}
      state={state}
      error={error}
      back={() => go({ id: "home" })}
    />
  );
}

export const change = (now: number, before: number) =>
  Math.abs(now - before) < MEASURED ? `前回 ${before}%。この差は、たまたまの範囲です` : `前回 ${before}%から${now > before ? "上がりました" : "下がりました"}`;

// --- What both look like ---

const WORDS: Record<Phase, string> = { ready: "", listen: "聴く", count: "構えて", sing: "歌う", silent: "", quiz: "同じ？ 違う？" };

interface TrialProps {
  title: string;
  step: string;
  ask: string;
  words: string;
  /** Shown as bars of one height: how long the notes are, but not how high. */
  notes: Note[] | null;
  runner: Runner | null;
  state: RunnerState;
  error: string;
  back: () => void;
}

function Trial({ title, step, ask, words, notes, runner, state, error, back }: TrialProps) {
  const { phase, from, length } = state;
  const at = useLive(() => (runner && (phase === "sing" || phase === "listen") && length ? Math.round(Math.min(1, Math.max(0, (runner.now - from) / length)) * 200) / 200 : 0));
  const end = notes?.at(-1)?.end ?? 1;
  return (
    <main id="trial" className="screen">
      <header className="status">
        <span>{title}</span>
        <span>{step}</span>
      </header>
      <p className="ask">{ask}</p>
      <div className={`now ${phase}`}>
        <h1>{error ? "止まりました" : phase === "silent" ? "声が聞こえませんでした" : WORDS[phase]}</h1>
        <p className="words">{words}</p>
        {notes && (
          <div className="ticks" aria-hidden="true">
            {notes.map((n) => (
              <i key={n.start} style={{ left: `${(n.start / end) * 100}%`, width: `calc(${((n.end - n.start) / end) * 100}% - 2px)` }} />
            ))}
            <b style={{ left: `${at * 100}%` }} />
          </div>
        )}
      </div>
      <p className="error" role="alert">
        {error}
      </p>
      {phase === "quiz" && (
        <div className="controls even">
          <button onClick={() => runner?.answer("same")}>同じ</button>
          <button onClick={() => runner?.answer("other")}>違う</button>
        </div>
      )}
      {phase === "silent" && (
        <button className="primary" onClick={() => runner?.answer("again")}>
          もう一度
        </button>
      )}
      <button className="secondary" onClick={back}>
        やめる
      </button>
    </main>
  );
}

function Over({ title, back, children }: { title: string; back: () => void; children: ReactNode }) {
  return (
    <main id="over" className="screen">
      <h1>{title}</h1>
      {children}
      <button className="primary" onClick={back}>
        もどる
      </button>
    </main>
  );
}
