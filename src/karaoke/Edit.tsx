import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { openPlayback } from "../audio";
import { Seek, Speed, Time, useFrame, useLive, Volumes } from "../controls";
import { go } from "../nav";
import { usePrefs } from "../prefs";
import type { Sound } from "../sound";
import { midiName, midiToFreq } from "../theory";
import { describe, expressionsOf, KINDS, LABELS, SHAPES } from "./expression";
import { applyMix, checkingChannels, FIRST_MIX, MixChecks, openChecking } from "./checking";
import { markUnsaved, saveSong, voiceOffset, type AudioFiles, type Holder } from "./files";
import { harmonySpans } from "./harmony";
import { notesDo, solfa } from "./key";
import { lineGroups } from "./lyric-panel";
import { ANALYSIS_RATE, decodeForAnalysis, harmonyInWorker } from "./load";
import { Minimap } from "./Minimap";
import type { KaraokePlayer } from "./player";
import { layoutOf, Roll, RowNames } from "./Roll";
import * as sheets from "./sheet";
import type { Sheet } from "./sheet";
import { Refit } from "./Refit";
import { noteAt, type Song } from "./song";

interface Request {
  song: Song;
  files: AudioFiles;
  /** The screen to go back to. */
  back: Holder;
  /** Gets the corrected song, when something was changed. */
  onDone: (song: Song) => void;
  /** Gets it after every change, to be stored at once. */
  onChange?: (song: Song) => void;
}
export interface EditStart extends Request {
  opening: Promise<{ player: KaraokePlayer; sound: Sound }>;
}

/** Called from a tap, so audio can start. */
export function openEditor(request: Request) {
  const opening = openChecking(request.song, request.files, FIRST_MIX, 1).then(async (player) => ({ player, sound: (await openPlayback()).sound }));
  opening.catch(() => {}); // shown by the screen, which waits for it too
  go({ id: "edit", start: { ...request, opening } });
}

/** Pixels per second. */
const SCALES = [30, 45, 70, 100, 150, 220, 320];
const FIRST_SCALE = 3;
/** A line is played from a little before it to a little after. */
const LEAD = 0.4;
const TAIL = 0.3;
/** Space left before the place the picture is moved to, as a share of its width. */
const MARGIN = 0.12;

/** Height kept free below the picture for a scroll bar that lies over it. */
const BAR_ROOM = 14;

