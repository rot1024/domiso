import { segment } from "./phrases";
import type { Song, SongNote } from "./song";

/** Notes sung as one line: a transcribed lyric line, or a phrase between rests when there are no lyrics. */
export interface LineGroup {
  /** Indices into the song's notes, inclusive. */
  first: number;
  last: number;
  start: number;
  end: number;
  /** The lyric line as displayed, when known. */
  text?: string;
}

/** Groups the notes into lines: lyric lines where the song has them, phrases between rests elsewhere. */
export function lineGroups(song: Song): LineGroup[] {
  const notes = song.notes;
  const lines = song.lyrics ?? [];
  const byLine = new Map<number, number[]>();
  const rest: number[] = [];
  notes.forEach((n, i) => {
    const k = lines.findIndex((l) => n.start >= l.start - 0.05 && n.start < l.end);
    if (k < 0) rest.push(i);
    else byLine.set(k, [...(byLine.get(k) ?? []), i]);
  });
  const groups: LineGroup[] = [];
  for (const [k, idx] of byLine) {
    groups.push(group(notes, idx[0], idx[idx.length - 1], lines[k].text));
  }
  // Phrases are found among the remaining notes only, then mapped back to song indices.
  const others = rest.map((i) => notes[i]);
  if (others.length) {
    for (const p of segment(others).phrases) {
      // A phrase may span a lyric line it doesn't belong to; keep only consecutive runs.
      let runStart = p.first;
      for (let j = p.first; j <= p.last; j++) {
        if (j === p.last || rest[j + 1] !== rest[j] + 1) {
          groups.push(group(notes, rest[runStart], rest[j]));
          runStart = j + 1;
        }
      }
    }
  }
  return groups.sort((a, b) => a.start - b.start);
}

function group(notes: SongNote[], first: number, last: number, text?: string): LineGroup {
  return { first, last, start: notes[first].start, end: notes[last].end, ...(text ? { text } : {}) };
}

/** How long before a line starts it is shown, so it can be read before singing. */
const LOOK_AHEAD = 1.5;

/** The line being sung at `t`, or the next one when it starts soon; null in longer rests. */
export function lineAt(groups: LineGroup[], t: number): LineGroup | null {
  // Prefer the line under way; between lines, the coming one takes over early.
  const current = groups.find((g) => g.start <= t && t < g.end);
  if (current) return current;
  return groups.find((g) => g.start > t && g.start - t <= LOOK_AHEAD) ?? null;
}

/**
 * Shows the current line as syllables over their note names, the note being sung highlighted.
 * Redraws only when the line or the sung note changes.
 */
export class LyricPanel {
  private groups: LineGroup[];
  private shown: LineGroup | null = null;
  private cells: HTMLElement[] = [];
  private activeCell = -2;

  constructor(
    private el: HTMLElement,
    private notes: SongNote[],
    song: Song,
    private names: string[],
  ) {
    this.groups = lineGroups(song);
    el.hidden = false;
    el.replaceChildren();
  }

  update(t: number) {
    const g = lineAt(this.groups, t);
    if (g !== this.shown) {
      this.shown = g;
      this.render(g);
    }
    if (!g) return;
    let active = -1;
    for (let i = g.first; i <= g.last; i++) {
      if (this.notes[i].start <= t && t < this.notes[i].end) active = i - g.first;
    }
    if (active !== this.activeCell) {
      this.cells[this.activeCell]?.classList.remove("on");
      this.cells[active]?.classList.add("on");
      this.activeCell = active;
    }
  }

  private render(g: LineGroup | null) {
    this.cells = [];
    this.activeCell = -2;
    if (!g) {
      this.el.replaceChildren();
      return;
    }
    const text = document.createElement("div");
    text.className = "lyric-text";
    text.textContent = g.text ?? "";
    const row = document.createElement("div");
    row.className = "lyric-notes";
    for (let i = g.first; i <= g.last; i++) {
      const cell = document.createElement("span");
      cell.className = "lyric-cell";
      const kana = document.createElement("span");
      kana.className = "kana";
      kana.textContent = this.notes[i].lyric ?? "";
      const name = document.createElement("span");
      name.className = "solfa";
      name.textContent = this.names[i];
      cell.append(kana, name);
      row.append(cell);
      this.cells.push(cell);
    }
    this.el.replaceChildren(text, row);
  }
}
