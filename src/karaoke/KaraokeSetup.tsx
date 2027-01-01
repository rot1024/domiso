import { useEffect, useState } from "react";
import { audioError, openPlayback } from "../audio";
import { Check, Choices, clock, FileButton, Slider, TOLERANCES } from "../controls";
import { go } from "../nav";
import { getPrefs, setPrefs, usePrefs } from "../prefs";
import { openEditor } from "./Edit";
import { download, downloadPlan, downloadTake, saveSong } from "./files";
import { doOf, keyName, notesDo, songKeys, syllable, type KeySpan } from "./key";
import { openLesson } from "./Lesson";
import { getLibrary, openFiles, setError, storedChanged, updateSong, useLibrary } from "./library";
import { encodeWav, renderMelody } from "./melody";
import { melodyToMidi } from "./midi";
import type { Plan } from "./plan";
import { sectionLabel, startSinging } from "./Sing";
import type { Song } from "./song";
import { songKey, type Take } from "./take";
import { deletePlan, deleteTake, plansFor, takesFor } from "./takes-db";
import { renderSolfa } from "./voice";

const OCTAVES = [
  { value: -1, label: "1つ下" },
  { value: 0, label: "そのまま" },
  { value: 1, label: "1つ上" },
];

export function KaraokeSetup({ hidden }: { hidden: boolean }) {
  const prefs = usePrefs();
  const { song, files, status, error, stored } = useLibrary();
  /** Index into the song's sections to repeat, or -1 for the whole song. */
  const [section, setSection] = useState(-1);
  const sections = song?.sections ?? [];
  const sing = () => {
    setError("");
    startSinging(sections[section] ?? null).catch((e) => setError(audioError(e)));
  };
  const edit = () => {
    if (song) openEditor({ song, files, back: "karaokeSetup", onDone: updateSong });
  };
  return (
    <main id="karaokeSetup" className="screen" hidden={hidden}>
      <h1>カラオケ</h1>
      <p className="hint">
        声だけの音声（先生の手本の録音、アカペラなど）を1つ選ぶと、音程のバーを作って一緒に歌えます。 CLI
        で作ったデータは、.domiso.json と音声ファイルをまとめて選びます。 ファイルはこの画面にドラッグ＆ドロップしても開けます。
      </p>
      <FileButton multiple accept="audio/*,.m4a,.mp3,.wav,.aac,.ogg,.json,application/json" onFiles={(f) => void openFiles(f)}>
        ファイルを開く
      </FileButton>
      <p className="kstatus">{status}</p>

      <section className="toggles">
        <h2>流す音</h2>
        <Check of="playInst">伴奏</Check>
        <Check of="playVoice">お手本の声</Check>
        <Check of="playMelody">ガイドメロディ</Check>
        <Check of="playOriginal">原曲（伴奏と声の代わりに聴く）</Check>
        <Check of="playSolfa">ドレミの声（バーの音名を合成の声で歌う）</Check>
      </section>
      {song && <Keys song={song} fixedDo={prefs.fixedDo} />}
      {sections.length > 0 && (
        <section>
          <h2>練習する区間</h2>
          <select className="section-pick" value={section in sections ? section : -1} onChange={(e) => setSection(Number(e.target.value))}>
            <option value={-1}>曲全体</option>
            {sections.map((s, i) => (
              <option key={i} value={i}>
                {sectionLabel(s)}
              </option>
            ))}
          </select>
          <p className="hint">区間を選ぶと、その部分だけを少し前から何度も繰り返します。ドレミの声と一緒に階名で歌う練習にも。</p>
        </section>
      )}
      <section>
        <h2>オクターブ</h2>
        <Choices of="octave" options={OCTAVES} />
      </section>
      <section>
        <h2>判定</h2>
        <Choices of="tolerance" options={TOLERANCES} />
      </section>
      <section>
        <h2>遅延補正 {`${prefs.latencyMs > 0 ? "+" : ""}${prefs.latencyMs}ms`}</h2>
        <Slider label="遅延補正" min={-100} max={300} step={10} value={prefs.latencyMs} onSlide={(latencyMs) => setPrefs({ latencyMs })} />
        <p className="hint">自分の線がバーより右（遅れ）にずれるなら増やします。Bluetooth イヤホンでは 150〜250ms 程度。</p>
      </section>
      <section className="toggles">
        <Check of="showContour">お手本の細かい音程の線を表示</Check>
        <Check of="octaveFree">オクターブ違いもOK</Check>
        <Check of="recordTakes">歌を録音してテイクに残す（リプレイ用）</Check>
        <Check of="fixedDo">音名を固定ド（C＝ド）で出す</Check>
        <Check of="lessonSolfa">練習プランのガイドメロディをドレミの声にする</Check>
      </section>

      {song && <Stored of={songKey(song)} stored={stored} />}

      <button className="primary" disabled={!song} onClick={sing}>
        歌う
      </button>
      <button className="secondary" disabled={!song} onClick={edit}>
        音符や歌詞を直す
      </button>
      <button className="secondary" disabled={!song} onClick={() => song && saveSong(song, "karaokeSetup")}>
        解析データを保存
      </button>
      <button className="secondary" disabled={!song} onClick={saveGuideAudio}>
        ガイドメロディを保存（音声）
      </button>
      <button className="secondary" disabled={!song} onClick={saveSolfaAudio}>
        ドレミの声を保存（音声）
      </button>
      <button className="secondary" disabled={!song} onClick={saveMidi}>
        ガイドメロディを保存（MIDI）
      </button>
      <button className="secondary" onClick={() => go({ id: "home" })}>
        もどる
      </button>
      <p className="error">{error}</p>
    </main>
  );
}