export function Edit({ start }: { start: EditStart }) {
  const { files, back, onDone, onChange } = start;
  const { fixedDo } = usePrefs();
  const [first] = useState(() => sheets.sheetOf(start.song));
  const [history, setHistory] = useState(() => sheets.historyOf(first));
  /** What is being dragged, before it counts. */
  const [preview, setPreview] = useState<Sheet | null>(null);
  const [selected, setSelected] = useState(0);
  const [scaleStep, setScaleStep] = useState(FIRST_SCALE);
  const [snapping, setSnapping] = useState(false);
  const [looping, setLooping] = useState(false);
  const [mix, setMix] = useState(FIRST_MIX);
  const [speed, setSpeed] = useState(1);
  const wanted = useRef({ mix, speed });
  wanted.current = { mix, speed };
  const [dragged, setDragged] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [audio, setAudio] = useState<{ player: KaraokePlayer; sound: Sound } | null>(null);
  const player = audio?.player ?? null;
  const playing = useLive(() => !!player?.isPlaying);
  const rollBox = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** The height the picture can have: what the rest of the screen leaves. */
  const [room, setRoom] = useState(300);
  const playhead = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLInputElement>(null);

  const scale = SCALES[scaleStep];
  const { now } = history;
  const shown = preview ?? now;
  const song = useMemo(() => (now === first ? start.song : sheets.songOf(start.song, now)), [start.song, first, now]);
  const { duration } = song;
  const stored = useRef(song);
  useEffect(() => {
    if (stored.current !== song) onChange?.(song);
    stored.current = song;
  }, [song]);
  const index = Math.min(selected, now.notes.length - 1);
  const note = shown.notes[index] as sheets.SheetNote | undefined;
  const names = useMemo(() => {
    const dos = notesDo({ ...song, notes: shown.notes }, fixedDo);
    return shown.notes.map((n, i) => solfa(n.midi, dos[i]));
  }, [song.keys, shown.notes, fixedDo]);
  const expressions = useMemo(() => expressionsOf({ ...song, notes: shown.notes }), [song.contour, shown.notes]);
  const expressive = expressions.filter((e) => e.length).length;
  const harmonies = useMemo(() => harmonySpans(shown.notes), [shown.notes]);
  const phrase = useMemo(() => lineGroups(song).find((g) => g.first <= index && index <= g.last), [song, index]);
  // By the notes that count: while one is dragged, the rows stay where they are.
  const layout = useMemo(() => layoutOf(now.notes, room), [now.notes, room]);
  /** With rows as low as they get. The panels below give way to this much, as they can be scrolled. */
  const least = useMemo(() => layoutOf(now.notes, 0).height + BAR_ROOM + 2, [now.notes]);
  const doubtful = now.notes.filter((n) => n.doubt?.length).length;

  useEffect(() => {
    let gone = false;
    start.opening.then(
      (a) => {
        if (gone) return a.player.stop();
        a.player.seek(start.song.notes[0]?.start ?? 0);
        // As chosen while the files were opening.
        applyMix(a.player, wanted.current.mix, start.song, files);
        a.player.speed = wanted.current.speed;
        setAudio(a);
      },
      (e) => setError(`音声を開けませんでした: ${e instanceof Error ? e.message : e}`),
    );
    return () => void (gone = true);
  }, [start]);
  useEffect(() => () => player?.stop(), [player]);
  useEffect(() => player?.setSong(song), [player, song]);

  useLayoutEffect(() => {
    const box = rollBox.current!;
    const measure = () => {
      const bar = scroller.current!.offsetHeight - scroller.current!.clientHeight; // one that takes up room itself
      setRoom(box.clientHeight - bar - BAR_ROOM);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [scale]); // a short song may need no scroll bar any more

  // --- The picture follows the sound, and what is chosen ---

  const reveal = useCallback(
    (t: number, smooth = false) => {
      const box = scroller.current!;
      const x = t * scale;
      if (x >= box.scrollLeft && x <= box.scrollLeft + box.clientWidth * (1 - MARGIN)) return;
      box.scrollTo({ left: x - box.clientWidth * MARGIN, behavior: smooth ? "smooth" : "auto" });
    },
    [scale],
  );
  /** Whether the playhead was in sight; someone who has scrolled away while it plays is let be. */
  const inSight = useRef(false);
  useFrame(() => {
    if (!player) return;
    const box = scroller.current!;
    const x = player.position * scale;
    playhead.current!.style.transform = `translateX(${x}px)`;
    const right = box.scrollLeft + box.clientWidth;
    if (player.isPlaying && !preview && inSight.current && x > right - box.clientWidth * MARGIN) box.scrollLeft = x - box.clientWidth * MARGIN;
    inSight.current = x >= box.scrollLeft && x <= box.scrollLeft + box.clientWidth;
  });
  // What is in the middle stays there when the scale changes; at first, the singing begins at the left.
  const middle = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current!;
    if (middle.current === null) box.scrollLeft = Math.max(0, (now.notes[0]?.start ?? 0) - 1) * scale;
    else box.scrollLeft = middle.current * scale - box.clientWidth / 2;
    const seen = () => (middle.current = (box.scrollLeft + box.clientWidth / 2) / scale);
    seen();
    box.addEventListener("scroll", seen);
    return () => box.removeEventListener("scroll", seen);
  }, [scale]);

  // --- Playing ---

  const live = useRef({ song, index, reveal });
  live.current = { song, index, reveal };
  const playLine = (again: boolean) => {
    const { song, index, reveal } = live.current;
    const line = lineGroups(song).find((g) => g.first <= index && index <= g.last);
    if (!player || !line) return;
    const done = () => {
      // The line is looked up anew, as it or the choice may have changed.
      if (again) playLine(true);
    };
    player.playRange(Math.max(0, line.start - LEAD), line.end + TAIL, done);
    reveal(Math.max(0, line.start - LEAD));
  };
  const toggle = () => {
    if (!player) return;
    void openPlayback(); // wakes the audio up when the browser has put it to sleep
    const on = player.isPlaying;
    player.stop();
    if (on) return;
    if (looping) return playLine(true);
    // From the beginning of the note, or it would not be heard.
    const i = noteAt(song.notes, player.position);
    if (i >= 0) player.seek(song.notes[i].start);
    player.play();
    reveal(player.position);
  };
  const seek = (t: number) => {
    if (!player) return;
    const on = player.isPlaying;
    player.stop();
    player.seek(t);
    if (on) player.play();
    if (on && looping) setLooping(false); // it goes on from there, past the line
    inSight.current = true;
  };
  const playNote = () => {
    void openPlayback();
    if (player && note) player.playRange(note.start, note.end, () => player.seek(note.start));
  };
  const setLoop = (on: boolean) => {
    setLooping(on);
    if (!player?.isPlaying) return;
    void openPlayback();
    player.stop();
    if (on) playLine(true);
    else player.play();
  };
  const beep = (midi: number) => {
    if (!audio || audio.player.isPlaying) return;
    audio.sound.tone(midiToFreq(midi + song.offsetCents / 100), audio.sound.ctx.currentTime, 0.25, 0.15, "triangle");
  };

  // --- Changing ---

  const commit = (next: Sheet, tag = "") => {
    setPreview(null);
    if (next === now) return;
    setHistory((h) => sheets.edited(h, next, tag));
    markUnsaved(back);
  };
  const travel = (by: (h: sheets.History) => sheets.History) => {
    setPreview(null);
    setHistory(by);
  };
  const choose = (i: number) => {
    const n = now.notes[i];
    if (!n) return;
    setSelected(i);
    if (i !== index) setHistory((h) => ({ ...h, tag: "" }));
    if (player && !player.isPlaying) player.seek(n.start);
  };
  const goTo = (i: number) => {
    choose(i);
    const n = now.notes[i];
    if (!n) return;
    reveal(n.start, true);
    const box = rollBox.current!; // scrolls up and down only in a low window
    const y = layout.y(n.midi);
    if (y < box.scrollTop + layout.row || y > box.scrollTop + box.clientHeight - layout.row) box.scrollTop = y - box.clientHeight / 2;
  };
  const tune = (by: number) => {
    if (!note) return;
    commit(sheets.setMidi(now, index, note.midi + by));
    beep(note.midi + by);
  };
  /** Where a note is cut: where the sound is, if that is within it. */
  const split = () => {
    if (!note) return;
    const t = player?.position ?? 0;
    commit(sheets.splitNote(now, index, t > note.start + 0.02 && t < note.end - 0.02 ? t : (note.start + note.end) / 2));
  };
  const remove = () => note && commit(sheets.removeNote(now, index));
  const merge = () => note && commit(sheets.mergeNotes(now, index));
  const add = () => {
    const t = player?.position ?? 0;
    const midi = sheets.heardMidi(song, t, t + 0.3) ?? note?.midi ?? 60;
    const made = sheets.addNote(now, t, t + 0.3, midi, duration);
    if (made.index === null) return setError("そこには音符を足すすき間がありません。再生位置を、音符のない所へ動かしてください");
    setError("");
    commit(made.sheet);
    setSelected(made.index);
  };
  const nextDoubt = () => {
    const from = now.notes.findIndex((n, i) => i > index && n.doubt?.length);
    const i = from >= 0 ? from : now.notes.findIndex((n) => n.doubt?.length);
    if (i >= 0) goTo(i);
  };

  const nextExpression = () => {
    const from = expressions.findIndex((e, i) => i > index && e.length);
    const i = from >= 0 ? from : expressions.findIndex((e) => e.length);
    if (i >= 0) goTo(i);
  };

  const nextHarmony = () => {
    const s = harmonies.find((s) => s.first > index) ?? harmonies[0];
    if (s) goTo(s.first);
  };
  const voice = files.get(song.vocalsFile ?? song.audioName);
  const [refitting, setRefitting] = useState(false);
  /** Takes over lyrics placed anew, unless the notes have changed since `base`. */
  const refit = async (base: Sheet, make: (song: Song) => Sheet, signal: AbortSignal): Promise<boolean> => {
    while (held.current) await new Promise((r) => setTimeout(r, 50)); // see findHarmonies
    if (signal.aborted || latestNow.current !== base) return false;
    const next = make(live.current.song);
    commit(next);
    const i = next.notes.findIndex((n, k) => n !== base.notes[k]);
    if (i >= 0) {
      setSelected(i);
      if (player && !player.isPlaying) player.seek(next.notes[i].start);
      live.current.reveal(next.notes[i].start, true);
    }
    return true;
  };
  /** How far the search for harmony is, while it runs. */
  const [searching, setSearching] = useState<number | null>(null);
  /** What came of it. */
  const [foundText, setFoundText] = useState("");
  const search = useRef<() => void>(() => {});
  useEffect(() => () => search.current(), []);
  const findHarmonies = async () => {
    if (!voice) return;
    const base = now;
    let gone = false;
    search.current = () => (gone = true);
    setSearching(0);
    setError("");
    setFoundText("");
    try {
      const { samples } = await decodeForAnalysis(await voice.arrayBuffer());
      if (gone) return;
      const job = harmonyInWorker(samples.slice(Math.round(voiceOffset(song) * ANALYSIS_RATE)), song, setSearching);
      search.current = () => ((gone = true), job.cancel());
      const found = await job.promise;
      // A drag goes on from the notes it began with, and would undo what comes in between.
      while (held.current && !gone) await new Promise((r) => setTimeout(r, 50));
      if (gone) return;
      const { notes } = latestNow.current;
      if (!sheets.sameTimes(notes, base.notes)) setError("調べている間に音符の時刻か高さが変わったので、ハモリの結果は使いませんでした。もう一度調べてください");
      else {
        setHistory((h) => (sheets.sameTimes(h.now.notes, base.notes) ? sheets.edited(h, sheets.withHarmony(h.now, found)) : h));
        if (sheets.withHarmony(latestNow.current, found) !== latestNow.current) markUnsaved(back);
        const count = harmonySpans(found).length;
        const replaced = notes.some((n, i) => n.harmony && n.harmony !== found[i].harmony) ? "。前の印と置き換えました（「元に戻す」で戻せます）" : "";
        setFoundText((count ? `${count}か所見つかりました` : "ハモリは見つかりませんでした") + replaced);
      }
    } catch (e) {
      if (!gone) setError(`ハモリを調べられませんでした: ${e instanceof Error ? e.message : e}`);
    }
    if (!gone) setSearching(null);
  };
  /** Whether a finger or button is down, and maybe drags a note. */
  const held = useRef(false);
  useEffect(() => {
    const down = () => (held.current = true);
    const up = () => void setTimeout(() => (held.current = false)); // once the change it made is drawn
    const ends = ["pointerup", "pointercancel"];
    window.addEventListener("pointerdown", down);
    ends.forEach((e) => window.addEventListener(e, up));
    return () => {
      window.removeEventListener("pointerdown", down);
      ends.forEach((e) => window.removeEventListener(e, up));
    };
  }, []);
  const latestNow = useRef(now);
  latestNow.current = now;

  const beeped = useRef<number | null>(null);
  const handlers = {
    onSelect: (i: number, kind: string) => {
      choose(i);
      beeped.current = now.notes[i].midi;
      if (kind === "word") word.current?.focus(); // at once, or a phone would not show its keyboard
      if (kind !== "word" && kind !== "line") word.current?.blur();
    },
    onPreview: (s: Sheet | null, i: number | null) => {
      setPreview(s);
      const midi = s && i !== null ? s.notes[i].midi : null;
      if (midi !== null && midi !== beeped.current) beep(midi);
      beeped.current = midi;
    },
    onCommit: (s: Sheet, made: number | null) => {
      commit(s);
      if (made !== null) setSelected(made);
    },
    onSeek: seek,
  };
  // The picture is drawn anew only when what it shows changes, not whenever a handler is made.
  const latest = useRef(handlers);
  latest.current = handlers;
  const steady = useMemo(
    (): typeof handlers => ({
      onSelect: (...a) => latest.current.onSelect(...a),
      onPreview: (...a) => latest.current.onPreview(...a),
      onCommit: (...a) => latest.current.onCommit(...a),
      onSeek: (...a) => latest.current.onSeek(...a),
    }),
    [],
  );

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    const el = e.target as HTMLElement;
    if (el.matches("input:not([type=checkbox], [type=range]), select, textarea, summary") || e.isComposing) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (el.matches("[type=range]") && /^(Arrow|Home|End|Page)/.test(key)) return; // those move the slider
    // Held down, only the keys that go through notes or steps repeat.
    if (e.repeat && [" ", "s", "m", "a", "p", "Delete", "Backspace"].includes(key)) return;
    if (e.ctrlKey || e.metaKey) {
      if (key === "z") travel(e.shiftKey ? sheets.redone : sheets.undone);
      else if (key === "y") travel(sheets.redone);
      else return;
    } else if (e.altKey) return;
    else if (key === " ") {
      // A control reached with the keyboard keeps the space key for itself.
      if (el.matches("button, input")) {
        if (el.matches(":focus-visible")) return;
        el.blur();
      }
      toggle();
    } else if (key === "ArrowLeft") goTo(index - 1);
    else if (key === "ArrowRight") goTo(index + 1);
    else if (key === "ArrowUp") tune(1);
    else if (key === "ArrowDown") tune(-1);
    else if (key === "Delete" || key === "Backspace") remove();
    else if (key === "s") split();
    else if (key === "m") merge();
    else if (key === "a") add();
    else if (key === "n") nextDoubt();
    else if (key === "e") nextExpression();
    else if (key === "h") nextHarmony();
    else if (key === "p") playNote();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
  const typing = (e: ReactKeyboardEvent) => {
    // Safari ends the composition before the Enter that confirms it, which then has the key code 229.
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    goTo(index + (e.shiftKey ? -1 : 1));
  };

  const leave = () => {
    player?.stop();
    if (now !== first) onDone(song);
    go({ id: back });
  };
  const line = note && note.line !== sheets.NO_LINE ? note.line : null;
  /** For a note that belongs to none, the line sung last before it; null where there are no lines at all. */
  const nearLine = line ?? (now.lines.length ? Math.max(0, now.lines.filter((l) => l.start <= (note?.start ?? player?.position ?? 0)).length - 1) : null);
  const act = (label: string, hint: string, f: () => void, off = !note) => (
    <button title={hint} disabled={off} onClick={f}>
      {label}
    </button>
  );
  return (
    <main id="edit" className="screen">
      <header className="edit-head">
        <button className="back" onClick={leave}>
          ‹ もどる
        </button>
        <span className="title">{song.title}</span>
        {act("元に戻す", "⌘Z / Ctrl+Z", () => travel(sheets.undone), !history.past.length)}
        {act("やり直す", "⇧⌘Z / Ctrl+Y", () => travel(sheets.redone), !history.future.length)}
        <button onClick={() => saveSong(song, back)}>保存</button>
      </header>

      <Minimap notes={shown.notes} harmonies={harmonies} at={note?.start ?? null} {...{ duration, scale, player, scroller }} />
      <div className="roll-box" ref={rollBox} style={{ "--least": `${least}px` } as CSSProperties}>
        <RowNames layout={layout} lit={note?.midi ?? null} />
        <div className="roll-scroll" ref={scroller} style={{ minHeight: layout.height + BAR_ROOM }}>
          <div className="roll-inner" style={{ width: duration * scale }}>
            <Roll {...{ song, names, expressions, scale, layout, snapping }} sheet={shown} selected={index} {...steady} />
            <div className="playhead" ref={playhead} />
          </div>
        </div>
      </div>
      {player && <Seek player={player} dragged={dragged} onDrag={setDragged} onSeek={(t) => (seek(t), reveal(t))} />}

      <div className="edit-bar">
        <button className="play" disabled={!player} title="スペースキー" onClick={toggle}>
          {playing ? "一時停止" : "再生"}
        </button>
        {act("この音", "選んだ音だけを鳴らす（P）", playNote)}
        <label>
          <input type="checkbox" checked={looping} onChange={(e) => setLoop(e.target.checked)} /> この行をくり返す
        </label>
        {player && <Time player={player} dragged={dragged} />}
        <span className="gap" aria-hidden />
        {song.tempo && (
          <label title="Alt（Option）キーを押しながらドラッグすると、その間は揃えません">
            <input type="checkbox" checked={snapping} onChange={(e) => setSnapping(e.target.checked)} /> 拍に揃える
          </label>
        )}
        <button className="zoom" aria-label="縮小" title="縮小" disabled={!scaleStep} onClick={() => setScaleStep(scaleStep - 1)}>
          −
        </button>
        <button className="zoom" aria-label="拡大" title="拡大" disabled={scaleStep === SCALES.length - 1} onClick={() => setScaleStep(scaleStep + 1)}>
          ＋
        </button>
      </div>
      <p className="error">{error}</p>

      <div className="edit-panels">
        <section>
          <h2>{note ? `選んだ音：${names[index]}（${midiName(note.midi)}）` : "音符がありません"}</h2>
          <div className="edit-fields">
            <Field label="かな">
              <input
                ref={word}
                value={note?.lyric ?? ""}
                disabled={!note}
                placeholder="なし"
                title="Enter で次の音へ、Shift+Enter で前の音へ"
                onChange={(e) => commit(sheets.setLyric(now, index, e.target.value), "lyric")}
                onKeyDown={typing}
              />
            </Field>
            {act("半音下げる", "↓", () => tune(-1))}
            {act("半音上げる", "↑", () => tune(1))}
          </div>
          <div className="expressions" role="group" aria-label="表現">
            <span className="muted">表現</span>
            {KINDS.map((kind) => {
              const e = expressions[index]?.find((x) => x.kind === kind);
              return (
                <button key={kind} className={e ? "selected" : ""} aria-pressed={!!e} disabled={!note} onClick={() => commit(sheets.toggleExpression(now, index, song, kind))}>
                  <svg viewBox="-1 -1 12 10" aria-hidden>
                    <path d={SHAPES[kind]} />
                  </svg>
                  {e ? describe(e) : LABELS[kind]}
                </button>
              );
            })}
            {note?.expr && act("自動に戻す", "録音から見つけた表現に戻す", () => commit(sheets.findExpressions(now, index)))}
            {expressive > 0 && act(`次の表現へ（${expressive}音）`, "E", nextExpression)}
          </div>
          <div className="expressions harmonies" role="group" aria-label="ハモリ">
            <span className="muted">ハモリ</span>
            {([["above", "上"], ["below", "下"]] as const).map(([side, label]) => {
              const on = note?.harmony === side || note?.harmony === "both";
              return (
                <button key={side} className={on ? "selected" : ""} aria-pressed={on} disabled={!note} onClick={() => commit(sheets.toggleHarmony(now, index, side))}>
                  {label}
                </button>
              );
            })}
            {phrase && phrase.last > index && act("フレーズの終わりまで同じに", "この音の「上・下・なし」を、後ろの音にも付ける", () => commit(sheets.spreadHarmony(now, index, phrase.last)))}
            {harmonies.length > 0 && act(`次のハモリへ（${harmonies.length}か所）`, "H", nextHarmony)}
            {voice &&
              act(searching === null ? "声から調べる" : `調べています… ${Math.round(searching * 100)}%`, "お手本の声から、ハモリのある所を見つける。手で付けたハモリも置き換わる", () => void findHarmonies(), !note || searching !== null)}
            {foundText && <span className="muted" role="status">{foundText}</span>}
          </div>
          <div className="edit-actions">
            {act("2つに分ける", "再生位置で。位置が音の外なら真ん中で（S）", split)}
            {act("次の音とつなぐ", "M。同じ行の、続けて歌っている音だけ", merge, !sheets.canMerge(now, index))}
            {act("消す", "Delete", remove)}
            {act("再生位置に足す", "A。空いた所を横にドラッグしても足せます", add, !player)}
            {act("かなを1つ後ろへ送る", "この音から、行の終わりまで", () => commit(sheets.lyricsLater(now, index)))}
            {act("かなを1つ前へ送る", "この音から、行の終わりまで", () => commit(sheets.lyricsEarlier(now, index)))}
            {!!note?.doubt?.length && act("この音は合っている", "「自信なし」の印を外す", () => commit(sheets.confirmNote(now, index)))}
            {doubtful > 0 && act(`次の自信なしへ（残り${doubtful}）`, "N", nextDoubt)}
          </div>
          {line !== null && !refitting && (
            <Field label="この行の歌詞">
              <input value={shown.lines[line].text} onChange={(e) => commit(sheets.setLineText(now, line, e.target.value), `line ${line}`)} />
            </Field>
          )}
          {refitting && voice ? (
            <Refit {...{ song, voice }} sheet={now} line={nearLine} onFit={refit} onClose={() => setRefitting(false)} />
          ) : (
            voice && (
              <div className="edit-actions">
                {act(now.lines.length ? "歌詞を当てはめ直す" : "歌詞を当てはめる", now.lines.length ? "お手本の声を聞き直して、この行の音符とかなを作り直す。ほかの行はそのまま" : "お手本の声を聞き直して、曲全体の音符とかなを作り直す", () => setRefitting(true), false)}
              </div>
            )
          )}
          <p className="hint">
            バーを上下にドラッグすると音程、左右で時刻、端で長さが変わります。空いた所を押すと、そこから再生します。
          </p>
        </section>
        <section>
          <h2>聴き方</h2>
          <MixChecks
            {...{ song, files, mix }}
            onChange={(m) => {
              if (player) applyMix(player, m, song, files);
              setMix(m);
            }}
          />
          <Speed
            value={speed}
            onChange={(v) => {
              if (player) player.speed = v;
              setSpeed(v);
            }}
          />
          {player && <Volumes player={player} channels={checkingChannels(song, files)} />}
        </section>
      </div>
    </main>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field">
    <span>{label}</span>
    {children}
  </label>
);
