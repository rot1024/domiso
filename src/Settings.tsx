import { useEffect, useState } from "react";
import { Back, Check, Choices, FileButton, Slider, TOLERANCES } from "./controls";
import { download } from "./karaoke/files";
import { openBackup } from "./karaoke/library";
import { setPrefs, usePrefs } from "./prefs";
import { makeBackup } from "./progress/records";
import { VOICE_PRESETS } from "./theory";

const VOICES = VOICE_PRESETS.map((p) => ({ value: p.id, label: p.label }));

/** What holds for every practice, so that it is not asked each time. */
export function Settings() {
  const prefs = usePrefs();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  useEffect(() => setPrefs({ ready: true }), []);
  const guarded = (work: () => Promise<string>) => {
    setNote("");
    setError("");
    work().then(setNote, (e) => setError(e instanceof Error ? e.message : String(e)));
  };
  const save = () =>
    guarded(async () => {
      const made = await makeBackup();
      download(new Blob([JSON.stringify(made)], { type: "application/json" }), `domiso-backup-${made.created.slice(0, 10)}.json`);
      setPrefs({ lastBackup: made.created }); // the browser does not tell whether the download was accepted
      return "控えを書き出しました";
    });
  const restore = ([f]: File[]) =>
    guarded(async () => {
      const done = await openBackup(f);
      if (!done) throw new Error("domiso の控えではありません");
      return done;
    });
  return (
    <main id="settings" className="screen tabbed">
      <Back to="home">今日</Back>
      <h1>設定</h1>
      <div className="settings">
        <section>
          <h2>声の高さ</h2>
          <Choices of="voice" options={VOICES} />
        </section>
        <section className="toggles">
          <h2>音と声</h2>
          <Check of="headphones">イヤホンを使う（有線推奨）</Check>
          <p className="hint">使わないと、マイクが曲の音も拾います。そのため、曲で歌った音が合っていたかは記録しません。</p>
          <Check of="speech">評価を読み上げる</Check>
          <Check of="octaveFree">オクターブ違いもOK</Check>
        </section>
        <section>
          <h2>合格の幅</h2>
          <Choices of="tolerance" options={TOLERANCES} />
        </section>
        <section>
          <h2>曲の遅れの補正 {`${prefs.latencyMs > 0 ? "+" : ""}${prefs.latencyMs}ms`}</h2>
          <Slider label="曲の遅れの補正" min={-100} max={300} step={10} value={prefs.latencyMs} onSlide={(latencyMs) => setPrefs({ latencyMs })} />
          <p className="hint">自分の線がバーより右（遅れ）にずれるなら増やします。Bluetooth イヤホンでは 150〜250ms 程度。</p>
        </section>
        <section className="toggles">
          <h2>曲の画面</h2>
          <Check of="recordTakes">歌を録音してテイクに残す（リプレイ用）</Check>
          <Check of="showContour">お手本の細かい音程の線を表示</Check>
          <Check of="fixedDo">音名を固定ド（C＝ド）で出す</Check>
          <Check of="lessonSolfa">練習プランのガイドメロディをドレミの声にする</Check>
        </section>
        <section>
          <h2>記録の控え</h2>
          <p className="hint">
            歌った記録・曲の音符・練習プランを1つのファイルにします。曲の音声と録音したテイクは入りません。戻すときは、この端末にないものだけを足します。
            {prefs.lastBackup && `\n前の控え: ${new Date(prefs.lastBackup).toLocaleDateString()}`}
          </p>
          <button className="secondary" onClick={save}>
            控えを書き出す
          </button>
          <FileButton accept=".json,application/json" onFiles={restore}>
            控えから戻す
          </FileButton>
          <p className="kstatus" role="status">
            {note}
          </p>
          <p className="error" role="alert">
            {error}
          </p>
        </section>
      </div>
    </main>
  );
}
