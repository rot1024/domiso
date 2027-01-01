import { useEffect, useLayoutEffect, useState } from "react";
import { audioError, openAudio } from "./audio";
import { Practice, Setup } from "./Drill";
import { Edit } from "./karaoke/Edit";
import { KaraokeSetup } from "./karaoke/KaraokeSetup";
import { Lesson } from "./karaoke/Lesson";
import { openFiles } from "./karaoke/library";
import { Replay } from "./karaoke/Replay";
import { Sing } from "./karaoke/Sing";
import { dropFiles, Transcribe } from "./karaoke/TranscribeScreen";
import { currentView, go, useView } from "./nav";
import { setPrefs } from "./prefs";
import { MODES, type Mode } from "./trainer";
import { TunerScreen } from "./TunerScreen";

export function App() {
  const view = useView();
  // Before the effects of the new screen, which may scroll to a place of their own.
  useLayoutEffect(() => void window.scrollTo(0, 0), [view]);
  useEffect(watchDrops, []);
  return (
    <>
      {view.id === "home" && <Home />}
      {view.id === "setup" && <Setup />}
      {view.id === "practice" && <Practice audio={view.audio} settings={view.settings} />}
      {view.id === "tuner" && <TunerScreen audio={view.audio} />}
      {/* These two stay, hidden, as they hold what was filled in and go on working. */}
      <KaraokeSetup hidden={view.id !== "karaokeSetup"} />
      <Transcribe hidden={view.id !== "transcribe"} />
      {view.id === "karaoke" && <Sing start={view.start} />}
      {view.id === "replay" && <Replay take={view.take} />}
      {view.id === "lesson" && <Lesson start={view.start} />}
      {view.id === "edit" && <Edit start={view.start} />}
    </>
  );
}

function Home() {
  const [error, setError] = useState("");
  const openTuner = async () => {
    setError("");
    try {
      go({ id: "tuner", audio: await openAudio() });
    } catch (e) {
      setError(audioError(e));
    }
  };
  return (
    <main id="home" className="screen">
      <h1>ドミソ音感トレーナー</h1>
      <section>
        <h2>ドミソ練習</h2>
        <div className="modes">
          {(Object.keys(MODES) as Mode[]).map((mode) => (
            <button
              key={mode}
              onClick={() => {
                setPrefs({ mode });
                go({ id: "setup" });
              }}
            >
              {MODES[mode].label}
              <small>{MODES[mode].description}</small>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2>そのほか</h2>
        <div className="modes">
          <button onClick={openTuner}>
            チューナー<small>声の音程を見る</small>
          </button>
          <button onClick={() => go({ id: "karaokeSetup" })}>
            カラオケ<small>曲に合わせて歌う・苦手フレーズの練習</small>
          </button>
          <button onClick={() => go({ id: "transcribe" })}>
            採譜<small>声だけの音声から音符を作り、聴いて直す</small>
          </button>
        </div>
      </section>
      <p className="error">{error}</p>
    </main>
  );
}

/**
 * Files dropped on the page open like ファイルを開く: on the カラオケ setup screen, or from the top page (which then
 * moves to it); on the 採譜 screen they are what to transcribe. Elsewhere, such as while singing, a drop is ignored
 * rather than letting the browser navigate away to the file.
 */
function watchDrops() {
  const accepts = () => ["karaokeSetup", "home", "transcribe"].includes(currentView().id);
  const highlight = (on: boolean) => document.body.classList.toggle("dropping", on);
  // dragenter/dragleave fire for every child element crossed: count them to know when the drag leaves.
  let depth = 0;
  const own = new AbortController();
  const on = (type: "dragenter" | "dragleave" | "dragover" | "drop", f: (e: DragEvent) => void) =>
    window.addEventListener(
      type,
      (e) => {
        if (!e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        f(e);
      },
      { signal: own.signal },
    );
  on("dragenter", () => {
    depth++;
    highlight(accepts());
  });
  on("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) highlight(false);
  });
  on("dragover", (e) => (e.dataTransfer!.dropEffect = accepts() ? "copy" : "none"));
  on("drop", (e) => {
    depth = 0;
    highlight(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length || !accepts()) return;
    if (currentView().id === "transcribe") return dropFiles(files);
    if (currentView().id === "home") go({ id: "karaokeSetup" });
    void openFiles(files);
  });
  return () => own.abort();
}
