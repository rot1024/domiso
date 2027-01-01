import { openPlayback } from "../audio";
import { getPrefs } from "../prefs";
import { voiceOffset, type AudioFiles } from "./files";
import { KaraokePlayer, type Channel } from "./player";
import type { Song } from "./song";

// Listening to the notes of a song next to its tracks, to check them.

/** What is heard of the song itself: all of it, the vocals alone or the backing alone. */
type Part = "whole" | "voice" | "inst" | "none";
export interface Mix {
  part: Part;
  melody: boolean;
  solfa: boolean;
}
export const FIRST_MIX: Mix = { part: "voice", melody: true, solfa: false };

const has = (song: Song, files: AudioFiles) => ({
  voice: files.has(song.vocalsFile ?? song.audioName),
  inst: !!song.instFile && files.has(song.instFile),
  original: !!song.originalFile && files.has(song.originalFile),
});

/** Whether each part can be played. Without a file of the whole song, its vocals and backing make it up. */
function playable(song: Song, files: AudioFiles): Record<Part, boolean> {
  const { voice, inst, original } = has(song, files);
  return { whole: original || (voice && inst), voice, inst, none: true };
}

export function applyMix(player: KaraokePlayer, { part, melody, solfa }: Mix, song: Song, files: AudioFiles) {
  const { original } = has(song, files);
  const can = playable(song, files)[part];
  const madeUp = can && part === "whole" && !original;
  player.setMix({
    original: can && part === "whole" && original,
    voice: (can && part === "voice") || madeUp,
    inst: (can && part === "inst") || madeUp,
    fullVoice: madeUp,
    melody,
    solfa,
  });
}

/** Every track is there from the start, and the mix only mutes them. Called from a tap, so audio can start. */
export async function openChecking(song: Song, files: AudioFiles, mix: Mix, speed: number): Promise<KaraokePlayer> {
  // Created before anything is awaited, so they are still inside the tap.
  const voice = files.media(song.vocalsFile ?? song.audioName);
  const inst = files.media(song.instFile);
  const original = files.media(song.originalFile);
  const { ctx } = await openPlayback();
  await Promise.all([voice, inst, original].map((m) => m?.unlocked));
  const { tolerance, fixedDo, volumes } = getPrefs();
  const player = new KaraokePlayer(
    ctx,
    song,
    { voice: voice?.el ?? null, voiceOffset: voiceOffset(song), inst: inst?.el ?? null, original: original?.el ?? null },
    { play: { voice: true, inst: true, melody: false, original: true }, every: true, octave: 0, tolerance, octaveFree: false, extraLatency: 0, speed, fixedDo, volumes },
  );
  applyMix(player, mix, song, files);
  return player;
}

export function checkingChannels(song: Song, files: AudioFiles): Channel[] {
  const { voice, inst, original } = has(song, files);
  return [...(original ? (["original"] as const) : []), ...(voice ? (["voice"] as const) : []), ...(inst ? (["inst"] as const) : []), "melody", "solfa"];
}

/** What is heard: one part of the song, and the notes along with it. */
export function MixChecks({ song, files, mix, onChange }: { song: Song; files: AudioFiles; mix: Mix; onChange: (m: Mix) => void }) {
  const can = playable(song, files);
  const part = can[mix.part] ? mix.part : "none";
  const parts: [Part, string][] = [
    ...(song.instFile || song.originalFile ? ([["whole", "原曲"]] as [Part, string][]) : []),
    ["voice", "ボーカル"],
    ...(song.instFile ? ([["inst", "伴奏"]] as [Part, string][]) : []),
    ["none", "なし"],
  ];
  // The whole song needs no file of its own where its parts are there.
  const missing = [
    !can.voice && (song.vocalsFile ?? song.audioName),
    !can.inst && song.instFile,
    !can.whole && song.originalFile,
  ].filter(Boolean);
  const check = (of: "melody" | "solfa", label: string) => (
    <label>
      <input type="checkbox" checked={mix[of]} onChange={(e) => onChange({ ...mix, [of]: e.target.checked })} /> {label}
    </label>
  );
  return (
    <section>
      <div className="seg" role="group" aria-label="曲の音">
        {parts.map(([p, label]) => (
          <button key={p} className={p === part ? "selected" : ""} aria-pressed={p === part} disabled={!can[p]} onClick={() => onChange({ ...mix, part: p })}>
            {label}
          </button>
        ))}
      </div>
      {missing.length > 0 && <p className="hint">カラオケの「ファイルを開く」で、次の音声も選ぶと流せます: {missing.join("、")}</p>}
      <div className="toggles">
        {check("melody", "音符（ガイドメロディ）")}
        {check("solfa", "音符（ドレミの声）")}
      </div>
    </section>
  );
}
