"""Lines of lyrics in hiragana, as they are sung: reading.py IN.txt OUT.txt (UTF-8, line by line)

は, へ and を are written as they are said when they are particles, and a う that only makes the お before it
longer becomes ー: あいじょー, but おもう. えい stays, as it is sung both ways.
"""
import re
import sys
from pathlib import Path

import pyopenjtalk

KANA = re.compile("[ぁ-ゔー]")


def hiragana(text):
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヴ" else c for c in text)


def drawn_out(read, said):
    """said: how the dictionary pronounces it, where ’ marks a vowel that is only whispered."""
    said = said.replace("’", "")
    return "".join("ー" if (r, s) == ("ウ", "ー") else r for r, s in zip(read, said)) if len(read) == len(said) else read


def reading(text):
    out = []
    for part in re.split(r"(\s+)", text.strip()):
        if not part or part.isspace():
            out.append(" " if part else "")
            continue
        for word in pyopenjtalk.run_frontend(part):
            particle = word["pos"] == "助詞" and word["string"] in ("は", "へ", "を")
            said = word["pron"] if particle else drawn_out(word["read"], word["pron"])
            kana = hiragana(said if said not in ("*", "、", "。", "？", "！") else word["string"])
            out.append("".join(KANA.findall(kana)))
    return re.sub(" +", " ", "".join(out)).strip()


if __name__ == "__main__":
    lines = Path(sys.argv[1]).read_text(encoding="utf-8").split("\n")
    Path(sys.argv[2]).write_text("\n".join(map(reading, lines)), encoding="utf-8")
