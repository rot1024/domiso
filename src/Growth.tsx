import { useEffect, useMemo, useRef, useState } from "react";
import { audioError } from "./audio";
import { go } from "./nav";
import { Notebook } from "./Notebook";
import { partsDone } from "./karaoke/SongShape";
import { usePrefs } from "./prefs";
import { abilities, attention, noteStates, weakPatterns, type Ability } from "./progress/abilities";
import { measurable, type Run } from "./progress/marks";
import { TENDS, testsOf } from "./progress/menu";
import { useRecords } from "./progress/records";
import { useSongs } from "./Songs";
import { change, startTest } from "./trials/Trials";

/** A backup older than this is worth a reminder. */
const BACKUP_DAYS = 14;

/** What the singer can do, apart from how far each song has come. */
export function Growth({ of: first }: { of?: "lessons" }) {
  const { runs, error } = useRecords();
  const [of, setOf] = useState<"voice" | "songs" | "lessons">(first ?? "voice");
  return (
    <main id="growth" className="screen tabbed">
      <header className="page-head">
        <h1>伸び</h1>
      </header>
      <div className="seg">
        <button aria-pressed={of === "voice"} className={of === "voice" ? "selected" : ""} onClick={() => setOf("voice")}>
          歌の力
        </button>
        <button aria-pressed={of === "songs"} className={of === "songs" ? "selected" : ""} onClick={() => setOf("songs")}>
          曲の仕上がり
        </button>
        <button aria-pressed={of === "lessons"} className={of === "lessons" ? "selected" : ""} onClick={() => setOf("lessons")}>
          レッスン
        </button>
      </div>
      <p className="error" role="alert">
        {error}
      </p>
      {runs && (of === "voice" ? <Voice runs={runs} /> : of === "songs" ? <Songs runs={runs} /> : <Notebook runs={runs} />)}
      {!!runs?.length && <BackupHint />}
    </main>
  );
}

const shown = (v: number, unit: Ability["unit"]) => (v === Infinity ? "直らない" : unit === "ms" ? `${(v / 1000).toFixed(2)}秒` : `${v}${unit}`);

/** Smaller changes come and go from day to day. */
const NOTICEABLE = { "%": 3, ms: 30, "¢": 2 };

function Change({ value, was, unit, up }: Ability) {
  if (value === null || was === null) return <small />;
  if (value === was) return <small>変わらず</small>;
  const by = value - was;
  if (Math.abs(by) < NOTICEABLE[unit]) return <small>ほぼ変わらず（前 {shown(was, unit)}）</small>;
  const better = by > 0 === up;
  return <small className={better ? "better" : "worse"}>{`${better ? "良く" : "悪く"}なった（前 ${shown(was, unit)}）`}</small>;
}

function Voice({ runs }: { runs: Run[] }) {
  const figures = useMemo(() => abilities(runs), [runs]);
  const weak = useMemo(() => {
    const { sure, open } = weakPatterns(runs);
    return [...sure.slice(0, 5), ...open.slice(0, 2)];
  }, [runs]);
  const both = useMemo(() => attention(runs), [runs]);
  return (
    <div className="columns">
      <section className="card">
        <h2>この2週間</h2>
        {figures.map((a) => (
          <div key={a.id} className="figure">
            <span>{a.label}</span>
            <b className={a.value === null ? "open" : ""}>{a.value === null ? "調べ中" : shown(a.value, a.unit)}</b>
            <Change {...a} />
          </div>
        ))}
        <p className="hint">曲で歌った音から測ります。足りないうちは、ドミソ練習の音から測ります。「調べ中」は、どちらもまだ足りません。ながら練習の音は入れません。</p>
      </section>
      <section className="card">
        <h2>外しやすい形</h2>
        {weak.map((p) => (
          <div key={p.name} className="figure">
            <span>{p.name}</span>
            <b className={p.rate === null ? "open" : ""}>{p.rate === null ? "調べ中" : `${p.rate}%`}</b>
            <small>{p.count}回{p.tends ? `・${TENDS[p.tends]}` : ""}</small>
          </div>
        ))}
        <p className="hint">
          {weak.length ? "一発で入れた割合です。20回以上歌うと判定し、新しいほうから100回までで出します。回数が少ないうちは、割合を出しません。" : "ほかより外しやすいと言える形は、まだ見つかっていません。"}
        </p>
      </section>
      <Tests runs={runs} />
      {both && (
        <section className="card">
          <h2>ながらと集中の差</h2>
          <div className="figure">
            <span>集中して歌う</span>
            <b>{both.focused}%</b>
            <small />
          </div>
          <div className="figure">
            <span>ながらで歌う</span>
            <b>{both.aside}%</b>
            <small />
          </div>
          <p className="hint">{both.like.source === "drill" ? "ピアノの音を聴いてから歌って" : both.like.help === "none" ? "曲を、お手本なしで歌って" : "曲を、お手本と一緒に歌って"}、一発で入れた割合です。この2週間の記録で比べます。</p>
        </section>
      )}
    </div>
  );
}

