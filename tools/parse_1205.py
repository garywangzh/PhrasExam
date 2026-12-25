from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT = ROOT / "_work" / "text" / "1205_quicklookup.txt"
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)

GROUPS = [
    ("1.***", "★★★"),
    ("2**", "★★"),
    ("3.*", "★"),
    ("（中等）", "中等"),
    ("（较易）", "较易"),
]


def split_top(text: str, separator: str = "；"):
    chunks = []
    buf = []
    depth = 0
    for ch in text:
        if ch in "（(":
            depth += 1
        elif ch in "）)":
            depth = max(0, depth - 1)
        if ch == separator and depth == 0:
            chunks.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    if "".join(buf).strip():
        chunks.append("".join(buf).strip())
    return chunks


def main():
    lines = TEXT.read_text(encoding="utf-8").splitlines()
    start = next(i for i, x in enumerate(lines) if x.strip() == "单词速查")
    raw = lines[start + 1 :]
    groups = []
    for label, code in GROUPS:
        at = next(i for i, x in enumerate(raw) if x.strip() == label)
        groups.append((label, code, at))
    records = []
    errors = []
    for gi, (label, code, at) in enumerate(groups):
        end = groups[gi + 1][2] if gi + 1 < len(groups) else len(raw)
        clean_lines = []
        for x in raw[at + 1 : end]:
            s = x.strip()
            if not s or "G3-140YY" in s or "复迅学校内部资料" in s or "Tel:" in s or re.fullmatch(r"第\s*\d+\s*页.*", s):
                continue
            clean_lines.append(s)
        text = re.sub(r"\s+", " ", " ".join(clean_lines))
        # A wrapped English head may be split from its POS and gloss by a space.
        for chunk in split_top(text):
            m = re.match(r"^([A-Za-z][A-Za-z-]*)\s+([A-Za-z ./]+?)\s*[（(]([^）]+)[）)]\s*$", chunk)
            if not m:
                errors.append(chunk[:120])
                continue
            word, pos, senses_raw = m.group(1), m.group(2).strip(), m.group(3).strip()
            pos = re.sub(r"\s+", "", pos)
            senses_raw = re.sub(r"(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])", "", senses_raw)
            senses = [s.strip("。 ") for s in re.split(r"[；;]", senses_raw) if s.strip("。 ")]
            records.append(
                {
                    "word": word,
                    "pos": pos,
                    "senses": senses,
                    "levelRaw": label,
                    "level": code,
                }
            )
    for i, r in enumerate(records, 1):
        r["id"] = f"QL-{i:03d}"
    report = {
        "total": len(records),
        "byLevel": {code: sum(1 for r in records if r["level"] == code) for _, code in GROUPS},
        "errors": errors,
    }
    (OUT / "quicklookup_1205.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "1205_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(records[:4])
    print(records[-3:])


if __name__ == "__main__":
    main()
