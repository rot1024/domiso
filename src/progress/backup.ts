import type { Plan } from "../karaoke/plan";
import { parseSong, type Song } from "../karaoke/song";
import type { Run } from "./marks";
import type { LessonNote } from "./notebook";

/** Everything kept in the browser but sound: the songs' audio and the recorded takes would make it far too large. */
export interface Backup {
  format: "domiso-backup";
  version: 1;
  created: string;
  songs: { key: string; opened: string; song: Song }[];
  plans: Plan[];
  runs: Run[];
  /** Not in older ones. */
  lessons?: LessonNote[];
}

/** Null if the text is something else. */
export function parseBackup(text: string): Backup | null {
  let d: Backup;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (d?.format !== "domiso-backup") return null;
  if (d.version !== 1) throw new Error(`対応していないバージョンのバックアップです (${d.version})`);
  const sound =
    [d.songs, d.plans, d.runs].every(Array.isArray) &&
    d.songs.every((s) => typeof s?.key === "string" && typeof s.opened === "string") &&
    d.plans.every((p) => typeof p?.id === "string" && Array.isArray(p.phrases)) &&
    d.runs.every((r) => typeof r?.id === "string" && typeof r.at === "string" && Array.isArray(r.marks)) &&
    (d.lessons ?? []).every((l) => [l?.id, l?.date, l?.learned, l?.todo, l?.ask].every((x) => typeof x === "string"));
  if (!sound) throw new Error("バックアップが壊れています");
  for (const { song } of [...d.songs, ...d.plans]) parseSong(JSON.stringify(song));
  return d;
}
