import { useEffect, useRef, useState } from "react";
import { keepAwake } from "../audio";
import { clock } from "../controls";
import { kanaOf, refitted, stretchOf, type Sheet } from "./sheet";
import type { Song } from "./song";
import { fitPart, lyricLines, partToPlace, type Sung } from "./transcribe";

interface Props {
  song: Song;
  sheet: Sheet;
  voice: Blob;
  /** The line to begin with; null in a song without lyrics, which gets them as a whole. */
  line: number | null;
  /** Gives the new sheet, made from the song as it is then. False if the sheet is no longer `base`, or it was stopped. */
  onFit: (base: Sheet, make: (song: Song) => Sheet, signal: AbortSignal) => Promise<boolean>;
  onClose: () => void;
}

const CHANGED = "当てはめている間に音符や歌詞が変わったので、やめました。もう一度当てはめてください";
const join = (lines: string[]) => lines.join("\n");

/** Places the lyrics of some lines anew, after they or their reading were corrected. */
export function Refit({ song, sheet, voice, line, onFit, onClose }: Props) {
  const [[first, last], setRange] = useState<[number, number]>(line === null ? [0, -1] : [line, line]);
  const inLines = (a: number, b: number): Sung => {
    const at = sheet.lines.slice(a, b + 1);
    return { text: at.map((l) => l.text), kana: at.map((_, k) => kanaOf(sheet, a + k)) };
  };
  const [begun] = useState(() => inLines(first, last));
  const [lyrics, setLyrics] = useState(join(begun.text));
  const [reading, setReading] = useState(join(begun.kana));
  /** The reading as last filled in, and the lyrics it was for. */
  const paired = useRef(begun);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const running = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => running.current?.abort(), []);

  /** Whether the texts are not those of the sheet, and must not be lost. */
  const typed = useRef(false);
  /** The lines of the sheet when it was last looked at, and where the range is in those that were there before and after a fit. */
  const seen = useRef(sheet.lines);
  const ranges = useRef(new WeakMap<Sheet["lines"], [number, number]>());
  /** What a run works on, until it gives its result. */
  const base = useRef<Sheet | null>(null);
  useEffect(() => {
    if (busy) {
      if (!base.current || base.current === sheet) return;
      running.current?.abort(); // its result would be of no use
      return setError(CHANGED);
    }
    if (seen.current !== sheet.lines) {
      const known = ranges.current.get(sheet.lines);
      if (!known && seen.current.length !== sheet.lines.length) return onClose();
      seen.current = sheet.lines;
      if (known) {
        // A fit was undone, or done again: the texts stay, to be corrected and placed once more.
        typed.current = true;
        return setRange(known);
      }
    }
    if (typed.current) return;
    paired.current = inLines(first, last);
    setLyrics(join(paired.current.text));
    setReading(join(paired.current.kana));
  }, [sheet, busy]);

  const at = stretchOf(sheet, first, last, song.duration);
  const extend = (k: number) => {
    const { text, kana } = inLines(k, k);
    const rows = reading.split("\n");
    // An empty row may be that of a line whose reading is not known.
    while (rows.length > lyricLines(lyrics).length && !rows[rows.length - 1].trim()) rows.pop();
    setLyrics(k < first ? `${text[0]}\n${lyrics}` : `${lyrics.trimEnd()}\n${text[0]}`);
    setReading((k < first ? [kana[0], ...rows] : [...rows, kana[0]]).join("\n"));
    const { current: p } = paired;
    paired.current = k < first ? { text: [...text, ...p.text], kana: [...kana, ...p.kana] } : { text: [...p.text, ...text], kana: [...p.kana, ...kana] };
    setRange([Math.min(first, k), Math.max(last, k)]);
  };
  const run = async () => {
    if (running.current) return;
    const own = (running.current = new AbortController());
    const task = { status: (s: string) => !own.signal.aborted && setStatus(s), signal: own.signal };
    base.current = sheet;
    setError("");
    setBusy(true);
    keepAwake(true, "refitting");
    try {
      const sung = await partToPlace(lyrics, reading, paired.current, task);
      paired.current = sung;
      setLyrics(join(sung.text));
      setReading(join(sung.kana));
      const made = await fitPart(song, voice, at, sung, task);
      base.current = null;
      const range: [number, number] = [first, first + made.lines.length - 1];
      const make = (now: Song) => {
        const next = refitted(sheet, at, made, now);
        ranges.current.set(sheet.lines, [first, last]).set(next.lines, range);
        seen.current = next.lines;
        return next;
      };
      if (!(await onFit(sheet, make, own.signal))) {
        if (own.signal.aborted) return setStatus("");
        throw new Error(CHANGED);
      }
      typed.current = false;
      setRange(range);
      const unsure = made.notes.filter((n) => n.doubt?.length).length;
      if (unsure > made.notes.length / 2) {
        setStatus("");
        return setError("当てはめましたが、半分以上の音に自信がありません。歌詞がこの範囲の歌と合っていないようです。「元に戻す」で戻すか、歌詞や範囲を直してもう一度当てはめてください");
      }
      setStatus(`当てはめました。${unsure ? `自信のない音が${unsure}個あります。` : ""}聴いて違っていれば、読みや範囲を直してもう一度当てはめられます`);
    } catch (e) {
      if (own.signal.aborted) return setStatus("");
      console.error(e);
      setStatus("");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = null;
      setBusy(false);
      keepAwake(false, "refitting");
    }
  };

  return (
    <div className="refit" role="group" aria-label="歌詞の当てはめ">
      <p className="muted">
        {last < first ? "曲全体" : `「${sheet.lines[first]?.text ?? ""}」${last > first ? `から${last - first + 1}行` : ""}`}（{clock(at.start)}〜{clock(at.end)}）に当てはめる
      </p>
      {last >= first && (
        <div className="edit-actions">
          <button disabled={busy || first === 0} onClick={() => extend(first - 1)}>
            前の行も含める
          </button>
          <button disabled={busy || last + 1 >= sheet.lines.length} onClick={() => extend(last + 1)}>
            次の行も含める
          </button>
        </div>
      )}
      <div className="lyrics-in">
        <label>
          <span>歌詞（歌う1行を、1行に）</span>
          <textarea rows={4} value={lyrics} readOnly={busy} onChange={(e) => ((typed.current = true), setLyrics(e.target.value))} />
        </label>
        <label>
          <span>読み（空の行は自動で付けます）</span>
          <textarea rows={4} value={reading} readOnly={busy} onChange={(e) => ((typed.current = true), setReading(e.target.value))} />
        </label>
      </div>
      <div className="edit-actions">
        <button className="primary" onClick={() => (busy ? running.current?.abort() : void run())}>
          {busy ? "やめる" : "当てはめる"}
        </button>
        <button onClick={onClose}>閉じる</button>
      </div>
      <p className="kstatus" role="status">
        {status}
      </p>
      <p className="error" role="alert">
        {error}
      </p>
      <p className="hint">
        {last < first
          ? "曲全体の音符は作り直されます（「元に戻す」で戻せます）。"
          : "この範囲の音符は作り直されます（「元に戻す」で戻せます）。抜けている行は、歌詞に書き足せば入ります。隣の行まで歌詞がずれているときは、その行も含めてください。"}
        初回だけ約100MBのモデルをダウンロードします。
      </p>
    </div>
  );
}
