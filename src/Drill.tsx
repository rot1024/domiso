import { useEffect, useRef, useState } from "react";
import { audioError, keepAwake, openAudio, type Audio } from "./audio";
import { Back, Check, Choices, Meter, useFrame } from "./controls";
import { prepareCanvas } from "./graph";
import { currentView, go } from "./nav";
import { finishedToday, getPrefs, usePrefs, type Prefs } from "./prefs";
import { centsOff, freqToMidi, midiName, midiToFreq, VOICE_PRESETS } from "./theory";
import { drillLog } from "./progress/records";
import { AID_LABELS, MODES, Trainer, type Mode, type Settings, type TrainerState } from "./trainer";

const PATTERNS = [
  { value: "triad" as const, label: "ドミソ" },
  { value: "five" as const, label: "ドレミファソ" },
  { value: "down" as const, label: "ドシラソファ" },
];
const HOLDS = [
  { value: 500, label: "0.5秒" },
  { value: 1000, label: "1秒" },
  { value: 1500, label: "1.5秒" },
  { value: 2000, label: "2秒" },
];
const ROUNDS = [
  { value: 5, label: "5" },
  { value: 10, label: "10" },
  { value: 20, label: "20" },
  { value: 0, label: "エンドレス" },
];

function hintFor({ headphones, slide, mode }: Prefs): string {
  if (headphones) return "";
  if (slide) return "イヤホンなしのスライドでは、ピアノは和音だけ鳴らし、次の音へは合図音で進みます。";
  if (mode === "unison") return "イヤホンなしではピアノの音をマイクが拾うため、ピアノの後に歌う方式になります。";
  return "イヤホンなしの場合、ピアノが鳴っている間は判定しません。";
}

/** Starts a drill as it was last set, but for `change`. Called from a tap, so audio and the microphone can start. */
export async function startDrill(onLoading: (text: string) => void, change: Partial<Settings> = {}) {
  const from = currentView();
  const audio = await openAudio();
  const home = VOICE_PRESETS.find((p) => p.id === getPrefs().voice)!.home;
  onLoading("ピアノ読み込み中…");
  const notes = Array.from({ length: 20 }, (_, i) => home - 6 + i);
  await audio.sound.loadPiano(notes, (loaded, total) => onLoading(`ピアノ読み込み中… ${loaded}/${total}`));
  if (currentView() !== from) return; // left while the piano was loading
  go({ id: "practice", audio, settings: { home, ...getPrefs(), ...change } });
}

export function Setup() {
  const prefs = usePrefs();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const start = async () => {
    setError("");
    setLoading("準備中…");
    try {
      await startDrill(setLoading);
    } catch (e) {
      setError(audioError(e));
      setLoading(null);
    }
  };
  return (
    <main id="setup" className="screen tabbed">
      <Back to="home">今日</Back>
      <h1>ドミソ練習</h1>
      <section>
        <h2>練習のしかた</h2>
        <Choices of="mode" options={(Object.keys(MODES) as Mode[]).map((value) => ({ value, label: MODES[value].label }))} />
        <p className="hint">{MODES[prefs.mode].description}</p>
      </section>
      <section>
        <h2>音の並び</h2>
        <Choices of="pattern" options={PATTERNS} />
      </section>
      <section>
        <h2>キープ時間</h2>
        <Choices of="holdMs" options={HOLDS} />
      </section>
      <section>
        <h2>回数（コード数）</h2>
        <Choices of="rounds" options={ROUNDS} />
      </section>
      <section className="toggles">
        <Check of="slide">スライド（声を切らずに次の音へ一発で移る）</Check>
      </section>
      <p className="hint">{hintFor(prefs)}</p>
      <button className="primary" disabled={loading !== null} onClick={start}>
        {loading ?? "始める"}
      </button>
      <p className="error">{error}</p>
    </main>
  );
}

const GRAPH_SECONDS = 6;
type Trace = { time: number; midi: number | null }[];

