import { useEffect, useMemo, useRef, useState } from "react";
import { keepAwake, openPlayback } from "../audio";
import { clock, FileButton, Seek, Speed, Time, useLive, Volumes } from "../controls";
import { go } from "../nav";
import { usePrefs } from "../prefs";
import { createStore, useStore } from "../store";
import { applyMix, checkingChannels, FIRST_MIX, MixChecks, openChecking, type Mix } from "./checking";
import { openEditor } from "./Edit";
import { AudioFiles, isUnsaved, markUnsaved, plainName, saveSong } from "./files";
import { Graph, LyricPanel } from "./Graph";
import { openTranscribed } from "./library";
import { lineGroups, type LineGroup } from "./lyric-panel";
import type { KaraokePlayer } from "./player";
import type { Doubt, Song } from "./song";
import { isBacking, linesOf, lyricLines, lyricsToPlace, readingFor, transcribe, type Sung, type Task } from "./transcribe";

const AUDIO = "audio/*,.m4a,.mp3,.wav,.aac,.ogg,.flac";

const picked = createStore<{ voice: File | null; inst: File | null }>({ voice: null, inst: null });

/** Files dropped on this screen. */
export function dropFiles(files: File[]) {
  for (const f of files) picked.set(isBacking(f.name) ? { inst: f } : { voice: f });
}

interface Result {
  song: Song;
  sources: File[];
  files: AudioFiles;
  player: KaraokePlayer;
  /** Whether it was corrected by hand. */
  edited: boolean;
}

function audioOf(sources: File[]): AudioFiles {
  const files = new AudioFiles();
  for (const f of sources) files.add(f.name, f);
  return files;
}

