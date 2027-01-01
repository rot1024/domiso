import { useEffect, useMemo, useState } from "react";
import { audioError, openAudio } from "./audio";
import { startDrill } from "./Drill";
import { stepText } from "./karaoke/KaraokeSetup";
import { planned, startHandsFree } from "./handsfree/HandsFree";
import { useLibrary } from "./karaoke/library";
import { useStored } from "./karaoke/next-step";
import { startSinging } from "./karaoke/Sing";
import { partsOf } from "./karaoke/SongShape";
import { songKey } from "./karaoke/take";
import { go } from "./nav";
import { setPrefs, usePrefs } from "./prefs";
import { firstHits, PERIOD_DAYS } from "./progress/abilities";
import type { Run } from "./progress/marks";
import { makeMenu, type MenuItem, type MenuSong } from "./progress/menu";
import { latest, useNotebook } from "./progress/notebook";
import { judgesSongs, useRecords } from "./progress/records";
import { startTest } from "./trials/Trials";
import { useWide } from "./wide";

const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
/** Chords sung to warm up: about three minutes. */
const WARMUP_ROUNDS = 5;

const sung = (runs: Run[], source: Run["source"]) => runs.filter((r) => r.source === source).reduce((n, r) => n + r.marks.length + (r.unjudged ?? 0), 0);

/** What to practise today, to be started with one tap. */
export function Today() {
  const prefs = usePrefs();
  const wide = useWide();
  const { song, files, stored, error: songError } = useLibrary();
  const records = useRecords();
  const kept = useStored(song && songKey(song), stored);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");

  const guarded = async (work: () => Promise<void>) => {
    setError("");
    setLoading("準備中…");
    try {
      await work();
    } catch (e) {
      setError(audioError(e));
      setLoading(null);
    }
  };
  const openTuner = () => void guarded(async () => go({ id: "tuner", audio: await openAudio() }));

  const runs = records.runs ?? [];
  const [today, setToday] = useState(() => new Date().toDateString());
  // An app left open overnight is not loaded anew in the morning.
  useEffect(() => {
    const look = () => setToday(new Date().toDateString());
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  const { seenTakes, finished } = prefs;
  const judged = judgesSongs(prefs);
  const menuSong = useMemo<MenuSong | null>(
    () =>
      song &&
      kept && {
        key: songKey(song),
        title: song.title,
        notes: song.notes,
        parts: partsOf(song),
        seconds: song.notes.at(-1)?.end ?? 0,
        backing: !!song.instFile && files.has(song.instFile),
        judged,
        seen: seenTakes,
        ...kept,
      },
    [song, files, kept, seenTakes, judged],
  );
  // Before the records are read and the song is there, it would be another menu.
  const menu = useMemo(
    () => (records.runs && (!song || menuSong) ? makeMenu(records.runs, menuSong, finished.day === today ? finished.what : []) : []),
    [records.runs, song, menuSong, finished, today],
  );
  const start = (i: MenuItem) => {
    if (i.kind === "step") return stepText(i.step, () => void guarded(() => startSinging(null))).act();
    if (i.kind === "cause") return go({ id: "cause", from: i.from });
    void guarded(() => {
      if (i.kind === "warmup") return startDrill(setLoading, { pattern: i.tones, rounds: WARMUP_ROUNDS, ...(i.holdMs ? { holdMs: i.holdMs } : {}) });
      if (i.kind === "moves") return startHandsFree(setLoading, { step: i.step, from: i.from, minutes: i.minutes });
      if (i.kind === "test") return startTest(setLoading);
      if (i.kind === "whole") return startSinging(null, !i.first);
      return startSinging(i.part, i.kind === "recall");
    });
  };
  const lesson = latest(useNotebook().lessons ?? [], "todo");
  const resting = prefs.restedOn === today;
  const next = menu.find((i) => !i.done);
  const minutes = menu.filter((i) => !i.done).reduce((n, i) => n + i.minutes, 0);
  return (
    <main id="home" className="screen tabbed">
      <header className="page-head">
        <h1>今日</h1>
        <button onClick={openTuner}>声を見る</button>
        <button onClick={() => go({ id: "settings" })}>設定</button>
      </header>
      <Days runs={runs} />
      <div className="todo">
        {!prefs.ready && (
          <section className="card">
            <h2>まず、声の高さを選ぶ</h2>
            <p>練習の音の高さと、イヤホンを使うかどうかを合わせます。</p>
            <button className="secondary" onClick={() => go({ id: "settings" })}>
              設定を開く
            </button>
          </section>
        )}
        <section className="card menu">
          <h2>
            今日のメニュー {next && <small>{menu.some((i) => i.done) ? "あと" : ""}約{minutes}分</small>}
          </h2>
          {menu.map((i) => (
            <button key={i.kind === "step" ? i.step.kind : i.kind} className="menu-item" disabled={loading !== null} onClick={() => start(i)}>
              <span>
                <b>{i.title}</b>
                <small>{i.why}</small>
              </span>
              <em className={i.done ? "done" : ""}>{i.done ? "歌った" : `${i.minutes}分`}</em>
            </button>
          ))}
          {!song && (
            <button className="menu-item" onClick={() => go({ id: "transcribe" })}>
              <span>
                <b>好きな曲を教材にする</b>
                <small>曲を追加すると、ここに練習が並びます</small>
              </span>
              <em>追加</em>
            </button>
          )}
        </section>
        {resting ? (
          <section className="card">
            <h2>今日は声を休める日です</h2>
            <p>出しにくいまま歌うと、くせが付きます。続きは明日にしましょう。</p>
            <button className="secondary" onClick={() => setPrefs({ restedOn: "" })}>
              声が戻ったので歌う
            </button>
          </section>
        ) : next ? (
          <button className="primary" disabled={loading !== null} onClick={() => start(next)}>
            {loading ?? `${next.title}（${next.minutes}分）`}
          </button>
        ) : menu.length > 0 && (
          <p className="all-done">今日の分は終わりです。続けて歌っても構いません。</p>
        )}
        {lesson && (
          <section className="card">
            <h2>レッスンで言われたこと</h2>
            <p className="todo-note">{lesson.todo.trim()}</p>
            <button className="link" onClick={() => go({ id: "growth", of: "lessons" })}>
              レッスンノートを開く
            </button>
          </section>
        )}
        {!resting && (
          <section className="card">
            <h2>ながら練習</h2>
            <p>作業をしながら、画面を見ずに音だけで進みます。</p>
            <button className="secondary" disabled={loading !== null} onClick={() => void guarded(() => startHandsFree(setLoading))}>
              ながらで始める（{planned(prefs, song)}）
            </button>
            <button className="link" onClick={() => go({ id: "handsfreeSetup" })}>
              歌うものと長さを選ぶ
            </button>
          </section>
        )}
        <button className="link" onClick={() => go({ id: "setup" })}>
          ドミソ練習を自分で選ぶ
        </button>
        <p className="error" role="alert">
          {error || songError || records.error}
        </p>
      </div>
      {wide && records.runs && !records.error && <Recent runs={records.runs} />}
    </main>
  );
}

/** The last two weeks, and on which days there was singing. */
function Days({ runs }: { runs: Run[] }) {
  const sungOn = new Set(runs.map((r) => dayOf(new Date(r.at))));
  const days = Array.from({ length: PERIOD_DAYS }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (PERIOD_DAYS - 1 - i));
    return sungOn.has(dayOf(d));
  });
  const count = days.filter(Boolean).length;
  return (
    <div className="days" role="img" aria-label={`この2週間で${count}日歌った`}>
      <span>この2週間で {count}日</span>
      <div>
        {days.map((on, i) => (
          <i key={i} className={on ? "on" : ""} />
        ))}
      </div>
    </div>
  );
}

