import { useMemo, useState } from "react";
import { partsOf } from "./karaoke/SongShape";
import { addLesson, dropLesson, keepLesson, report, useNotebook, type LessonNote } from "./progress/notebook";
import type { Run } from "./progress/marks";
import { useSongs } from "./Songs";

const FIELDS = [
  ["learned", "教わったこと", "例: 高い音の前に息を吸い直す"],
  ["todo", "次までに気をつけること", "「今日」の画面に出ます"],
  ["ask", "次に聞きたいこと", "先生に見せるまとめの最初に入ります"],
] as const;

/** Lessons with a teacher: what was said, and what to show the next time. */
export function Notebook({ runs }: { runs: Run[] }) {
  const { lessons, error } = useNotebook();
  return (
    <div className="columns notebook">
      <section className="card">
        <h2>レッスンの記録</h2>
        <button className="secondary" disabled={!lessons} onClick={addLesson}>
          レッスンを書き足す
        </button>
        {lessons?.map((l, i) => (
          <Lesson key={l.id} lesson={l} open={i === 0} />
        ))}
        <p className="hint">この端末のブラウザの中だけに残ります。設定の「控えを書き出す」には入ります。</p>
        <p className="error" role="alert">
          {error}
        </p>
      </section>
      <Report runs={runs} lessons={lessons ?? []} />
    </div>
  );
}

function Lesson({ lesson, open }: { lesson: LessonNote; open: boolean }) {
  // Another date may move it down the list, which must not close it.
  const [atFirst] = useState(open);
  const [date, setDate] = useState(lesson.date);
  // A year being typed is for a moment one long ago.
  const pick = (to: string) => {
    setDate(to);
    if (to >= "2000") keepLesson({ ...lesson, date: to });
  };
  return (
    <details className="lesson-note" open={atFirst}>
      <summary>{new Date(`${lesson.date}T00:00`).toLocaleDateString("ja", { year: "numeric", month: "long", day: "numeric" })}</summary>
      <label>
        日付
        <input type="date" value={date} onChange={(e) => pick(e.target.value)} />
      </label>
      {FIELDS.map(([field, label, hint]) => (
        <label key={field}>
          {label}
          <textarea rows={3} placeholder={hint} value={lesson[field]} onChange={(e) => keepLesson({ ...lesson, [field]: e.target.value })} />
        </label>
      ))}
      <button className="link" onClick={() => confirm("このレッスンの記録を削除しますか？（元に戻せません）") && dropLesson(lesson.id)}>
        この記録を削除
      </button>
    </details>
  );
}

function Report({ runs, lessons }: { runs: Run[]; lessons: LessonNote[] }) {
  const songs = useSongs();
  const [note, setNote] = useState("");
  const text = useMemo(() => report(runs, (songs ?? []).map(({ key, song }) => ({ key, title: song.title, notes: song.notes, parts: partsOf(song) })), lessons), [runs, songs, lessons]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setNote("コピーしました"),
      () => setNote("コピーできませんでした。文章を選んでコピーしてください"),
    );
  // Turning it down is no error.
  const share = () => void navigator.share({ text }).catch(() => {});
  return (
    <section className="card">
      <h2>先生に見せるまとめ</h2>
      <p className="hint">前のレッスンのあと（なければこの2週間）の記録から作ります。</p>
      <pre className="report">{text}</pre>
      <div className="controls even">
        <button onClick={copy}>コピー</button>
        {"share" in navigator && <button onClick={share}>送る</button>}
      </div>
      <p className="kstatus" role="status">
        {note}
      </p>
    </section>
  );
}