export function Practice({ audio: { ctx, sound, tracker }, settings }: { audio: Audio; settings: Settings }) {
  const [trainer] = useState(() => new Trainer(sound, settings));
  const [s, setState] = useState<TrainerState>(trainer.state);
  const [cents, setCents] = useState<number | null>(null);
  const trace = useRef<Trace>([]);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    trainer.onState = setState;
    trainer.onMark = drillLog();
    tracker.onSample = (p) => {
      trainer.handleSample(p);
      const history = trace.current;
      history.push({ time: p.time, midi: p.freq === null ? null : freqToMidi(p.freq) });
      while (history.length && p.time - history[0].time > GRAPH_SECONDS) history.shift();
      const { target, phase } = trainer.state;
      setCents(p.freq === null || target === null || phase !== "listen" ? null : centsOff(p.freq, target, settings.octaveFree));
    };
    tracker.start();
    keepAwake(true);
    void trainer.run().then(() => trainer.state.phase === "done" && finishedToday("warmup"));
    return () => {
      trainer.stop();
      tracker.stop();
      keepAwake(false);
    };
  }, [trainer, tracker, settings]);

  useFrame(() => drawTrace(canvas.current!, trainer.state, trace.current, settings, ctx.currentTime));

  return (
    <main id="practice" className="screen">
      <header className="status">
        <span>{MODES[settings.mode].label + (settings.slide ? "・スライド" : "")}</span>
        <span>補助: {AID_LABELS[s.aid]}</span>
        <span>{`${s.round}${settings.rounds ? `/${settings.rounds}` : ""}  ✓${s.passed}/${s.attempted}`}</span>
      </header>
      <div className="chord">{s.chord}</div>
      <div className={s.order.length > 5 ? "steps many" : "steps"}>
        {s.order.map((degree, i) => {
          const current = i === s.step && s.phase !== "done";
          const names = [i < s.step && "done", current && "current", i === s.step && s.inTune && "in-tune"];
          return (
            <span key={i} className={names.filter(Boolean).join(" ")}>
              {s.labels[degree]}
            </span>
          );
        })}
      </div>
      <div className="message">{s.message}</div>
      <Meter cents={cents} tolerance={settings.tolerance} />
      <canvas ref={canvas} />
      <button id="stop" onClick={() => go({ id: "home" })}>
        {s.phase === "done" ? "もどる" : "やめる"}
      </button>
    </main>
  );
}

/** The chord's notes as lines, and the voice over the last seconds. */
function drawTrace(canvas: HTMLCanvasElement, { tones, target, labels }: TrainerState, trace: Trace, { tolerance, octaveFree }: Settings, now: number) {
  const { g, w, h, dpr } = prepareCanvas(canvas);
  if (!tones.length) return;
  const lo = Math.min(...tones) - 3;
  const hi = Math.max(...tones) + 3;
  const y = (midi: number) => h - ((midi - lo) / (hi - lo)) * h;
  const tolSemis = tolerance / 100;

  tones.forEach((m, i) => {
    const active = m === target;
    g.fillStyle = active ? "rgba(62,207,142,0.22)" : "rgba(255,255,255,0.06)";
    g.fillRect(0, y(m + tolSemis), w, y(m - tolSemis) - y(m + tolSemis));
    g.strokeStyle = active ? "#3ecf8e" : "rgba(255,255,255,0.25)";
    g.lineWidth = dpr;
    g.beginPath();
    g.moveTo(0, y(m));
    g.lineTo(w, y(m));
    g.stroke();
    g.fillStyle = active ? "#3ecf8e" : "#8b90a0";
    g.font = `${12 * dpr}px system-ui`;
    g.fillText(`${labels[i]} ${midiName(m)}`, 6 * dpr, y(m) - 4 * dpr);
  });

  g.strokeStyle = "#e8e9ee";
  g.lineWidth = 2.5 * dpr;
  g.beginPath();
  let drawing = false;
  for (const p of trace) {
    if (p.midi === null) {
      drawing = false;
      continue;
    }
    let m = p.midi;
    // With octave-free judging, show the voice folded into the chord's octave.
    if (octaveFree && target !== null) m = target + centsOff(midiToFreq(m), target, true) / 100;
    const x = w - ((now - p.time) / GRAPH_SECONDS) * w;
    if (drawing) g.lineTo(x, y(m));
    else g.moveTo(x, y(m));
    drawing = true;
  }
  g.stroke();
}
