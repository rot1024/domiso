import { openPlayback } from "../audio";
import { getPrefs } from "../prefs";
import { voiceOffset, type AudioFiles } from "./files";
import { KaraokePlayer, type Channel } from "./player";
import type { Song } from "./song";

// Listening to the notes of a song next to its tracks, to check them.

export interface Mix {
  voice: boolean;
  melody: boolean;
  solfa: boolean;
  inst: boolean;
}
export const FIRST_MIX: Mix = { voice: true, melody: true, solfa: false, inst: false };

const has = (song: Song, files: AudioFiles) => ({
  voice: files.has(song.vocalsFile ?? song.audioName),
  inst: !!song.instFile && files.has(song.instFile),
});

/** Every track is there from the start, and the mix only mutes them. Called from a tap, so audio can start. */
export async function openChecking(song: Song, files: AudioFiles, mix: Mix, speed: number): Promise<KaraokePlayer> {
  // Created before anything is awaited, so they are still inside the tap.
  const voice = files.media(song.vocalsFile ?? song.audioName);
  const inst = files.media(song.instFile);
  const { ctx } = await openPlayback();
  await Promise.all([voice?.unlocked, inst?.unlocked]);
  const { tolerance, fixedDo, volumes } = getPrefs();
  const player = new KaraokePlayer(
    ctx,
    song,
    { voice: voice?.el ?? null, voiceOffset: voiceOffset(song), inst: inst?.el ?? null, original: null },
    { play: { voice: true, inst: true, melody: false, original: false }, octave: 0, tolerance, octaveFree: false, extraLatency: 0, speed, fixedDo, volumes },
  );
  player.setMix(mix);
  return player;
}

export function checkingChannels(song: Song, files: AudioFiles): Channel[] {
  const { voice, inst } = has(song, files);
  return [...(voice ? (["voice"] as const) : []), ...(inst ? (["inst"] as const) : []), "melody", "solfa"];
}

/** What is heard. Tracks without a file can't be chosen. */
export function MixChecks({ song, files, mix, onChange }: { song: Song; files: AudioFiles; mix: Mix; onChange: (m: Mix) => void }) {
  const { voice, inst } = has(song, files);
  // A voice that is not there must not count as chosen: the player would put the guide melody in its place.
  const check = (of: keyof Mix, label: string) => (
    <label>
      <input type="checkbox" checked={mix[of]} onChange={(e) => onChange({ ...mix, voice: mix.voice && voice, [of]: e.target.checked })} /> {label}
    </label>
  );
  return (
    <section className="toggles">
      {voice && check("voice", "声")}
      {check("melody", "音符（ガイドメロディ）")}
      {check("solfa", "音符（ドレミの声）")}
      {inst && check("inst", "伴奏")}
    </section>
  );
}
