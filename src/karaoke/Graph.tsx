import { useEffect, useMemo, useRef, type ClipboardEvent, type RefObject } from "react";
import { useFrame, useLive } from "../controls";
import { copyText, lineAt, lineGroups, type CopyPart } from "./lyric-panel";
import type { KaraokePlayer } from "./player";
import { KaraokeView } from "./view";

interface Props {
  player: KaraokePlayer;
  tolerance: number;
  showContour: boolean;
  /** Called with the song time that was tapped. */
  onTap?: (t: number) => void;
}

/** The bars of a song, flowing past while it plays. */
export function Graph({ player, tolerance, showContour, onTap }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<KaraokeView | null>(null);
  useEffect(() => {
    view.current = new KaraokeView(canvas.current!, player, { tolerance, showContour });
  }, [player, tolerance, showContour]);
  useFrame(() => {
    if (canvas.current?.offsetParent) view.current?.draw(); // not while its screen is hidden
  });
  return (
    <canvas
      ref={canvas}
      className="tall"
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        if (view.current) onTap?.(view.current.timeAtX((e.clientX - box.left) / box.width));
      }}
    />
  );
}

/** The current line as syllables over their note names, the note being sung highlighted. */
export function LyricPanel({ player }: { player: KaraokePlayer }) {
  const { song } = player;
  const groups = useMemo(() => lineGroups(song), [song]);
  const row = useRef<HTMLDivElement>(null);
  const shown = useLive(() => lineAt(groups, player.position));
  const active = useLive(() => player.notes.findIndex((n) => n.start <= player.position && player.position < n.end));
  // For a moment after the notes were changed, the line may still be one of before.
  const g = shown && groups.includes(shown) ? shown : null;
  return (
    <div className="lyric-panel" onCopy={(e) => copy(e, row)}>
      {g && (
        <>
          <div className="lyric-text">{g.text ?? ""}</div>
          <div className="lyric-notes" ref={row}>
            {player.notes.slice(g.first, g.last + 1).map((n, i) => (
              <span key={i} className={g.first + i === active ? "lyric-cell on" : "lyric-cell"}>
                <span className="kana">{n.lyric ?? ""}</span>
                <span className="solfa">{player.names[g.first + i]}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * A selection drags across syllables and note names together, since each sits over the other.
 * Where the drag started picks what is copied: from a syllable the lyrics, from a note name the notes.
 */
function copy(e: ClipboardEvent, row: RefObject<HTMLDivElement | null>) {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !row.current) return;
  const cells = [...row.current.children].filter((c) => sel.containsNode(c, true));
  if (!cells.length) return;
  const start = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
  const part: CopyPart = start?.closest(".kana") ? "kana" : start?.closest(".solfa") ? "solfa" : "both";
  const parts = cells.map((c) => ({
    kana: c.querySelector(".kana")?.textContent ?? "",
    solfa: c.querySelector(".solfa")?.textContent ?? "",
  }));
  e.clipboardData.setData("text/plain", copyText(parts, part));
  e.preventDefault();
}