const SHOWN_DAYS = 7;
const marksOf = (runs: Run[], source: Run["source"]) => runs.filter((r) => r.source === source).flatMap((r) => r.marks);

/** What was sung on the last days there was singing. */
function Recent({ runs }: { runs: Run[] }) {
  const days = new Map<string, Run[]>();
  for (const r of [...runs].sort((a, b) => b.at.localeCompare(a.at))) {
    const day = dayOf(new Date(r.at));
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  return (
    <section className="card recent">
      <h2>最近の記録</h2>
      {[...days].slice(0, SHOWN_DAYS).map(([day, rs]) => {
        // Next to other work it goes worse: that share is for 伸び to compare.
        const focused = rs.filter((r) => !r.aside);
        const aside = rs.filter((r) => r.aside);
        const [song, drill, other] = [sung(focused, "song"), sung(focused, "drill"), sung(aside, "song") + sung(aside, "drill")];
        // Other exercises are chosen for being hard, and would make following the menu look like getting worse.
        const rate = firstHits(marksOf(focused, "song")) ?? firstHits(marksOf(focused.filter((r) => !r.kind), "drill"));
        return (
          <div key={day} className="figure">
            <span>{new Date(rs[0].at).toLocaleDateString("ja", { month: "long", day: "numeric", weekday: "short" })}</span>
            <b className={rate === null ? "open" : ""}>{rate === null ? "" : `${Math.round(rate)}%`}</b>
            <small>{[song && `曲 ${song}音`, drill && `音の練習 ${drill}音`, other && `ながら ${other}音`].filter(Boolean).join("・")}</small>
          </div>
        );
      })}
      <p className="hint">{days.size ? "数字は、集中して歌ったときに一発で入れた割合です。曲の音で出し、足りない日は音の練習で出します。" : "歌うと、その日の記録がここに並びます。"}</p>
    </section>
  );
}
