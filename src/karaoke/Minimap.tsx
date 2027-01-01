import { memo, useEffect, useMemo, useRef, type PointerEvent, type RefObject } from "react";
import { clock, useFrame } from "../controls";
import type { HarmonySpan } from "./harmony";
import type { KaraokePlayer } from "./player";
import type { SheetNote } from "./sheet";

interface Props {
  notes: SheetNote[];
  harmonies: HarmonySpan[];
  /** When the chosen note is sung. */
  at: number | null;
  duration: number;
  /** Pixels per second of the picture below. */
  scale: number;
  player: KaraokePlayer | null;
  scroller: RefObject<HTMLDivElement | null>;
}

/** The whole song in the width of the page. The frame shows the part that is seen below, and can be dragged. */
export const Minimap = memo(function Minimap({ notes, harmonies, at, duration, scale, player, scroller }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  /** How far from the left of the frame it was taken hold of, in seconds. */
  const grab = useRef<number | null>(null);
  const percent = (t: number) => `${(t / duration) * 100}%`;

  // Not a layout effect: the scroller comes after this in the page, and is not there yet by then.
  useEffect(() => {
    const box = scroller.current!;
    const follow = () => {
      frame.current!.style.left = percent(box.scrollLeft / scale);
      frame.current!.style.width = percent(Math.min(box.clientWidth / scale, duration));
    };
    follow();
    const watch = new ResizeObserver(follow);
    watch.observe(box);
    box.addEventListener("scroll", follow);
    return () => {
      watch.disconnect();
      box.removeEventListener("scroll", follow);
    };
  }, [scroller, scale, duration]);

  useFrame(() => {
    if (player) head.current!.style.left = percent(player.position);
  });

  const [plain, doubtful] = useMemo(() => {
    const pitches = notes.map((n) => n.midi);
    const low = Math.min(...pitches);
    const high = Math.max(...pitches, low + 6);
    const path = (doubt: boolean) =>
      notes
        .filter((n) => !!n.doubt?.length === doubt)
        .map((n) => `M${n.start.toFixed(2)} ${(12 + (76 * (high - n.midi)) / (high - low)).toFixed(1)}H${n.end.toFixed(2)}`)
        .join("");
    return [path(false), path(true)];
  }, [notes]);

  const time = (e: PointerEvent) => {
    const r = root.current!.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * duration;
  };
  const move = (e: PointerEvent) => {
    if (grab.current !== null) scroller.current!.scrollLeft = (time(e) - grab.current) * scale;
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const box = scroller.current!;
    const [left, wide] = [box.scrollLeft / scale, box.clientWidth / scale];
    const t = time(e);
    // Pressed beside the frame, it comes there with its middle.
    grab.current = t >= left && t <= left + wide ? t - left : wide / 2;
    e.currentTarget.setPointerCapture(e.pointerId);
    move(e);
  };
  const up = () => void (grab.current = null);

  return (
    <div
      ref={root}
      className="minimap"
      aria-hidden
      title="曲の全体。枠をドラッグするか、行きたい所を押すと移動します"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <svg viewBox={`0 0 ${duration} 100`} preserveAspectRatio="none">
        {harmonies.map((s) => (
          <rect key={s.first} x={s.start} width={s.end - s.start} height={100} />
        ))}
        <path d={plain} />
        <path className="doubtful" d={doubtful} />
      </svg>
      {Array.from({ length: Math.floor(duration / 30) }, (_, i) => (i + 1) * 30).map((t) => (
        <span key={t} className="minute" style={{ left: percent(t) }}>
          {clock(t)}
        </span>
      ))}
      {at !== null && <div className="chosen" style={{ left: percent(at) }} />}
      <div ref={head} className="head" />
      <div ref={frame} className="frame" />
    </div>
  );
});
