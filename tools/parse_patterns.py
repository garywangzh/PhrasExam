"""Turn single-column OCR of the sentence-pattern pages into readable notes."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)

SKIP = ("高考英语翻译重点句型", "句型规则", "一、重点句型", "嘉定区", "二、重点词块")


def clean_line(text: str) -> str:
    s = re.sub(r"\s+", " ", text).strip()
    s = s.replace("( ", "(").replace(" )", ")")
    s = re.sub(r"\.{4,}", "...", s)
    s = re.sub(r"…{2,}", "……", s)
    return s


def parse_set(set_name: str):
    patterns = []
    current = None
    current_letter = ""
    for page in range(1, 6):
        path = ROOT / "_work" / "ocr" / f"{set_name}_{page:02d}.json"
        if not path.exists():
            continue
        data = json.loads(path.read_text(encoding="utf-8"))[0]
        for b, text in zip(data["rec_boxes"], data["rec_texts"]):
            if b[0] > 600:
                continue
            line = clean_line(text)
            if not line or any(k in line for k in SKIP) or re.fullmatch(r"\d{1,3}", line):
                continue
            if re.fullmatch(r"[A-Z](?:\s*[&—–-]\s*[A-Z])?", line):
                current_letter = line
                current = None
                continue
            m = re.match(r"^(\d+)\s*[.、]\s*(.+)$", line)
            if m:
                current = {
                    "set": set_name,
                    "page": page,
                    "letter": current_letter,
                    "number": int(m.group(1)),
                    "title": m.group(2).strip(),
                    "body": [],
                }
                patterns.append(current)
            elif current is not None:
                current["body"].append(line)
            else:
                # OCR occasionally misses the first item number. Keep it instead
                # of dropping a study point.
                current = {
                    "set": set_name,
                    "page": page,
                    "letter": current_letter,
                    "number": 0,
                    "title": line,
                    "body": [],
                }
                patterns.append(current)
    for i, p in enumerate(patterns, 1):
        p["id"] = f"PATTERN-{set_name.upper()}-{i:02d}"
        p["body"] = "\n".join(p["body"])
        p["letter"] = p["letter"].replace(" ", "")
        if set_name == "oz":
            # OCR missed the tinted O and P headings, and the U—Z range
            # heading was not matched by the original single-letter pattern.
            # Assign the exact printed groups from the numbered sequence on
            # the five provided pages (numbers 9 and 10 are not in the scan).
            n = p["number"]
            p["letter"] = "O" if n <= 8 else "P" if n <= 22 else "Q & R" if n <= 34 else "S" if n <= 46 else "T" if n <= 62 else "U–Z"
    return patterns


def main():
    an = parse_set("an")
    oz = parse_set("oz") if (ROOT / "_work" / "ocr" / "oz_01.json").exists() else []
    allp = an + oz
    (OUT / "patterns.json").write_text(json.dumps(allp, ensure_ascii=False, indent=2), encoding="utf-8")
    print("counts", len(an), len(oz))
    for p in allp:
        print(p["id"], p["letter"], p["number"], p["title"][:74], "| body lines", len(p["body"].splitlines()))


if __name__ == "__main__":
    main()
