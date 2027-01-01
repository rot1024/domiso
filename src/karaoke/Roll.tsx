import { memo, useEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from "react";
import { midiName } from "../theory";
import { atEnd, LABELS, SHAPES, type Expression } from "./expression";
import { harmonySpans, sideName } from "./harmony";
import { addNote, moveEnd, moveNote, moveStart, setMidi, snap, type Sheet, type SheetNote } from "./sheet";
import type { Song } from "./song";

/** Heights of the lanes: the times, the syllables and the lines of lyrics. */
const RULER = 18;
const WORDS = 26;
const LINES = 24;
const ROWS = [9, 30]; // the least and the most height of a semitone
/** Neighbouring points of the sung pitch further apart than this (semitones) are not joined. */
const MAX_JUMP = 2.5;

export interface Layout {
  low: number;
  high: number;
  row: number;
  wordsTop: number;
  height: number;
  y: (midi: number) => number;
}

/** The semitones of the song, and some around them to move notes to, share what the other lanes leave of the height. */
export function layoutOf(notes: SheetNote[], room: number): Layout {
  const pitches = notes.map((n) => n.midi);
  const [low, high] = pitches.length ? [Math.min(...pitches) - 3, Math.max(...pitches) + 3] : [55, 76];
  const row = Math.max(ROWS[0], Math.min(ROWS[1], (room - RULER - WORDS - LINES - 4) / (high - low + 1)));
  const wordsTop = RULER + (high - low + 1) * row + 4;
  return { low, high, row, wordsTop, height: wordsTop + WORDS + LINES, y: (midi) => RULER + (high - midi + 0.5) * row };
}

const BLACK = [1, 3, 6, 8, 10];

/** The names of the rows, which stay in place while the picture moves. */
export function RowNames({ layout: { low, high, row, height }, lit }: { layout: Layout; lit: number | null }) {
  return (
    <div className="row-names" style={{ height, paddingTop: RULER }} aria-hidden>
      {Array.from({ length: high - low + 1 }, (_, k) => high - k).map((m) => {
        const named = m === lit || m % 12 === 0 || (row >= 12 && !BLACK.includes(m % 12));
        const look = [BLACK.includes(m % 12) && "black", m % 12 === 0 && "octave", m === lit && "on"];
        return (
          <span key={m} className={look.filter(Boolean).join(" ")} style={{ height: row, fontSize: Math.min(row, 11) }}>
            {named ? midiName(m) : ""}
          </span>
        );
      })}
    </div>
  );
}

type Kind = "note" | "start" | "end" | "word" | "line" | "new";
interface Drag {
  /** The finger or button that drags. */
  pointer: number;
  kind: Kind;
  index: number;
  base: Sheet;
  x: number;
  y: number;
  /** A note is moved either in pitch or in time, whichever way it is dragged first. */
  way: "pitch" | "time" | null;
  next: Sheet | null;
  made: number | null;
}

interface Props {
  song: Song;
  sheet: Sheet;
  names: string[];
  expressions: Expression[][];
  selected: number;
  scale: number;
  layout: Layout;
  snapping: boolean;
  onSelect: (i: number, kind: Kind) => void;
  /** While something is dragged; null when it was given up. `index` is the note that changes. */
  onPreview: (s: Sheet | null, index: number | null) => void;
  onCommit: (s: Sheet, index: number | null) => void;
  /** A place without a note was pressed. */
  onSeek: (t: number) => void;
}

/** The notes as bars over the pitch that is sung, to be dragged into place. */
export const Roll = memo(function Roll({ song, sheet, names, expressions, selected, scale, layout, snapping, onSelect, onPreview, onCommit, onSeek }: Props) {
  const { low, high, row, y, wordsTop, height } = layout;
  const { duration, tempo } = song;
  const width = duration * scale;
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  /** An empty place was pressed and not dragged. */
  const empty = useRef(false);

  // touch-action alone may not keep a finger from scrolling, as Safari has not always minded it inside an SVG.
  useEffect(() => {
    const el = svg.current!;
    const hold = (e: TouchEvent) => {
      if (drag.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, []);

  const point = (e: MouseEvent) => {
    const box = svg.current!.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  };
  const targetOf = (e: MouseEvent) => (e.target as Element).closest<SVGElement>("[data-kind]");
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || drag.current) return;
    const target = targetOf(e);
    const [px, py] = point(e);
    empty.current = !target;
    const kind = (target?.dataset.kind ?? "new") as Kind;
    const index = Number(target?.dataset.index ?? 0);
    if (kind === "word" || kind === "line") return; // by a click, as a finger may be about to scroll
    if (target) onSelect(index, kind);
    // A finger on an empty place scrolls the picture.
    else if (py < RULER || py > wordsTop || e.pointerType === "touch") return;
    drag.current = { pointer: e.pointerId, kind, index, base: sheet, x: px, y: py, way: null, next: null, made: null };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const [px, py] = point(e);
    let [dx, dy] = [px - d.x, py - d.y];
    if (!d.next) {
      const reach = e.pointerType === "touch" ? 9 : d.kind === "new" ? 6 : 3;
      const far = Math.hypot(dx, dy);
      if (far < reach) return;
      d.way = Math.abs(dx) > Math.abs(dy) ? "time" : "pitch";
      // The way it took to tell a drag from a tap does not count, or the note would jump by it.
      if (d.kind !== "new") {
        const [x, y] = [(dx / far) * reach, (dy / far) * reach];
        [d.x, d.y, dx, dy] = [d.x + x, d.y + y, dx - x, dy - y];
      }
    }
    empty.current = false;
    const { base, index } = d;
    const n = base.notes[index];
    const at = (t: number) => (snapping && !e.altKey ? snap(t, tempo) : t);
    if (d.kind === "new") {
      const [a, b] = [Math.min(d.x, px), Math.max(d.x, px)];
      const made = addNote(base, at(a / scale), at(b / scale), high + 0.5 - (d.y - RULER) / row, duration);
      d.made = made.index;
      d.next = made.sheet;
    } else if (d.kind === "note") {
      d.next = d.way === "pitch" ? setMidi(base, index, n.midi - dy / row) : moveNote(base, index, at(n.start + dx / scale) - n.start, duration);
    } else d.next = d.kind === "start" ? moveStart(base, index, at(n.start + dx / scale)) : moveEnd(base, index, at(n.end + dx / scale), duration);
    onPreview(d.next, d.kind === "new" ? d.made : index);
  };
  const up = (e: PointerEvent) => {
    const d = drag.current;
    if (e.pointerId !== d?.pointer) return;
    drag.current = null;
    if (!d.next) return;
    if (e.type === "pointerup") onCommit(d.next, d.made);
    else onPreview(null, null);
  };
  const click = (e: MouseEvent) => {
    const target = targetOf(e);
    const kind = target?.dataset.kind as Kind | undefined;
    if (kind === "word" || kind === "line") onSelect(Number(target!.dataset.index), kind);
    else if (empty.current) onSeek(point(e)[0] / scale);
  };

  const sung = useMemo(() => {
    const { contour, hop, offsetCents } = song;
    let path = "";
    let last: number | null = null;
    contour.forEach((m, i) => {
      const v = m === null ? null : m - offsetCents / 100; // in the tuning of the bars
      if (v === null || v < low - 0.5 || v > high + 0.5) return void (last = null);
      path += `${last !== null && Math.abs(v - last) <= MAX_JUMP ? "L" : "M"}${(i * hop * scale).toFixed(1)} ${y(v).toFixed(1)}`;
      last = v;
    });
    return path;
  }, [song.contour, scale, low, high, row]);

  const back = useMemo(() => {
    const seconds = scale >= 80 ? 1 : scale >= 40 ? 2 : 5;
    const beats = (tempo?.beats ?? []).map((b) => `M${(b * scale).toFixed(1)} ${RULER}V${wordsTop}`).join("");
    return (
      <>
        {Array.from({ length: high - low + 1 }, (_, i) => low + i).map((m) => (
          <rect key={m} className={BLACK.includes(m % 12) ? "row black" : m % 12 === 0 ? "row octave" : "row"} x={0} y={y(m) - row / 2} width={width} height={row} />
        ))}
        <rect className="ruler" x={0} y={0} width={width} height={RULER} />
        <path className="beats" d={beats} />
        {Array.from({ length: Math.floor(duration / seconds) + 1 }, (_, i) => i * seconds).map((t) => (
          <text key={t} className="tick" x={t * scale + 3} y={RULER - 5}>
            {`${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`}
          </text>
        ))}
      </>
    );
  }, [tempo, duration, scale, low, high, row, wordsTop]);

  const lines = useMemo(() => {
    const out: { line: number; first: number; start: number; end: number }[] = [];
    sheet.notes.forEach((n, i) => {
      const last = out[out.length - 1];
      if (last?.line === n.line) last.end = n.end;
      else out.push({ line: n.line, first: i, start: n.start, end: n.end });
    });
    return out.filter((l) => l.line >= 0);
  }, [sheet.notes]);
  const current = sheet.notes[selected]?.line;
  const harmony = useMemo(() => harmonySpans(sheet.notes), [sheet.notes]);

  return (
    <svg ref={svg} className="roll" width={width} height={height} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onClick={click}>
      {back}
      {harmony.map((s) => (
        <g key={s.first} className="harmony">
          <rect x={s.start * scale} y={RULER} width={(s.end - s.start) * scale} height={wordsTop - RULER} />
          <rect className="edge" x={s.start * scale} y={wordsTop - 4} width={(s.end - s.start) * scale} height={3} />
          {/* Again and again, to be in sight wherever the picture is. */}
          {Array.from({ length: Math.ceil(((s.end - s.start) * scale) / 400) }, (_, k) => k * 400).map((x) => (
            <text key={x} x={s.start * scale + x + 4} y={wordsTop - 8}>
              {sideName(s.side, (s.end - s.start) * scale - x, s.side === "both" ? 54 : 42)}
            </text>
          ))}
        </g>
      ))}
      {sheet.notes.map((n, i) => (
        <Bar key={i} index={i} start={n.start} end={n.end} midi={n.midi} lyric={n.lyric ?? ""} doubtful={!!n.doubt?.length} name={names[i]} on={i === selected} {...{ scale, row, wordsTop }} y={y(n.midi)} />
      ))}
      <path className="sung" d={sung} />
      {sheet.notes.map((n, i) => expressions[i].length > 0 && <Marks key={i} of={expressions[i]} {...{ scale, row }} start={n.start} end={n.end} y={y(n.midi)} />)}
      {lines.map((l) => (
        <g key={l.first} className={l.line === current ? "lyric-line on" : "lyric-line"}>
          <svg x={l.start * scale} y={wordsTop + WORDS + 2} width={Math.max((l.end - l.start) * scale - 2, 2)} height={LINES - 4}>
            <rect data-kind="line" data-index={l.first} width="100%" height="100%" rx={3} />
            <text x={6} y={LINES - 10}>
              {sheet.lines[l.line].text}
            </text>
          </svg>
        </g>
      ))}
    </svg>
  );
});

/** How a note is sung, over its name and where it is heard. */
const Marks = memo(function Marks({ of, start, end, scale, row, y }: { of: Expression[]; start: number; end: number; scale: number; row: number; y: number }) {
  return of.map((e, k) => {
    const x = atEnd(e.kind) ? Math.max(start, end - 11 / scale) : start + Math.max(0, e.from ?? 0);
    const top = Math.max(RULER + 3 + 13 * k, y - row / 2 - 26 - 13 * (of.length - 1 - k));
    return (
      <g key={e.kind} className="expression" transform={`translate(${x * scale} ${top})`}>
        <path className="rim" d={SHAPES[e.kind]} />
        <path d={SHAPES[e.kind]} />
        <text x={14} y={9}>
          {LABELS[e.kind]}
        </text>
      </g>
    );
  });
});

interface BarProps {
  index: number;
  start: number;
  end: number;
  midi: number;
  lyric: string;
  doubtful: boolean;
  name: string;
  on: boolean;
  scale: number;
  row: number;
  wordsTop: number;
  y: number;
}

const Bar = memo(function Bar({ index, start, end, midi, lyric, doubtful, name, on, scale, row, wordsTop, y }: BarProps) {
  const left = start * scale;
  const wide = Math.max((end - start) * scale, 2);
  const top = y - row / 2;
  // A narrow bar keeps room in its middle to take hold of all of it.
  const inside = Math.min(8, wide / 3);
  const grip = { "data-index": index, y: top, width: inside + 3, height: row, className: "grip" };
  const state = `${on ? " on" : ""}${doubtful ? " doubtful" : ""}`;
  return (
    <g>
      <rect className={`note${state}`} data-kind="note" data-index={index} x={left} y={top} width={Math.max(wide - 1, 2)} height={row} rx={3}>
        <title>{`${lyric || "歌詞なし"} ${midiName(midi)}${doubtful ? "（自信なし）" : ""}\n上下にドラッグで音程、左右で時刻`}</title>
      </rect>
      <rect data-kind="start" x={left - 3} {...grip} />
      <rect data-kind="end" x={left + wide - inside} {...grip} />
      {(wide > 20 || on) && (
        <text className="name" x={left + 2} y={top - 3}>
          {name}
        </text>
      )}
      <g className={`word${state}`}>
        <rect data-kind="word" data-index={index} x={left} y={wordsTop} width={Math.max(wide - 1, 2)} height={WORDS} rx={3} />
        <text x={left + wide / 2} y={wordsTop + WORDS / 2 + 5}>
          {lyric || "・"}
        </text>
      </g>
    </g>
  );
});
