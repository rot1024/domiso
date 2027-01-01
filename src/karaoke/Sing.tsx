import { useEffect, useRef, useState, type RefObject } from "react";
import { keepAwake, openAudio, openPlayback } from "../audio";
import { SongLog } from "../progress/marks";
import { hearing, recordRun } from "../progress/records";
import { Seek, signedCents, Speed, Time, useLive, Volumes } from "../controls";
import { currentView, go } from "../nav";
import type { PitchTracker } from "../pitch";
import { getPrefs, setPrefs, usePrefs } from "../prefs";
import { midiName } from "../theory";
import { voiceOffset } from "./files";
import { Graph, LyricPanel } from "./Graph";
import { getLibrary, storedChanged } from "./library";
import { KaraokePlayer } from "./player";
import { TakeRecorder } from "./recorder";
import type { Section } from "./song";
import { songKey, type Take } from "./take";
import { saveTake } from "./takes-db";

/** Seconds of lead-in before a repeated section, to hear the bar before it. */
const LOOP_LEAD = 2;

export interface SingStart {
  ctx: AudioContext;
  tracker: PitchTracker;
  player: KaraokePlayer;
  /** The part of the song to repeat, if it is not the whole song. */
  section: Section | null;
  /** Where to go when it is over. */
  back: "home" | "karaokeSetup";
}

/**
 * `alone`: with the backing only, to see what the singer can do without the voice to follow.
 * Called from a tap, so audio and the microphone can start.
 */
export async function startSinging(section: Section | null, alone = false) {
  const { song, files } = getLibrary();
  if (!song) return;
  const from = currentView();
  // Created before anything is awaited, so they are still inside the tap.
  const voice = files.media(song.vocalsFile ?? song.audioName);
  const inst = files.media(song.instFile);
  const original = files.media(song.originalFile);
  const { ctx, tracker } = await openAudio();
  await Promise.all([voice, inst, original].map((m) => m?.unlocked));
  if (currentView() !== from) return; // left while it was getting ready
  const p = getPrefs();
  const player = new KaraokePlayer(
    ctx,
    song,
    { voice: voice?.el ?? null, voiceOffset: voiceOffset(song), inst: inst?.el ?? null, original: original?.el ?? null },
    {
      play:
        alone && inst
          ? { inst: true, voice: false, melody: false, original: false, solfa: false }
          : { inst: p.playInst, voice: p.playVoice, melody: p.playMelody, original: p.playOriginal, solfa: p.playSolfa },
      octave: p.octave,
      tolerance: p.tolerance,
      octaveFree: p.octaveFree,
      extraLatency: p.latencyMs / 1000,
      speed: p.speed,
      fixedDo: p.fixedDo,
      volumes: p.volumes,
    },
  );
  go({ id: "karaoke", start: { ctx, tracker, player, section, back: from.id === "home" ? "home" : "karaokeSetup" } });
}

