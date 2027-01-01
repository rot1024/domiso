import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { MAX_SPEED, MIN_SPEED, type Channel, type KaraokePlayer } from "./karaoke/player";
import { go, type View } from "./nav";
import { getPrefs, setPrefs, usePrefs, type Prefs } from "./prefs";

/** Runs on every frame while the component is there. */
export function useFrame(draw: () => void) {
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    let next = 0;
    const loop = () => {
      next = requestAnimationFrame(loop);
      latest.current();
    };
    loop();
    return () => cancelAnimationFrame(next);
  }, []);
}

/** Follows something that changes without telling, such as the player; renders again only when it has changed. */
export function useLive<T extends string | number | boolean | object | null>(read: () => T): T {
  const [value, set] = useState<T>(read);
  useFrame(() => {
    const now = read();
    set(() => now);
  });
  return value;
}

/** The way to the screen this one belongs to. */
export function Back({ to, children }: { to: "home" | "songs" | "karaokeSetup"; children: ReactNode }) {
  return (
    <header className="screen-head">
      <button className="back" onClick={() => go({ id: to } satisfies View)}>
        ‹ {children}
      </button>
    </header>
  );
}

/** A row of single-choice buttons for a preference. */
export function Choices<K extends keyof Prefs>({ of, options }: { of: K; options: { value: Prefs[K]; label: string }[] }) {
  const prefs = usePrefs();
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.label} className={prefs[of] === o.value ? "selected" : ""} onClick={() => setPrefs({ [of]: o.value } as Partial<Prefs>)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

type BoolKey = { [K in keyof Prefs]: Prefs[K] extends boolean ? K : never }[keyof Prefs];

/** A checkbox for a preference. `onChange` runs inside the tap, once the preference has changed. */
export function Check({ of, children, onChange }: { of: BoolKey; children: ReactNode; onChange?: () => void }) {
  const change = (e: ChangeEvent<HTMLInputElement>) => {
    setPrefs({ [of]: e.target.checked });
    onChange?.();
  };
  return (
    <label>
      <input type="checkbox" checked={usePrefs()[of]} onChange={change} /> {children}
    </label>
  );
}

export const TOLERANCES = [
  { value: 50, label: "甘め ±50¢" },
  { value: 30, label: "ふつう ±30¢" },
  { value: 15, label: "厳しめ ±15¢" },
];

interface SliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  label?: string;
  className?: string;
  /** While it is dragged. */
  onSlide: (v: number) => void;
  /** Once it is let go. */
  onDone?: (v: number) => void;
}

export function Slider({ value, min, max, step, label, className, onSlide, onDone }: SliderProps) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    // React's onChange is the browser's input event; only the browser's own change event tells of letting go.
    const el = input.current!;
    const change = () => done.current?.(Number(el.value));
    el.addEventListener("change", change);
    return () => el.removeEventListener("change", change);
  }, []);
  return <input ref={input} type="range" aria-label={label} className={className} {...{ value, min, max, step }} onChange={(e) => onSlide(Number(e.target.value))} />;
}

export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Playback's position, or while the seek bar is dragged, the time under the thumb. */
export function Time({ player, dragged }: { player: KaraokePlayer; dragged: number | null }) {
  const now = useLive(() => Math.floor(player.position));
  return (
    <span className="time">
      {clock(dragged ?? now)} / {clock(player.duration)}
    </span>
  );
}

interface SeekProps {
  player: KaraokePlayer;
  dragged: number | null;
  onDrag: (t: number | null) => void;
  onSeek?: (t: number) => void;
}

/** A slider over the whole song. It follows playback, except while being dragged; letting go seeks there. */
export function Seek({ player, dragged, onDrag, onSeek = (t) => player.seek(t) }: SeekProps) {
  const now = useLive(() => Math.round(player.position * 10) / 10);
  const done = (t: number) => {
    onDrag(null);
    onSeek(t);
  };
  return <Slider className="seek" label="再生位置" min={0} max={player.duration} step={0.1} value={dragged ?? now} onSlide={onDrag} onDone={done} />;
}

const SPEED_STEP = 0.05;

export function Speed({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const set = (v: number) => onChange(Math.round(Math.max(MIN_SPEED, Math.min(MAX_SPEED, v)) * 100) / 100);
  return (
    <div className="speed">
      <button onClick={() => set(value - SPEED_STEP)}>遅く</button>
      <button className="now" title="タップで等速に戻す" onClick={() => set(1)}>
        {value.toFixed(2)}倍
      </button>
      <button onClick={() => set(value + SPEED_STEP)}>速く</button>
    </div>
  );
}

const CHANNEL_LABELS: Record<Channel, string> = {
  original: "原曲",
  inst: "伴奏",
  voice: "お手本の声",
  melody: "ガイドメロディ",
  solfa: "ドレミの声",
  mine: "自分の声",
};
const MAX_VOLUME = 1.5;

/**
 * One slider per sound in `channels` (by default, what the player is playing now). Changes apply at once and are
 * remembered (shared by every screen).
 */
export function Volumes({ player, channels = player.channels }: { player: KaraokePlayer; channels?: Channel[] }) {
  const { volumes } = usePrefs();
  if (!channels.length) return null;
  const set = (c: Channel, v: number) => {
    player.setVolume(c, v / 100);
    setPrefs({ volumes: { ...getPrefs().volumes, [c]: v / 100 } });
  };
  return (
    <details className="volumes">
      <summary>音量</summary>
      {channels.map((c) => {
        const percent = Math.round((volumes[c] ?? 1) * 100);
        return (
          <label key={c} className="volume-row">
            <span>{CHANNEL_LABELS[c]}</span>
            <Slider min={0} max={MAX_VOLUME * 100} step={5} value={percent} onSlide={(v) => set(c, v)} />
            <output>{percent}%</output>
          </label>
        );
      })}
    </details>
  );
}

/** A button that opens files. The same ones can be picked again. */
export function FileButton({ accept, multiple, onFiles, children }: { accept: string; multiple?: boolean; onFiles: (files: File[]) => void; children: ReactNode }) {
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (files.length) onFiles(files);
  };
  return (
    <label className="file-btn">
      <input type="file" accept={accept} multiple={multiple} onChange={pick} hidden />
      {children}
    </label>
  );
}

/** How far off the voice is, from flat to sharp. `cents` is null while there is nothing to show. */
export function Meter({ cents, tolerance }: { cents: number | null; tolerance: number }) {
  const shown = Math.max(-100, Math.min(100, cents ?? 0));
  // Without a voice it only fades, where it was.
  const last = useRef(0);
  if (cents !== null) last.current = shown;
  const good = Math.abs(last.current) <= tolerance;
  return (
    <div className="meter">
      <div className="zone" style={{ width: `${(tolerance / 100) * 50}%` }} />
      <div className="center" />
      <div className="needle" style={{ opacity: cents === null ? 0 : 1, left: `${50 + last.current / 2}%`, background: good ? "var(--good)" : "var(--text)" }} />
      <span className="flat">♭</span>
      <span className="sharp">♯</span>
    </div>
  );
}

/** e.g. "+12¢" */
export const signedCents = (c: number) => `${c === 0 ? "±" : c > 0 ? "+" : "−"}${Math.abs(c)}¢`;
