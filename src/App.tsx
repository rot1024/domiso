import { useEffect, useLayoutEffect } from "react";
import { Practice, Setup } from "./Drill";
import { Growth } from "./Growth";
import { HandsFree, HandsFreeSetup } from "./handsfree/HandsFree";
import { Edit } from "./karaoke/Edit";
import { KaraokeSetup } from "./karaoke/KaraokeSetup";
import { Lesson } from "./karaoke/Lesson";
import { getLibrary, openFiles, openLast } from "./karaoke/library";
import { Replay } from "./karaoke/Replay";
import { Sing } from "./karaoke/Sing";
import { addFiles, Transcribe } from "./karaoke/TranscribeScreen";
import { currentView, go, useView, type View } from "./nav";
import { loadNotebook } from "./progress/notebook";
import { loadRecords } from "./progress/records";
import { Settings } from "./Settings";
import { Songs } from "./Songs";
import { Today } from "./Today";
import { CauseSetup, CauseTrials, Test } from "./trials/Trials";
import { TunerScreen } from "./TunerScreen";
import { isWide, useWide } from "./wide";

export function App() {
  const view = useView();
  const wide = useWide();
  // Before the effects of the new screen, which may scroll to a place of their own.
  useLayoutEffect(() => void window.scrollTo(0, 0), [view]);
  // The bar of the browser takes the colour of the screen.
  useLayoutEffect(() => {
    const { backgroundColor } = getComputedStyle(document.body);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", backgroundColor);
  }, [view]);
  useEffect(watchDrops, []);
  useEffect(() => {
    void loadRecords();
    void loadNotebook();
    void openLast();
  }, []);
  const tab = TAB_OF[view.id];
  // Made narrow, the window shows the list alone again until a song is chosen.
  const songOpen = view.id === "karaokeSetup" || (wide && view.id === "songs");
  return (
    <>
      {view.id === "home" && <Today />}
      {(view.id === "songs" || (wide && tab === "songs" && view.id !== "cause")) && <Songs beside={wide} songOpen={songOpen} />}
      {view.id === "growth" && <Growth of={view.of} />}
      {view.id === "cause" && <CauseSetup from={view.from} />}
      {view.id === "causeTrials" && <CauseTrials start={view.start} />}
      {view.id === "test" && <Test start={view.start} />}
      {view.id === "settings" && <Settings />}
      {view.id === "setup" && <Setup />}
      {view.id === "handsfreeSetup" && <HandsFreeSetup />}
      {view.id === "handsfree" && <HandsFree start={view.start} />}
      {view.id === "practice" && <Practice audio={view.audio} settings={view.settings} />}
      {view.id === "tuner" && <TunerScreen audio={view.audio} />}
      {/* These two stay, hidden, as they hold what was filled in and go on working. */}
      <KaraokeSetup hidden={!songOpen} />
      <Transcribe hidden={view.id !== "transcribe"} />
      {view.id === "karaoke" && <Sing start={view.start} />}
      {view.id === "replay" && <Replay take={view.take} />}
      {view.id === "lesson" && <Lesson start={view.start} />}
      {view.id === "edit" && <Edit start={view.start} />}
      {tab && <Tabs current={tab} />}
    </>
  );
}

const TABS = [
  ["home", "今日"],
  ["songs", "曲"],
  ["growth", "伸び"],
] as const;
type Tab = (typeof TABS)[number][0];

/** The screens with the tabs; those for singing and correcting have the whole window to themselves. */
const TAB_OF: Partial<Record<View["id"], Tab>> = {
  home: "home",
  settings: "home",
  setup: "home",
  handsfreeSetup: "home",
  songs: "songs",
  karaokeSetup: "songs",
  transcribe: "songs",
  growth: "growth",
  cause: "songs",
};

function Tabs({ current }: { current: Tab }) {
  return (
    <nav className="tabs" aria-label="メイン">
      {TABS.map(([id, label]) => (
        <button key={id} aria-current={id === current ? "page" : undefined} onClick={() => go({ id })}>
          {label}
        </button>
      ))}
    </nav>
  );
}

/**
 * Files dropped on the page open like those picked on it: tracks join the song on its own screen, and from elsewhere
 * they are a song to add. While singing or correcting, a drop is ignored rather than letting the browser navigate away
 * to the file.
 */
function watchDrops() {
  const accepts = () => currentView().id in TAB_OF;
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
    // Next to the list, where it is dropped tells which is meant: names alone do not, as many songs have a "vocals.wav".
    const onSong = isWide() ? e.target instanceof Element && !!e.target.closest("#karaokeSetup") : currentView().id === "karaokeSetup";
    if (onSong && getLibrary().song) return void openFiles(files);
    go({ id: "transcribe" });
    void addFiles(files);
  });
  return () => own.abort();
}