export function Sing({ start: { ctx, tracker, player, section, back } }: { start: SingStart }) {
  const prefs = usePrefs();
  const [dragged, setDragged] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [take, setTake] = useState<Take | null>(null);
  const playing = useLive(() => player.isPlaying);
  const ended = useLive(() => player.position >= player.duration);
  const heard = useRef<(freq: number | null) => void>(() => {});
  /** Passes sung through the repeated section. */
  const pass = useRef(0);
  const gone = useRef(false);

  /** Plays the section from a little before it, scores the pass, and starts it over. */
  const playSection = ({ start, end }: Section) => {
    player.playRange(Math.max(0, start - LOOP_LEAD), Math.min(player.duration, end + 0.5), () => {
      const score = player.rangeScore(start, end);
      setMessage(`${++pass.current}回目 ${score === null ? "（声が聞こえませんでした）" : `音程正解率 ${score}%`}`);
      // A breath before going round again.
      setTimeout(() => {
        if (!gone.current && !player.isPlaying && player.position >= end) playSection({ name: "", start, end });
      }, 800);
    });
  };

  useEffect(() => {
    const log = new SongLog(player, songKey(player.song), hearing(), (r) => recordRun(section ? { ...r, kind: "part" } : r));
    let recorder: TakeRecorder | null = null;
    try {
      if (getPrefs().recordTakes && typeof MediaRecorder !== "undefined") recorder = new TakeRecorder(ctx, tracker, player, section);
    } catch (e) {
      console.error(e);
      setMessage("録音を始められなかったので、テイクは残りません");
    }
    const finish = async () => {
      const made = await recorder?.finish();
      if (!made) return;
      try {
        await saveTake(made);
        setTake(made);
        storedChanged();
      } catch (e) {
        setMessage((m) => `${m}（テイクを保存できませんでした: ${e}）`);
      }
    };
    player.onEnd = () => {
      log.close();
      void finish();
      setMessage(resultText(player));
    };
    tracker.onSample = (s) => {
      player.handleSample(s);
      heard.current(s.freq);
    };
    tracker.start();
    keepAwake(true);
    if (section) playSection(section);
    else player.play();
    return () => {
      gone.current = true;
      log.stop();
      void finish(); // before the microphone stops
      player.stop();
      tracker.stop();
      keepAwake(false);
    };
  }, []);

  const toggle = () => {
    if (player.isPlaying) player.pause();
    else if (section && (player.position >= section.end || player.position < section.start - LOOP_LEAD)) playSection(section);
    else {
      if (player.position >= player.duration) {
        player.seek(0);
        setMessage("");
      }
      player.play();
    }
  };
  const setSpeed = (speed: number) => {
    setPrefs({ speed });
    player.speed = speed;
  };
  return (
    <main id="karaoke" className="screen">
      <header className="status">
        <span>{player.song.title}</span>
        <Time player={player} dragged={dragged} />
      </header>
      <Readout player={player} heard={heard} tolerance={prefs.tolerance} />
      <Graph player={player} tolerance={prefs.tolerance} showContour={prefs.showContour} />
      <Seek player={player} dragged={dragged} onDrag={setDragged} />
      <LyricPanel player={player} />
      <div className="message">{message}</div>
      {take && (
        <button
          className="secondary replay"
          onClick={() => {
            void openPlayback();
            go({ id: "replay", take });
          }}
        >
          リプレイ（自分の声とお手本を重ねて聴く）
        </button>
      )}
      <Speed value={prefs.speed} onChange={setSpeed} />
      <Volumes player={player} />
      <div className="controls">
        <button onClick={() => player.seek(player.position - 5)}>⏪ 5秒</button>
        <button className="primary" onClick={toggle}>
          {playing ? "一時停止" : ended ? "もう一度" : "再生"}
        </button>
        <button onClick={() => go({ id: back })}>やめる</button>
      </div>
    </main>
  );
}

/** Big target note, plus how far off you are from it. */
function Readout({ player, heard, tolerance }: { player: KaraokePlayer; heard: RefObject<(freq: number | null) => void>; tolerance: number }) {
  const [now, setNow] = useState({ name: "–", idle: true, cents: "", good: false });
  useEffect(() => {
    heard.current = (freq) => {
      if (!player.isPlaying) return;
      const d = freq === null ? null : player.deviationAt(freq, player.position);
      if (!d) return setNow((s) => (s.idle && !s.cents ? s : { ...s, idle: true, cents: "" }));
      const c = Math.round(d.cents);
      setNow({ name: player.names[d.index], idle: false, cents: `${midiName(Math.round(d.note.midi))}  ${signedCents(c)}`, good: Math.abs(c) <= tolerance });
    };
  }, [player, heard, tolerance]);
  return (
    <div className="tuner-note">
      <div id="kNote" className={now.idle ? "idle" : ""}>
        {now.name}
      </div>
      <div className="tuner-cents" style={now.good ? { color: "var(--good)" } : undefined}>
        {now.cents}
      </div>
    </div>
  );
}

function resultText(player: KaraokePlayer): string {
  const { score, notesHit, notesTotal, bias } = player.result();
  const text = `音程正解率 ${score}%・音符 ${notesHit}/${notesTotal}`;
  if (bias === null || Math.abs(bias) < 8) return text;
  return `${text}・全体に${Math.abs(bias) >= 20 ? "" : "やや"}${bias < 0 ? "低め" : "高め"} (${bias > 0 ? "+" : ""}${Math.round(bias)}¢)`;
}
