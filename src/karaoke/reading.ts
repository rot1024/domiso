import type { LoaderConfig, TokenizerBuilder } from "@patdx/kuromoji";

type Tokenizer = Awaited<ReturnType<TokenizerBuilder["build"]>>;

// How lyrics are read, with a dictionary that works in the browser (kuromoji with IPADIC). The CLI uses
// another one (cli/lyrics/reading.py), so a few words may be read differently.

/** What the reading of a word and its pronunciation differ in, as far as it matters for singing. */
const SAID: Record<string, string> = {
  "ウー": "ー", // a う that only makes the お before it longer: あいじょー. えい stays, as it is sung both ways
  "ハワ": "ワ", // the particles は and へ
  "ヘエ": "エ",
};

/** With 人 after them; the dictionary reads them いちにん and ににん. */
const PEOPLE: Record<string, string> = { 一: "ひとり", 二: "ふたり" };

/** A word in hiragana as it is sung. */
export function sungAs(reading: string, pronunciation = reading): string {
  const said = [...pronunciation];
  const kana = [...reading].map((r, i) => (said.length === [...reading].length ? (SAID[r + said[i]] ?? r) : r)).join("");
  return kana.replace(/[ァ-ヴ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** What is left in a reading that is no kana and would be sung nevertheless: words the dictionary doesn't have. */
export const unread = (line: string) => line.match(/[\p{L}\p{N}]+/gu)?.flatMap((w) => w.match(/[^ぁ-ゖァ-ヺー]+/g) ?? []) ?? [];

/** Lines of lyrics in hiragana; words that the dictionary doesn't have stay as they are. */
export function readLines(tokenizer: Tokenizer, lines: string[]): string[] {
  return lines.map((line) =>
    line
      .normalize("NFKC")
      .split(/\s+/)
      .map((part) =>
        tokenizer
          .tokenize(part)
          .map((w, i, all) => {
            const people = PEOPLE[w.surface_form];
            if (people && all[i + 1]?.surface_form === "人") return people;
            if (w.surface_form === "人" && PEOPLE[all[i - 1]?.surface_form]) return "";
            if (w.surface_form === "う" && w.pos === "助動詞") return "ー"; // 行こう, だろう
            const known = w.reading && w.reading !== "*";
            return known ? sungAs(w.reading!, w.pronunciation) : sungAs(w.surface_form);
          })
          .join("")
          .replace(/[^\p{L}\p{N}ー]/gu, ""),
      )
      .filter(Boolean)
      .join(" "),
  );
}

let tokenizer: Promise<Tokenizer> | null = null;

/** Loads the dictionary (17 MB, once) from `loader`. */
export function openDictionary(loader: LoaderConfig): Promise<Tokenizer> {
  tokenizer ??= import("@patdx/kuromoji").then((k) => new k.TokenizerBuilder({ loader }).build());
  tokenizer.catch(() => (tokenizer = null)); // so that the next try starts over
  return tokenizer;
}
