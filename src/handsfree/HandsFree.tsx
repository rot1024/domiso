import { useEffect, useState } from "react";
import { audioError, keepAwake, openAudio, openPlayback, type Audio } from "../audio";
import { Back, Choices, clock, useLive } from "../controls";
import { voiceOffset, type Media } from "../karaoke/files";
import { getLibrary, useLibrary } from "../karaoke/library";
import { segment, type Phrase } from "../karaoke/phrases";
import { KaraokePlayer } from "../karaoke/player";
import type { Song } from "../karaoke/song";
import { partsOf } from "../karaoke/SongShape";
import { songKey } from "../karaoke/take";
import { currentView, go } from "../nav";
import { finishedToday, getPrefs, setPrefs, usePrefs, type Prefs } from "../prefs";
import { noteStates, standing } from "../progress/abilities";
import { SongLog, type Run } from "../progress/marks";
import { drillLog, getRuns, judgesSongs, recordRun } from "../progress/records";
import type { Sound } from "../sound";
import { VOICE_PRESETS } from "../theory";
import { moveCounts, NoteCourse } from "./course";
import { HandsFreeSession, type Course, type HandsFreeState, type Phase } from "./session";

const KINDS: Record<Prefs["asideKind"], { label: string; description: string; work: string }> = {
  one: { label: "1つの音", description: "ピアノの音を聴いて、「らー」と一発で合わせる", work: "考えながらの作業に" },
  two: { label: "2つの音", description: "続けて鳴る2つの音を、同じように歌う。半音から5度まで", work: "手を動かすだけの作業に" },
  phrase: { label: "曲のフレーズ", description: "お手本を聴いて、同じところを歌う", work: "慣れた作業に" },
  whole: { label: "曲を通しで", description: "伴奏に合わせて、最初から最後まで歌う", work: "単純な作業に" },
};
const MINUTES = [
  { value: 5, label: "5分" },
  { value: 10, label: "10分" },
  { value: 20, label: "20分" },
  { value: 0, label: "無制限" },
];

const ofSong = (kind: Prefs["asideKind"]) => kind === "phrase" || kind === "whole";

/** What will really be sung: without a song there are no phrases. */
const kindFor = (kind: Prefs["asideKind"], song: Song | null) => (ofSong(kind) && !song ? "two" : kind);

/** e.g. "2つの音・10分" */
export function planned(prefs: Prefs, song: Song | null): string {
  const kind = kindFor(prefs.asideKind, song);
  return `${ofSong(kind) ? `「${song!.title}」を${kind === "whole" ? "通しで" : "フレーズごとに"}` : KINDS[kind].label}・${MINUTES.find((m) => m.value === prefs.asideMinutes)?.label ?? ""}`;
}

export interface HandsFreeStart {
  audio: Audio;
  /** The song to be sung, whole or in phrases; null for notes. */
  song: { song: Song; whole: boolean; voice: Media | null; inst: Media | null; original: Media | null } | null;
  /** Two notes at a time with full attention, as part of the day's menu: about one move, or what is missed most. */
  focus?: { step: number | null; from?: number; minutes: number };
}

/** Starts as it was last set. Called from a tap, so audio and the microphone can start. */
export async function startHandsFree(onLoading: (text: string) => void, focus?: HandsFreeStart["focus"]) {
  const from = currentView();
  const { song, files } = getLibrary();
  const kind = kindFor(getPrefs().asideKind, song);
  const sung =
    song && !focus && ofSong(kind)
      ? { song, whole: kind === "whole", original: kind === "whole" ? files.media(song.originalFile) : null, voice: files.media(song.vocalsFile ?? song.audioName), inst: files.media(song.instFile) }
      : null;
  const audio = await openAudio();
  onLoading("ピアノ読み込み中…");
  const home = homeOf(getPrefs());
  // Up to an octave below and above: what was sung is played too.
  const notes = Array.from({ length: 32 }, (_, i) => home - 12 + i);
  await Promise.all([audio.sound.loadPiano(notes, (loaded, total) => onLoading(`ピアノ読み込み中… ${loaded}/${total}`)), sung?.voice?.unlocked, sung?.inst?.unlocked, sung?.original?.unlocked]);
  if (currentView() !== from) return; // left while the piano was loading
  go({ id: "handsfree", start: { audio, song: sung, focus } });
}

const homeOf = (prefs: Prefs) => VOICE_PRESETS.find((p) => p.id === prefs.voice)!.home;

