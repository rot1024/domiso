import { memo } from "react";
import { clock } from "../controls";
import { standing, type NoteState } from "../progress/abilities";
import { segment } from "./phrases";
import type { Song, SongNote } from "./song";

const HEIGHT = 40;
const BAR = 5;

/** The melody as bars, coloured by how each note was last sung. */
export const Shape = memo(function Shape({ notes, states, label }: { notes: SongNote[]; states: NoteState[]; label: string }) {
  if (!notes.length) return null;
  const from = notes[0].start;
  const length = notes[notes.length - 1].end - from;
  const midis = notes.map((n) => n.midi);
  const [low, high] = [Math.min(...midis), Math.max(...midis)];
  const path = (state: NoteState) =>
    notes
      .map((n, i) => {
        if (states[i] !== state) return "";
        const y = BAR / 2 + ((high - n.midi) / Math.max(1, high - low)) * (HEIGHT - BAR);
        return `M${(((n.start - from) / length) * 1000).toFixed(1)} ${y.toFixed(1)}H${(((n.end - from) / length) * 1000).toFixed(1)}`;
      })
      .join("");
  return (
    <svg className="shape" role="img" aria-label={label} viewBox={`0 0 1000 ${HEIGHT}`} preserveAspectRatio="none">
      {([null, "ok", "low", "high"] as const).map((s) => (
        <path key={String(s)} className={s ?? "unsung"} strokeWidth={BAR} vectorEffect="non-scaling-stroke" d={path(s)} />
      ))}
    </svg>
  );
});

export function ShapeLegend() {
  return (
    <p className="legend">
      <span className="ok">合う</span>
      <span className="low">低い</span>
      <span className="high">高い</span>
      <span className="unsung">まだ</span>
    </p>
  );
}

export interface Part {
  name: string;
  start: number;
  end: number;
  /** Indices into the song's notes: [first, last]. */
  first: number;
  last: number;
}

/** How many parts of a song are done, in words. */
export function partsDone(song: Song, states: NoteState[]): string {
  const parts = partsOf(song);
  const done = parts.filter((p) => standing(song.notes.slice(p.first, p.last + 1), states.slice(p.first, p.last + 1)) === "done").length;
  return states.some((s) => s !== null) ? `${parts.length}パート中${done}つ仕上がった` : "まだ歌っていない";
}

/** What a song is practised in: its named sections, or else the stretches between long breaks. */
export function partsOf(song: Song): Part[] {
  const { notes, lyrics } = song;
  const inside = (start: number, end: number) => {
    const first = notes.findIndex((n) => n.start >= start - 0.05);
    const last = notes.filter((n) => n.start < end - 0.05).length - 1;
    return first >= 0 && last >= first ? [{ first, last }] : [];
  };
  if (song.sections?.length) return song.sections.flatMap((s) => inside(s.start, s.end).map((x) => ({ name: s.name, start: s.start, end: s.end, ...x })));
  return segment(notes).blocks.flatMap((b) => {
    const line = lyrics?.find((l) => l.end > b.start + 0.05 && l.start < b.end);
    return inside(b.start, b.end).map((x) => ({ name: line?.text ?? `${clock(b.start)}〜${clock(b.end)}`, start: b.start, end: b.end, ...x }));
  });
}