/** Makes notes (and places lyrics) from vocals that are already separated, and plays them to be checked. */
export function Transcribe({ hidden }: { hidden: boolean }) {
  const { voice, inst } = useStore(picked);
  const [lyrics, setLyrics] = useState("");
  const [reading, setReading] = useState("");
  /** The reading as last filled in or corrected, and the lyrics it was for. */
  const paired = useRef<Sung>({ text: [], kana: [] });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const running = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [mix, setMix] = useState(FIRST_MIX);
  const [speed, setSpeed] = useState(1);
  /** As they are by the time a run is over. */
  const listening = useRef({ mix, speed });
  listening.current = { mix, speed };

  /** Runs one task at a time, which the button can stop. */
  const guarded = async (work: (task: Task) => Promise<void>) => {
    if (running.current) return;
    const own = (running.current = new AbortController());
    setError("");
    setBusy(true);
    keepAwake(true); // a phone that locks its screen would stop working on it
    try {
      await work({ status: setStatus, signal: own.signal });
    } catch (e) {
      setStatus("");
      if (!own.signal.aborted) {
        console.error(e);
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      running.current = null;
      setBusy(false);
      keepAwake(false);
    }
  };
  const fill = (sung: Sung) => {
    setReading(sung.kana.join("\n"));
    paired.current = sung;
  };
  const read = () =>
    void guarded(async (task) => {
      fill(await readingFor(lyricLines(lyrics), task));
      setStatus("読みを付けました。歌い方と違う所は直してください");
    });
  const correct = (text: string) => {
    setReading(text);
    const now = { text: lyricLines(lyrics), kana: linesOf(text) };
    if (now.text.length === now.kana.length) paired.current = now;
  };
  const run = () => {
    if (result?.edited && isUnsaved("transcribe") && !confirm("手で直した音符はまだ保存していません。採譜し直すと消えます。続けますか？")) return;
    void guarded(async (task) => {
      if (!voice) return;
      if (inst && plainName(inst.name) === plainName(voice.name)) throw new Error("声と伴奏のファイル名が同じです。どちらかの名前を変えてください");
      void openPlayback(); // inside the tap, so that the result can be played later
      const sung = await lyricsToPlace(lyrics, reading, paired.current, task);
      if (sung && sung.kana.join("\n") !== linesOf(reading).join("\n")) fill(sung);
      // Read at once: a picked file may not be readable later.
      const sources = await Promise.all([voice, ...(inst ? [inst] : [])].map(async (f) => new File([await f.arrayBuffer()], f.name)));
      const song = await transcribe({ voice, inst }, sung, task);
      const files = audioOf(sources);
      const player = await openChecking(song, files, listening.current.mix, listening.current.speed);
      task.signal.throwIfAborted();
      result?.player.stop();
      result?.files.release();
      setResult({ song, sources, files, player, edited: false });
      markUnsaved("transcribe");
      const off = song.offsetCents;
      setStatus(`音符 ${song.notes.length} 個${song.tempo ? `・テンポ ${song.tempo.bpm} BPM` : ""}・全体のずれ ${off > 0 ? "+" : ""}${off}¢`);
    });
  };
  /** Takes over a corrected song, unless another one was made meanwhile. */
  const corrected = (of: KaraokePlayer, song: Song) => setResult((r) => (r?.player === of ? { ...r, song, edited: true } : r));
  const back = () => {
    running.current?.abort();
    result?.player.pause();
    go({ id: "home" });
  };

  return (
    <main id="transcribe" className="screen" hidden={hidden}>
      <header className="screen-head">
        <button className="back" onClick={back}>
          ‹ もどる
        </button>
      </header>
      <h1>採譜</h1>
      <p className="hint">
        伴奏から分離した声の音声から、音符を作ります。歌詞を入れると、音節ごとの音符になります。 音声はこの端末の中だけで処理し、どこにも送りません。
      </p>
      <FileButton accept={AUDIO} onFiles={([f]) => picked.set({ voice: f })}>
        声の音声を選ぶ
        <small>{voice?.name}</small>
      </FileButton>
      <FileButton accept={AUDIO} onFiles={([f]) => picked.set({ inst: f })}>
        伴奏の音声を選ぶ（なくても可）
        <small>{inst?.name}</small>
      </FileButton>
      {inst && (
        <button className="secondary" onClick={() => picked.set({ inst: null })}>
          伴奏を外す
        </button>
      )}
      <div className="lyrics-in">
        <section>
          <h2>
            <label htmlFor="tLyrics">歌詞（なくても可）</label>
          </h2>
          <textarea id="tLyrics" rows={8} placeholder="歌う1行を、1行に書く" value={lyrics} onChange={(e) => setLyrics(e.target.value)} />
        </section>
        <section>
          <h2>
            <label htmlFor="tReading">読み</label>
          </h2>
          <textarea id="tReading" rows={8} placeholder="空のままなら、自動で付けます" value={reading} onChange={(e) => correct(e.target.value)} />
        </section>
      </div>
      <button className="secondary" disabled={busy} onClick={read}>
        歌詞に読みを付ける
      </button>
      <p className="hint">くり返しも、歌っているとおりに書きます。歌詞を使うときは、初回だけ約100MBのモデルをダウンロードします。</p>
      <button className="primary" disabled={!voice && !busy} onClick={() => (busy ? running.current?.abort() : run())}>
        {busy ? "やめる" : "採譜する"}
      </button>
      <p className="kstatus" role="status">
        {status}
      </p>
      <p className="error" role="alert">
        {error}
      </p>
      {result && <Check result={result} busy={busy} mix={mix} speed={speed} onMix={setMix} onSpeed={setSpeed} onSong={(song) => corrected(result.player, song)} />}
    </main>
  );
}

interface CheckProps {
  result: Result;
  /** Another one is being made, which would replace corrections made now. */
  busy: boolean;
  mix: Mix;
  speed: number;
  onMix: (m: Mix) => void;
  onSpeed: (v: number) => void;
  onSong: (song: Song) => void;
}

/** The notes that were made, to be listened to. */
function Check({ result, busy, mix, speed, onMix, onSpeed, onSong }: CheckProps) {
  const { song, files, player } = result;
  const { tolerance } = usePrefs();
  const [dragged, setDragged] = useState<number | null>(null);
  const playing = useLive(() => player.isPlaying);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => void root.current!.scrollIntoView({ behavior: "smooth" }), [player]);

  const toggle = () => {
    void openPlayback(); // wakes the audio up when the browser has put it to sleep
    const on = player.isPlaying;
    player.stop(); // also forgets that only one line was to be played
    if (!on) player.play();
  };
  /** Goes on from there, past the end of a line that was played on its own. */
  const goTo = (t: number) => {
    const on = player.isPlaying;
    player.stop();
    player.seek(t);
    if (on) player.play();
  };
  const sing = () => {
    player.pause();
    if (!openTranscribed(song, audioOf(result.sources))) return;
    go({ id: "karaokeSetup" });
  };
  const edit = () => {
    player.pause();
    const done = (edited: Song) => {
      player.setSong(edited);
      onSong(edited);
    };
    openEditor({ song, files, back: "transcribe", onDone: done });
  };
  return (
    <div id="tResult" ref={root}>
      <header className="status">
        <span>できた音符</span>
        <Time player={player} dragged={dragged} />
      </header>
      <Graph player={player} tolerance={tolerance} showContour />
      <Seek player={player} dragged={dragged} onDrag={setDragged} onSeek={goTo} />
      <LyricPanel player={player} />
      <div className="controls">
        <button onClick={() => goTo(player.position - 5)}>⏪ 5秒</button>
        <button className="primary" onClick={toggle}>
          {playing ? "一時停止" : "再生"}
        </button>
        <button onClick={sing}>歌う</button>
      </div>
      <button className="secondary" disabled={busy} onClick={edit}>
        音符や歌詞を直す
      </button>
      <MixChecks
        {...{ song, files, mix }}
        onChange={(m) => {
          applyMix(player, m, song, files);
          onMix(m);
        }}
      />
      <Speed
        value={speed}
        onChange={(v) => {
          player.speed = v;
          onSpeed(v);
        }}
      />
      <Volumes player={player} channels={checkingChannels(song, files)} />
      <Lines song={song} player={player} />
      <button className="secondary" onClick={() => saveSong(song, "transcribe")}>
        解析データを保存
      </button>
    </div>
  );
}