const CUES: { label: string; text: string; play: (s: Sound) => void }[] = [
  { label: "合った", text: "ぴったりなら、もっと明るい音", play: (s) => s.pass() },
  { label: "低い ↗", text: "上がる音。もう少し上へ", play: (s) => s.tooLow() },
  { label: "高い ↘", text: "下がる音。もう少し下へ", play: (s) => s.tooHigh() },
  { label: "もう一度", text: "短く2回", play: (s) => s.again() },
  { label: "区切り", text: "ひと休みと、終わり", play: (s) => s.chime() },
];

export function HandsFreeSetup() {
  const prefs = usePrefs();
  const { song } = useLibrary();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const kind = kindFor(prefs.asideKind, song);
  const start = async () => {
    setError("");
    setLoading("準備中…");
    try {
      await startHandsFree(setLoading);
    } catch (e) {
      setError(audioError(e));
      setLoading(null);
    }
  };
  const hear = (play: (s: Sound) => void) => {
    setError("");
    openPlayback().then(({ sound }) => play(sound), (e) => setError(audioError(e)));
  };
  return (
    <main id="handsfreeSetup" className="screen tabbed">
      <Back to="home">今日</Back>
      <h1>ながら練習</h1>
      <p>始めたら、画面を見ずに音だけで進みます。黙っていると待ち、声を出すと再開します。</p>
      <section>
        <h2>歌うもの</h2>
        <div className="kinds">
          {(Object.keys(KINDS) as Prefs["asideKind"][]).map((k) => (
            <button key={k} className={k === kind ? "selected" : ""} aria-pressed={k === kind} disabled={ofSong(k) && !song} onClick={() => setPrefs({ asideKind: k })}>
              <b>{KINDS[k].label}</b>
              <em>{KINDS[k].work}</em>
              <small>{!ofSong(k) ? KINDS[k].description : song ? `「${song.title}」${k === "phrase" ? "の" : "を、"}${KINDS[k].description}` : "曲を追加すると選べます"}</small>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2>長さ</h2>
        <Choices of="asideMinutes" options={MINUTES} />
      </section>
      <section>
        <h2>合図の音</h2>
        <div className="cues">
          {CUES.map((c) => (
            <button key={c.label} onClick={() => hear(c.play)}>
              <b>{c.label}</b>
              <small>{c.text}</small>
            </button>
          ))}
        </div>
      </section>
      <p className="hint">
        {kind === "whole"
          ? "流す音と速さは、ふだん曲を歌うときと同じです。歌い終わると、音程正解率と、いちばん外したパートを読み上げます。録音は残しません。"
          : kind === "phrase"
            ? "外すと、外した所だけをゆっくり歌ってから、全体を歌い直します。"
            : "外すと、正しい音・自分の音・正しい音の順にピアノで鳴らし、もう一度歌います。"}
        {kind === "whole" && !judgesSongs(prefs) && "\nイヤホンを使う設定ではないので、音程正解率と記録は付きません。曲の音もマイクに入るので、歌うのをやめても曲は止まりません。"}
        {kind === "phrase" && !judgesSongs(prefs) && "\nイヤホンを使う設定ではないので、歌う間は伴奏を止めます。"}
        {"\n画面を消すとマイクが止まります。スマホとタブレットでは、この画面を出したまま置いてください。"}
      </p>
      <button className="primary" disabled={loading !== null} onClick={start}>
        {loading ?? "始める"}
      </button>
      <p className="error" role="alert">
        {error}
      </p>
    </main>
  );
}

/** The phrases that do not go well yet first, both in the order of the song. */
function phrasesToSing(song: Song, runs: Run[]): Phrase[] {
  const states = noteStates(song.notes, runs);
  const { phrases } = segment(song.notes);
  const done = (p: Phrase) => standing(song.notes.slice(p.first, p.last + 1), states.slice(p.first, p.last + 1)) === "done";
  return [...phrases.filter((p) => !done(p)), ...phrases.filter(done)];
}

const WORDS: Record<Phase, [string, string]> = {
  listen: ["聴く", ""],
  sing: ["歌う", ""],
  ok: ["合った", "次へ進みます"],
  low: ["低い", "もう少し上へ"],
  high: ["高い", "もう少し下へ"],
  again: ["もう一度", ""],
  compare: ["聴き比べ", "正しい音、自分の音"],
  rest: ["ひと休み", "少しすると続きます"],
  waiting: ["待っています", "声を出すと再開します"],
  paused: ["一時停止", ""],
  sung: ["歌い終わり", ""],
  done: ["おわり", ""],
};

export function HandsFree({ start: { audio, song, focus } }: { start: HandsFreeStart }) {
  const [session, setSession] = useState<HandsFreeSession | null>(null);
  const [s, setState] = useState<HandsFreeState | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const prefs = getPrefs();
    let log: SongLog | null = null;
    const course = (): Course => {
      const runs = getRuns();
      if (!song) {
        const size = !focus && prefs.asideKind === "one" ? 1 : 2;
        return { kind: "notes", notes: new NoteCourse(size, homeOf(prefs), moveCounts(runs.filter((r) => r.source === "drill" && (!r.kind || (r.kind === "moves" && r.help !== "none")))), Math.random, focus && focus.step !== null ? { step: focus.step, from: focus.from } : null) };
      }
      const { whole } = song;
      const alone = judgesSongs(prefs);
      const backing = alone && !!song.inst;
      // As when singing on the screen for it; in silence there would be nothing to follow.
      const play = { inst: prefs.playInst, voice: prefs.playVoice, melody: prefs.playMelody, original: prefs.playOriginal, solfa: prefs.playSolfa };
      const silent = !(play.inst && song.inst) && !play.voice && !play.melody && !(play.original && song.original) && !play.solfa;
      const key = songKey(song.song);
      const player = new KaraokePlayer(
        audio.ctx,
        song.song,
        { voice: song.voice?.el ?? null, voiceOffset: voiceOffset(song.song), inst: song.inst?.el ?? null, original: song.original?.el ?? null },
        {
          play: whole ? { ...play, melody: play.melody || silent } : { inst: true, voice: true, melody: false, original: false },
          octave: prefs.octave,
          tolerance: prefs.tolerance,
          // Humming along an octave lower is fine here.
          octaveFree: true,
          extraLatency: prefs.latencyMs / 1000,
          fixedDo: prefs.fixedDo,
          speed: whole ? prefs.speed : 1,
          volumes: prefs.volumes,
        },
      );
      // Singing phrases, the session lets the player listen only while nothing plays that the microphone could hear.
      log = new SongLog(player, key, { alone: !whole || alone, latencyMs: prefs.latencyMs }, (r) => {
        // A phrase is sung right after it was heard, which is a help.
        recordRun({ ...r, help: whole ? r.help : "cue", aside: true });
      });
      if (whole) return { kind: "whole", player, parts: partsOf(song.song), judged: alone };
      return { kind: "phrases", player, phrases: phrasesToSing(song.song, runs.filter((r) => r.songKey === key)), backing };
    };
    audio.sound.speech = prefs.speech;
    const mark = drillLog(focus ? { kind: "moves" } : { aside: true });
    const run = new HandsFreeSession(course(), audio.sound, audio.tracker, { minutes: focus?.minutes ?? prefs.asideMinutes, tolerance: prefs.tolerance, alone: judgesSongs(prefs), onMark: mark });
    run.onState = setState;
    setSession(run);
    setState(run.state);
    keepAwake(true);
    run
      .run()
      .then(() => focus && run.state.phase === "done" && finishedToday("moves"))
      .catch((e) => {
        console.error(e);
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        log?.close(); // now, as a hidden page may be closed without a word
        keepAwake(false);
      });
    return () => {
      run.stop();
      log?.stop();
      keepAwake(false);
    };
  }, [audio, song, focus]);

  const left = useLive(() => session?.left ?? null);
  if (!s) return <main id="handsfree" className="screen" />;
  const [word, more] = WORDS[s.phase];
  const over = s.phase === "done" || !!error;
  return (
    <main id="handsfree" className="screen">
      <header className="status">
        <span>{s.topic}</span>
        <span>{left === null || over ? "" : `残り ${clock(left)}`}</span>
      </header>
      <div className={`now ${s.phase}`}>
        <h1>{error ? "止まりました" : word}</h1>
        <p>{s.phase === "done" ? s.tally : more || s.names}</p>
      </div>
      <p className="error" role="alert">
        {error}
      </p>
      {/* Only what lasts: a screen reader talking at every step would be in the way of the sounds. */}
      <p className="unseen" role="status">
        {["waiting", "paused", "done"].includes(s.phase) && `${word}。${s.phase === "done" ? s.tally : more}`}
      </p>
      <p className="tally">{!over && s.tally}</p>
      {over ? (
        <button className="primary" autoFocus onClick={() => go({ id: "home" })}>
          もどる
        </button>
      ) : (
        <>
          <div className="controls">
            <button onClick={() => session?.togglePause()}>{s.phase === "paused" ? "再開" : "一時停止"}</button>
            <button disabled={s.phase === "paused"} onClick={() => session?.skip()}>
              次へ
            </button>
            <button onClick={() => go({ id: "home" })}>終わる</button>
          </div>
          <button
            className="link"
            onClick={() => {
              setPrefs({ restedOn: new Date().toDateString() });
              go({ id: "home" });
            }}
          >
            声が出しにくいので、今日はここまで
          </button>
        </>
      )}
    </main>
  );
}
