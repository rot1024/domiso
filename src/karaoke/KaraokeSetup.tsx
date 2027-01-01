import { useMemo } from "react";
import { audioError, openPlayback } from "../audio";
import { Back, Check, Choices, clock, FileButton } from "../controls";
import { go } from "../nav";
import { noteStates, standing, STANDINGS } from "../progress/abilities";
import { judgesSongs, useRecords } from "../progress/records";
import { getPrefs, usePrefs } from "../prefs";
import { openEditor } from "./Edit";
import { download, downloadPlan, downloadTake, saveSong, trackNames } from "./files";
import { doOf, keyName, notesDo, songKeys, syllable, type KeySpan } from "./key";
import { openLesson } from "./Lesson";
import { getLibrary, openFiles, removeSong, setError, storedChanged, updateSong, useLibrary } from "./library";
import { encodeWav, renderMelody } from "./melody";
import { melodyToMidi } from "./midi";
import { nextStep, useStored, type NextStep } from "./next-step";
import type { Plan } from "./plan";
import { startSinging } from "./Sing";
import type { Song } from "./song";
import { partsOf, Shape, ShapeLegend, type Part } from "./SongShape";
import { songKey, type Take } from "./take";
import { deletePlan, deleteTake } from "./takes-db";
import { renderSolfa } from "./voice";

const OCTAVES = [
  { value: -1, label: "1つ下" },
  { value: 0, label: "そのまま" },
  { value: 1, label: "1つ上" },
];

/** One song: where it stands, and everything that can be done with it. */
export function KaraokeSetup({ hidden }: { hidden: boolean }) {
  const { song, files, status, error, notice, stored } = useLibrary();
  const sing = (part: Part | null) => {
    setError("");
    startSinging(part).catch((e) => setError(audioError(e)));
  };
  const key = song && songKey(song);
  const kept = useStored(key, stored);
  const missing = song ? trackNames(song).some((n) => n !== song.originalFile && !files.has(n)) : false;
  const remove = () => {
    if (!song || !confirm(`「${song.title}」を、テイクと練習プランごとこの端末から削除しますか？（元に戻せません）`)) return;
    removeSong(song).then(
      () => go({ id: "songs" }),
      (e) => setError(`削除できませんでした: ${e instanceof Error ? e.message : e}`),
    );
  };
  return (
    <main id="karaokeSetup" className="screen tabbed" hidden={hidden}>
      <Back to="songs">曲</Back>
      {song && <h1>{song.title}</h1>}
      <p className="error" role="alert">
        {error}
      </p>
      {(!song || missing) && (
        <div className="card">
          <p className="kstatus">{status || "曲を選ぶか、追加してください"}</p>
          {song && <OpenFiles>音声を追加する</OpenFiles>}
        </div>
      )}
      {song && kept && <Next step={nextStep(kept)} onSing={() => sing(null)} />}
      {notice && <p className="hint">{notice}</p>}
      {song && <NotJudged />}
      {song && !hidden && <Parts song={song} onSing={sing} />}
      {song && (
        <button className="secondary" onClick={() => sing(null)}>
          通しで歌う
        </button>
      )}
      {song && (
        <button className="secondary" onClick={() => go({ id: "cause" })}>
          外す原因を調べる
        </button>
      )}
      {song && (
        <details className="fold">
          <summary>歌うときに流す音</summary>
          <div className="toggles">
            <Check of="playInst">伴奏</Check>
            <Check of="playVoice">お手本の声</Check>
            <Check of="playMelody">ガイドメロディ</Check>
            <Check of="playOriginal">原曲（伴奏と声の代わりに聴く）</Check>
            <Check of="playSolfa">ドレミの声（バーの音名を合成の声で歌う）</Check>
          </div>
          <h2>オクターブ</h2>
          <Choices of="octave" options={OCTAVES} />
        </details>
      )}
      {kept && <Stored {...kept} />}
      {song && (
        <details className="fold">
          <summary>教材を直す・書き出す</summary>
          <button className="secondary" onClick={() => openEditor({ song, files, back: "karaokeSetup", onDone: updateSong, onChange: updateSong })}>
            音符や歌詞を直す
          </button>
          <Keys song={song} />
          <h2>音声</h2>
          {!missing && <p className="kstatus">{status}</p>}
          <OpenFiles>音声や練習データを追加する</OpenFiles>
          <h2>書き出す</h2>
          <button className="secondary" onClick={() => saveSong(song, "karaokeSetup")}>
            解析データ
          </button>
          <button className="secondary" onClick={saveGuideAudio}>
            ガイドメロディ（音声）
          </button>
          <button className="secondary" onClick={saveMidi}>
            ガイドメロディ（MIDI）
          </button>
          <button className="secondary" onClick={saveSolfaAudio}>
            ドレミの声（音声）
          </button>
          <h2>削除</h2>
          <button className="secondary" onClick={remove}>
            この曲を端末から削除
          </button>
        </details>
      )}
    </main>
  );
}

