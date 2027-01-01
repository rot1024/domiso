import { allLessons, deleteLesson, saveLesson } from "../karaoke/takes-db";
import type { Part } from "../karaoke/SongShape";
import type { SongNote } from "../karaoke/song";
import { createStore, useStore } from "../store";
import { trialsOf, verdict } from "../trials/cause";
import { abilities, weakPatterns, type Ability } from "./abilities";
import type { Run } from "./marks";
import { historyOf, STUCK_DAYS, TENDS, testsOf } from "./menu";

/** A lesson with a teacher, as the singer noted it. */
export interface LessonNote {
  id: string;
  /** The day, e.g. "2027-01-15". */
  date: string;
  learned: string;
  /** What to mind until the next one. */
  todo: string;
  /** What to ask the next time. */
  ask: string;
}

const book = createStore<{ lessons: LessonNote[] | null; error: string }>({ lessons: null, error: "" });
export const useNotebook = () => useStore(book);

/** Newest first; those of one day stay as they are. */
const sorted = (ls: LessonNote[]) => [...ls].sort((a, b) => b.date.localeCompare(a.date));

const told = (what: string) => (e: unknown) => {
  console.error(e);
  book.set({ error: what });
};

export async function loadNotebook() {
  try {
    book.set({ lessons: sorted(await allLessons()), error: "" });
  } catch (e) {
    told("レッスンノートを読み込めませんでした")(e);
  }
}

export const dateOf = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

export function addLesson() {
  keepLesson({ id: crypto.randomUUID(), date: dateOf(new Date()), learned: "", todo: "", ask: "" });
}

/** Written down at every change, as the page may be closed at any moment. */
export function keepLesson(l: LessonNote) {
  const { lessons } = book.get();
  book.set({ lessons: sorted(lessons?.some((x) => x.id === l.id) ? lessons.map((x) => (x.id === l.id ? l : x)) : [l, ...(lessons ?? [])]), error: "" });
  saveLesson(l).catch(told("レッスンノートを保存できませんでした"));
}

export function dropLesson(id: string) {
  book.set({ lessons: (book.get().lessons ?? []).filter((x) => x.id !== id) });
  deleteLesson(id).catch(told("レッスンノートから削除できませんでした"));
}

/** The newest lesson if it has this written down. One of today is still being written: until then the one before. */
export function latest(lessons: LessonNote[], what: "todo" | "ask", now = Date.now()): LessonNote | undefined {
  const [last, before] = lessons;
  const l = last && !last[what].trim() && last.date >= dateOf(new Date(now)) ? before : last;
  return l?.[what].trim() ? l : undefined;
}

export interface ReportSong {
  key: string;
  title: string;
  notes: SongNote[];
  parts: Part[];
}

const DAY = 86400_000;
const shown = (v: number, unit: Ability["unit"]) => (v === Infinity ? "直らない" : unit === "ms" ? `${(v / 1000).toFixed(2)}秒` : `${v}${unit}`);
const day = (t: number) => new Date(t).toLocaleDateString("ja", { month: "long", day: "numeric" });

/** The day the time since which matters to a teacher began: the last lesson, if that was not long ago. */
function since(lessons: LessonNote[], now: number): number {
  const today = dateOf(new Date(now));
  const last = lessons.filter((l) => l.date < today).map((l) => l.date).sort().at(-1);
  const at = last ? new Date(`${last}T00:00`).getTime() : 0;
  return at > now - 60 * DAY ? at : now - 14 * DAY;
}

/** What a teacher should know, in plain text to be shown or sent. */
export function report(runs: Run[], songs: ReportSong[], lessons: LessonNote[], now = Date.now()): string {
  const from = since(lessons, now);
  const own = runs.filter((r) => Date.parse(r.at) >= from && Date.parse(r.at) <= now);
  const days = new Set(own.map((r) => new Date(r.at).toDateString())).size;
  const sung = (rs: Run[]) => rs.reduce((n, r) => n + r.marks.length + (r.unjudged ?? 0), 0);
  const aside = sung(own.filter((r) => r.aside));
  const block = (title: string, lines: string[]) => (lines.length ? [`■ ${title}`, ...lines.map((l) => `・${l}`), ""] : []);

  const figures = abilities(runs, now).flatMap((a) => (a.value === null ? [] : [`${a.label}: ${shown(a.value, a.unit)}${a.was === null ? "" : `（前の2週間 ${shown(a.was, a.unit)}）`}`]));
  const weak = weakPatterns(runs, now).sure.slice(0, 5).map((p) => `${p.name}: ${p.rate}%${p.tends ? `（${TENDS[p.tends]}）` : ""}`);
  const [test, before] = testsOf(runs.filter((r) => Date.parse(r.at) <= now));
  const stuck = songs.flatMap((song) => {
    const mine = runs.filter((r) => r.source === "song" && r.songKey === song.key);
    return song.parts.flatMap((p) => {
      const h = historyOf(song.notes.slice(p.first, p.last + 1), mine, false);
      if (!h || h.due !== null || h.tries < STUCK_DAYS) return [];
      return [`${song.title}「${p.name}」: ${h.tries}日歌って、前回合っていた音は${Math.round(h.ok * 100)}%`];
    });
  });
  const causes = songs.flatMap((song) => {
    const at = [...new Set(own.flatMap((r) => (r.kind === "cause" && r.songKey === song.key && r.trial?.from !== undefined ? [r.trial.from] : [])))];
    return at.flatMap((t) => {
      const v = verdict(trialsOf(runs, song.key, t, now));
      const part = song.parts.filter((p) => p.start <= t + 0.1).at(-1);
      return v ? [`${song.title}${part ? `「${part.name}」` : ""}の1フレーズ: ${v.found.map((f) => f.text).join("")}`] : [];
    });
  });
  const ask = latest(lessons, "ask", now)?.ask.split("\n").map((l) => l.trim().replace(/^・/, "")).filter(Boolean) ?? [];
  return [
    `歌の練習のまとめ（${day(from)}〜${day(now)}）`,
    "",
    ...block("聞きたいこと", ask),
    ...block("練習した量", [`${days}日、${sung(own)}音${aside ? `（うち、ほかの作業をしながら ${aside}音）` : ""}`]),
    ...block("練習しても直らない所", stuck),
    ...block("外す原因を調べた結果（疑い）", causes),
    ...block("外しやすい形（一発で音に入れた割合）", weak),
    ...block("この2週間の歌の力", figures),
    ...block("初めて聴く旋律を歌うテスト", test ? [`合っていた音 ${test.rate}%（${day(test.at)}）${before ? `、その前 ${before.rate}%（${day(before.at)}）` : ""}`] : []),
  ].join("\n").trim();
}