const SHOWN_TESTS = 6;

function Tests({ runs }: { runs: Run[] }) {
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const tests = testsOf(runs);
  // The tabs of this screen may be changed while the piano loads.
  const there = useRef(true);
  useEffect(() => {
    there.current = true;
    return () => void (there.current = false);
  }, []);
  const start = () => {
    setError("");
    setLoading("準備中…");
    startTest(setLoading, () => there.current).catch((e) => {
      setError(audioError(e));
      setLoading(null);
    });
  };
  return (
    <section className="card">
      <h2>初めての旋律</h2>
      {tests.slice(0, SHOWN_TESTS).map((t, i) => (
        <div key={t.at} className="figure">
          <span>{new Date(t.at).toLocaleDateString("ja", { month: "long", day: "numeric" })}</span>
          <b>{t.rate}%</b>
          <small>{i === 0 && tests[1] ? change(t.rate, tests[1].rate) : ""}</small>
        </div>
      ))}
      <p className="hint">毎回新しく作る旋律を、1回聴いて歌います。同じ曲をくり返して覚えたのか、歌の力がついたのかを見分けられます。週に1回、メニューに入ります。</p>
      <button className="secondary" disabled={loading !== null} onClick={start}>
        {loading ?? "テストを受ける（3分）"}
      </button>
      <p className="error" role="alert">
        {error}
      </p>
    </section>
  );
}

function Songs({ runs }: { runs: Run[] }) {
  const songs = useSongs();
  return (
    <section className="card">
      <h2>歌えている音</h2>
      {songs?.map(({ key, song }) => {
        const states = noteStates(song.notes, runs.filter((r) => r.songKey === key));
        const judged = states.filter((_, i) => measurable(song.notes[i]));
        const ok = judged.filter((s) => s === "ok").length;
        return (
          <div key={key} className="figure">
            <span>{song.title}</span>
            <b>{Math.round((ok / Math.max(1, judged.length)) * 100)}%</b>
            <small>{partsDone(song, states)}</small>
          </div>
        );
      })}
      <p className="hint">{songs?.length ? "短すぎる音などを除いた、曲全体の音のうち、最近合っていた音の割合です。" : "曲を追加して歌うと、ここに並びます。"}</p>
    </section>
  );
}

function BackupHint() {
  const { lastBackup } = usePrefs();
  if (lastBackup && Date.now() - Date.parse(lastBackup) < BACKUP_DAYS * 86400_000) return null;
  return (
    <section className="card">
      <h2>記録を控えておく</h2>
      <p>記録はこの端末のブラウザの中だけにあります。{lastBackup ? "前の控えから2週間たちました。" : "まだ控えがありません。"}</p>
      <button className="secondary" onClick={() => go({ id: "settings" })}>
        控えを作る
      </button>
    </section>
  );
}