function OpenFiles({ children }: { children: string }) {
  return (
    <FileButton multiple accept="audio/*,.m4a,.mp3,.wav,.aac,.ogg,.json,application/json" onFiles={(f) => void openFiles(f)}>
      {children}
    </FileButton>
  );
}

/** Opens what was recorded. Called from a tap. */
export function openReplay(take: Take) {
  void openPlayback();
  go({ id: "replay", take });
}

/** What to do next with the song, and a button that does it. */
function Next({ step, onSing }: { step: NextStep; onSing: () => void }) {
  const { title, text, button, act } = stepText(step, onSing);
  return (
    <section className="card">
      <h2>{title}</h2>
      <p>{text}</p>
      <button className="primary" onClick={act}>
        {button}
      </button>
    </section>
  );
}

export function stepText(step: NextStep, onSing: () => void): { title: string; text: string; button: string; act: () => void } {
  if (step.kind === "practise") {
    const { plan, cleared } = step;
    const first = plan.phrases.find((p) => p.id === plan.focus.find((id) => !plan.progress[id]?.cleared));
    return {
      title: cleared < plan.focus.length ? `直すフレーズ、あと${plan.focus.length - cleared}つ` : "フレーズをつなげて歌う",
      text: first?.issues[0] ?? "直したフレーズを、前後とつなげて仕上げます。",
      button: Object.keys(plan.progress).length ? "続きから練習する" : "練習する",
      act: () => openLesson(plan),
    };
  }
  if (step.kind === "review") {
    return {
      title: "歌った結果を見る",
      text: `前回の音程正解率は${step.take.score}%。どのフレーズから直すかを、録音から選び出します。`,
      button: "直す所を見る",
      act: () => openReplay(step.take),
    };
  }
  return step.again
    ? { title: "通しで確かめる", text: "曲全体を歌って、次に直す所を見つけます。", button: "通しで歌う", act: onSing }
    : { title: "まず通しで歌ってみる", text: "うまく歌えなくて大丈夫です。歌い終えると、直す所が見つかります。", button: "通しで歌う", act: onSing };
}

/** Why nothing is coloured, when singing cannot be told from the song. */
export function NotJudged() {
  const prefs = usePrefs();
  if (judgesSongs(prefs)) return null;
  return (
    <section className="card">
      <p>
        {prefs.ready
          ? "イヤホンを使わない設定なので、曲で歌った音の合う・外れるは記録しません（マイクが曲の音も拾うため）。"
          : "イヤホンを使うかどうかを設定すると、曲で歌った音が合っていたかを記録できます。"}
      </p>
      <button className="secondary" onClick={() => go({ id: "settings" })}>
        設定を開く
      </button>
    </section>
  );
}

/** The song part by part, with how it went. */
function Parts({ song, onSing }: { song: Song; onSing: (part: Part) => void }) {
  const { runs } = useRecords();
  const parts = useMemo(() => partsOf(song), [song]);
  const key = songKey(song);
  const states = useMemo(() => noteStates(song.notes, (runs ?? []).filter((r) => r.songKey === key)), [song, runs, key]);
  return (
    <section>
      <div className="card parts">
        {parts.map((p) => {
          const notes = song.notes.slice(p.first, p.last + 1);
          const own = states.slice(p.first, p.last + 1);
          const at = standing(notes, own);
          return (
            <div key={p.start} className="part">
              <div className="part-name">
                <b>{p.name}</b>
                <small className={at}>{STANDINGS[at]}</small>
              </div>
              <Shape notes={notes} states={own} label={`${p.name}のメロディ。${STANDINGS[at]}`} />
              <button aria-label={`${p.name}をくり返し歌う`} onClick={() => onSing(p)}>
                歌う
              </button>
            </div>
          );
        })}
      </div>
      <ShapeLegend />
    </section>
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
function Keys({ song }: { song: Song }) {
  const { fixedDo } = usePrefs();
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

/** This song's takes and practice plans. */
function Stored({ plans, takes }: { plans: Plan[]; takes: Take[] }) {
  const drop = (t: Take) => void deleteTake(t.id).then(storedChanged);
  return (
    <>
      {plans.length > 0 && (
        <details className="fold">
          <summary>練習プラン {plans.length}</summary>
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
        </details>
      )}
      {takes.length > 0 && (
        <details className="fold">
          <summary>録音（テイク） {takes.length}</summary>
          <p className="hint">テイクはこの端末に保存されます。「保存して削除」でファイルに書き出して端末から消せます（ファイルを開けば戻せます）。</p>
          {takes.map((t) => (
            <div key={t.id} className="take">
              <span>{`${new Date(t.created).toLocaleString()}・音程正解率 ${t.score}%・${(t.audio.size / 1e6).toFixed(1)}MB`}</span>
              <button onClick={() => openReplay(t)}>リプレイ</button>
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
        </details>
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