const TONICS = Array.from({ length: 12 }, (_, i) => i);
const majorLabel = (tonic: number) => `${keyName({ tonic, mode: "major" })} メジャー`;
const minorLabel = (tonic: number) => {
  const mode = "minor";
  return `${keyName({ tonic, mode })}（ド＝${keyName({ tonic: doOf({ tonic, mode }), mode: "major" })}）`;
};

/**
 * The song's keys, one row per key change with a picker to correct it. Any correction is kept in the
 * song (and its saved analysis data); later spans can also be removed when a key change is wrong.
 */
function Keys({ song, fixedDo }: { song: Song; fixedDo: boolean }) {
  const spans = songKeys(song);
  const set = (keys: KeySpan[] | undefined) => {
    const { keys: _, ...rest } = song;
    updateSong(keys ? { ...rest, keys } : rest);
  };
  const pick = (i: number, value: string) => {
    const [tonic, mode] = value.split(":");
    set(spans.map((x, j) => (j === i ? { ...x, tonic: Number(tonic), mode: mode as KeySpan["mode"] } : x)));
  };
  return (
    <section>
      <h2>キー {fixedDo ? "（固定ドで表示中）" : spans.map(keyName).join(" → ")}</h2>
      {spans.map((k, i) => (
        <div key={i} className="key-row">
          <span>{i ? `${clock(k.start)}〜` : "最初"}</span>
          <select value={`${k.tonic}:${k.mode}`} onChange={(e) => pick(i, e.target.value)}>
            {TONICS.map((t) => (
              <option key={`${t}:major`} value={`${t}:major`}>
                {majorLabel(t)}
              </option>
            ))}
            {TONICS.map((t) => (
              <option key={`${t}:minor`} value={`${t}:minor`}>
                {minorLabel(t)}
              </option>
            ))}
          </select>
          {i > 0 && (
            <button title="ここで転調しないことにする" onClick={() => set(spans.filter((_, j) => j !== i))}>
              転調なし
            </button>
          )}
        </div>
      ))}
      <p className="hint">
        メロディからキーと転調を判定し、そのキーのドを「ド」にして音名を出します（移動ド）。短調はラから始まります。 違っていたら直せます。
      </p>
      {song.keys && (
        <button className="secondary" onClick={() => set(undefined)}>
          キーを自動判定に戻す
        </button>
      )}
    </section>
  );
}