/** A line is played from a little before it to a little after. */
const LINE_LEAD = 0.4;
const LINE_TAIL = 0.3;

function Lines({ song, player }: { song: Song; player: KaraokePlayer }) {
  const groups = useMemo(() => lineGroups(song), [song]);
  const now = useLive(() => groups.findIndex((g) => g.start <= player.position && player.position < g.end));
  const play = (g: LineGroup) => {
    void openPlayback();
    player.playRange(Math.max(0, g.start - LINE_LEAD), g.end + LINE_TAIL, () => {});
  };
  return (
    <section>
      <h2>行ごとに確かめる</h2>
      <p className="hint">
        {song.lyrics ? "押すとその行だけ鳴らす。「自信なし」の付かない行も、間違っていることはある。" : "押すとそのフレーズだけ鳴らす。"}
      </p>
      {groups.map((g, i) => (
        <button key={i} className={i === now ? "phrase-row now" : "phrase-row"} onClick={() => play(g)}>
          {`${clock(g.start)}  ${g.text ?? player.names.slice(g.first, g.last + 1).join(" ")}`}
          <Unsure notes={song.notes.slice(g.first, g.last + 1)} />
        </button>
      ))}
    </section>
  );
}

function Unsure({ notes }: { notes: Song["notes"] }) {
  const of = (why: Doubt) => notes.flatMap((n) => (n.doubt?.includes(why) ? [n.lyric ?? ""] : [])).join(" ");
  const parts = [["時刻", of("time")], ["音程", of("pitch")]].filter(([, s]) => s);
  return parts.length ? <small>自信なし — {parts.map(([k, s]) => `${k}: ${s}`).join("　")}</small> : null;
}
