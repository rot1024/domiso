import { useEffect, useMemo, useState } from "react";
import { openStored, setError, useLibrary } from "./karaoke/library";
import { partsDone, Shape, ShapeLegend } from "./karaoke/SongShape";
import { songKey } from "./karaoke/take";
import { storedSongs, type StoredSong } from "./karaoke/takes-db";
import { go } from "./nav";
import { noteStates } from "./progress/abilities";
import type { Run } from "./progress/marks";
import { useRecords } from "./progress/records";

/** The songs kept on this device; null until they are read. */
export function useSongs(): StoredSong[] | null {
  const { stored } = useLibrary();
  const [songs, setSongs] = useState<StoredSong[] | null>(null);
  useEffect(() => {
    let gone = false;
    storedSongs().then(
      (found) => !gone && setSongs(found),
      (e) => {
        console.error(e);
        if (gone) return;
        setSongs([]);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => void (gone = true);
  }, [stored]);
  return songs;
}

interface Props {
  /** Whether it stands next to what is chosen from it. */
  beside: boolean;
  /** Whether the page of the open song is there as well. */
  songOpen: boolean;
}

export function Songs({ beside, songOpen }: Props) {
  const songs = useSongs();
  const { runs } = useRecords();
  const { error, song } = useLibrary();
  const Box = beside ? "aside" : "main";
  const [failed, setFailed] = useState("");
  // Next to what is opened, the list stays as it is instead of moving the song under the pointer to the top.
  const shown = beside ? songs && [...songs].sort((a, b) => a.song.title.localeCompare(b.song.title, "ja")) : songs;
  const open = (key: string) => {
    setFailed("");
    openStored(key).then(
      (done) => done && go({ id: "karaokeSetup" }),
      (e) => setFailed(`開けませんでした: ${e instanceof Error ? e.message : e}`),
    );
  };
  return (
    <Box id="songs" className={beside ? "screen tabbed beside" : "screen tabbed"}>
      <header className="page-head">
        <h1>曲</h1>
      </header>
      <button className="primary" onClick={() => go({ id: "transcribe" })}>
        曲を追加
      </button>
      <p className="error" role="alert">
        {failed || (!beside && error)}
      </p>
      {shown?.map((s) => (
        <SongCard key={s.key} stored={s} runs={runs ?? []} current={songOpen && !!song && songKey(song) === s.key && beside} onOpen={() => open(s.key)} />
      ))}
      {songs?.length === 0 && <p className="hint">まだ曲がありません。追加した曲は、音声ごとこの端末に残ります。</p>}
      {!!songs?.length && <ShapeLegend />}
    </Box>
  );
}

function SongCard({ stored: { key, song }, runs, current, onOpen }: { stored: StoredSong; runs: Run[]; current: boolean; onOpen: () => void }) {
  const states = useMemo(() => noteStates(song.notes, runs.filter((r) => r.songKey === key)), [song, runs, key]);
  const text = partsDone(song, states);
  return (
    <button className="card song-card" aria-current={current || undefined} onClick={onOpen}>
      <b>{song.title}</b>
      <Shape notes={song.notes} states={states} label={`メロディの形。${text}`} />
      <small>{text}</small>
    </button>
  );
}
