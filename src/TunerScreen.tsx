import { useEffect, useRef, useState } from "react";
import { keepAwake, type Audio } from "./audio";
import { Meter, signedCents, useFrame } from "./controls";
import { solfege } from "./graph";
import { go } from "./nav";
import { usePrefs } from "./prefs";
import { midiName } from "./theory";
import { Tuner, type Reading } from "./tuner";

export function TunerScreen({ audio: { tracker } }: { audio: Audio }) {
  const { tolerance } = usePrefs();
  const [tuner] = useState(() => new Tuner(tolerance));
  const canvas = useRef<HTMLCanvasElement>(null);
  const [now, setNow] = useState<Reading | null>(null);
  /** Stays on screen, dimmed, so it can still be read after you stop. */
  const [last, setLast] = useState<Reading | null>(null);
  useEffect(() => {
    tracker.onSample = (s) => {
      const r = tuner.push(s);
      setNow(r);
      if (r) setLast(r);
    };
    tracker.start();
    keepAwake(true);
    return () => {
      tracker.stop();
      keepAwake(false);
    };
  }, [tracker, tuner]);
  useFrame(() => tuner.draw(canvas.current!));
  return (
    <main id="tuner" className="screen">
      <div className="tuner-note">
        <div id="tunerNote" className={now ? "" : "idle"}>
          {last ? solfege(last.note) : "–"}
        </div>
        <div className="tuner-cents">{last ? `${midiName(last.note)}  ${signedCents(Math.round(last.off))}` : "声を出してください"}</div>
      </div>
      <Meter cents={now && now.off} tolerance={tolerance} />
      <canvas ref={canvas} className="tall" />
      <button id="closeTuner" onClick={() => go({ id: "home" })}>
        もどる
      </button>
    </main>
  );
}
