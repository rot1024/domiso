import { useMemo, useState } from "react";
import { clock } from "../controls";
import { compareExpressions, type Difference, type OwnVoice } from "./own-voice";
import { describe, KINDS, LABELS, SHAPES, type Kind } from "./expression";
import type { Song } from "./song";

/** What is heard at the moment: one note, by the original singer or as it was sung in the take. */
export interface HeardNote {
  note: number;
  kind: Kind;
  who: "original" | "self";
}

/** So many are listed until all are asked for. */
const FEW = 5;

const LISTS = [
  ["original", "お手本だけ（自分はしていない）"],
  ["self", "自分だけ（お手本はしていない）"],
] as const;

interface Props {
  song: Song;
  own: OwnVoice;
  /** How much later the take is than it was laid on the song, in seconds. */
  shift: number;
  /** The names of the notes, for a song without lyrics. */
  names: string[];
  heard: HeardNote | null;
  onHear: (note: number, kind: Kind) => void;
}

/** The expressions of the original and of the take, and the places where they differ. */
export function Compare({ song, own, shift, names, heard, onHear }: Props) {
  const found = useMemo(() => compareExpressions(song, own, shift), [song, own, shift]);
  const { compared, off, unsure, counts, differences } = found;
  if (!compared) return <p className="hint">{off ? "音程がお手本から離れていて、比べられませんでした。" : unsure ? "お手本の音に自信のない所だけだったので、比べられませんでした。" : "声が聞き取れなかったので、比べられませんでした。"}</p>;
  const kinds = KINDS.filter((k) => counts[k].original || counts[k].self);
  return (
    <>
      <p className="hint">
        {`歌った音のうち ${compared}音を比べました。`}
        {off > 0 && `ほかの${off}音は、音程がお手本から離れていて比べられません。`}
        {unsure > 0 && `採譜に自信のない${unsure}音は除いています。`}
      </p>
      {kinds.length === 0 ? (
        <p>お手本にも自分にも、表現は見つかりませんでした。</p>
      ) : (
        <table className="expression-counts">
          <thead>
            <tr>
              <th>表現</th>
              <th>お手本</th>
              <th>自分</th>
              <th>両方</th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((k) => (
              <tr key={k}>
                <th>
                  <svg viewBox="-1 -2 12 12" aria-hidden="true">
                    <path d={SHAPES[k]} />
                  </svg>
                  {LABELS[k]}
                </th>
                <td>{counts[k].original}</td>
                <td>{counts[k].self}</td>
                <td>{counts[k].both}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="differences">
        {LISTS.map(([by, title]) => {
          const list = differences.filter((d) => d.by === by);
          return list.length > 0 && <List key={by} title={title} list={list} song={song} names={names} heard={heard} onHear={onHear} />;
        })}
      </div>
    </>
  );
}

function List({ title, list, song, names, heard, onHear }: { title: string; list: Difference[] } & Pick<Props, "song" | "names" | "heard" | "onHear">) {
  const [all, setAll] = useState(false);
  return (
    <div>
      <h3>{`${title} ${list.length}`}</h3>
      {(all ? list : list.slice(0, FEW)).map((d) => {
        const now = heard?.note === d.note && heard.kind === d.kind ? heard.who : null;
        return (
          <button key={`${d.note}${d.kind}`} className={now ? "phrase-row now" : "phrase-row"} onClick={() => onHear(d.note, d.kind)}>
            {clock(song.notes[d.note].start)} <Words song={song} note={d.note} names={names} />
            <small>{now ? `♪ ${now === "original" ? "お手本" : "自分"}` : describe(d.expression)}</small>
          </button>
        );
      })}
      {list.length > FEW && (
        <button className="more" onClick={() => setAll(!all)}>
          {all ? "少なく見る" : `残り${list.length - FEW}か所も見る`}
        </button>
      )}
    </div>
  );
}

/** The note's syllable among those around it, or its name. */
function Words({ song: { notes }, note, names }: { song: Song; note: number; names: string[] }) {
  const word = (i: number) => notes[i].lyric ?? "";
  if (!word(note)) return <b>{names[note]}</b>;
  let [from, to] = [note, note];
  while (from > 0 && from > note - 4 && notes[from].start - notes[from - 1].end < 0.3) from--;
  while (to + 1 < notes.length && to < note + 3 && notes[to + 1].start - notes[to].end < 0.3) to++;
  const text = (a: number, b: number) => notes.slice(a, b).map((_, k) => word(a + k)).join("");
  return (
    <>
      {text(from, note)}
      <b>{word(note)}</b>
      {text(note + 1, to + 1)}
    </>
  );
}