/** This song's practice plans and takes, newest first. */
function Stored({ of, stored }: { of: string; stored: number }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [takes, setTakes] = useState<Take[]>([]);
  useEffect(() => {
    let gone = false;
    const show = <T,>(read: Promise<T[]>, set: (list: T[]) => void) => void read.catch(() => []).then((list) => !gone && set(list));
    show(plansFor(of), setPlans);
    show(takesFor(of), setTakes);
    return () => void (gone = true);
  }, [of, stored]);
  const replay = (take: Take) => {
    void openPlayback(); // inside the tap
    go({ id: "replay", take });
  };
  const drop = (t: Take) => void deleteTake(t.id).then(storedChanged);
  return (
    <>
      {plans.length > 0 && (
        <section>
          <h2>練習プラン</h2>
          <p className="hint">苦手フレーズをゆっくりから練習します。進み具合はこの端末に保存され、「保存」でファイルにも書き出せます。</p>
          {plans.map((p) => (
            <div key={p.id} className="take">
              <span>
                {`${new Date(p.created).toLocaleString()}・苦手フレーズ ${p.focus.length}個（クリア ${p.focus.filter((id) => p.progress[id]?.cleared).length}）${p.finished ? "・完了" : ""}`}
              </span>
              <button onClick={() => openLesson(p)}>練習する</button>
              <button onClick={() => downloadPlan(p)}>保存</button>
              <button onClick={() => confirm("この練習プランを削除しますか？（元に戻せません）") && void deletePlan(p.id).then(storedChanged)}>削除</button>
            </div>
          ))}
        </section>
      )}
      {takes.length > 0 && (
        <section>
          <h2>テイク</h2>
          <p className="hint">テイクはこの端末に保存されます。「保存して削除」でファイルに書き出して端末から消せます（ファイルを開けば戻せます）。</p>
          {takes.map((t) => (
            <div key={t.id} className="take">
              <span>{`${new Date(t.created).toLocaleString()}・${t.score}点・${(t.audio.size / 1e6).toFixed(1)}MB`}</span>
              <button onClick={() => replay(t)}>リプレイ</button>
              <button onClick={() => downloadTake(t)}>保存</button>
              <button
                onClick={() => {
                  downloadTake(t);
                  // Give the downloads a moment to start before the data goes.
                  setTimeout(() => drop(t), 1500);
                }}
              >
                保存して削除
              </button>
              <button onClick={() => confirm("このテイクを削除しますか？（元に戻せません）") && drop(t)}>削除</button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

const RATE = 44100;
/** Shifted by the chosen octave, so the files match what you sing along with. */
const shifted = (song: Song) => song.notes.map((n) => ({ ...n, midi: n.midi + 12 * getPrefs().octave }));
const wav = (samples: Float32Array) => new Blob([encodeWav(samples, RATE)], { type: "audio/wav" });

function saveMidi() {
  const { song } = getLibrary();
  if (song) download(new Blob([melodyToMidi(shifted(song), song.title)], { type: "audio/midi" }), `${song.title}.guide.mid`);
}

function saveGuideAudio() {
  const { song } = getLibrary();
  if (song) download(wav(renderMelody(shifted(song), RATE, song.duration, song.offsetCents)), `${song.title}.guide.wav`);
}

/** The melody sung in movable-do solfège (or fixed do), as a WAV file. */
function saveSolfaAudio() {
  const { song } = getLibrary();
  if (!song) return;
  const dos = notesDo(song, getPrefs().fixedDo);
  const names = song.notes.map((n, i) => syllable(n.midi, dos[i]));
  download(wav(renderSolfa(shifted(song), names, RATE, song.duration, song.offsetCents)), `${song.title}.doremi.wav`);
}
