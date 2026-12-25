"""Reconstruct the two-column preposition book from word coordinates.

Linear text extraction puts some Chinese glosses one line before their English
headword (the baselines differ by a couple of points). Reading the Poppler TSV
boxes and assigning each gloss line to its nearest numbered headword fixes that
class of error instead of hand-patching individual entries.
"""
from __future__ import annotations

import csv
import json
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TSV = ROOT / "_work" / "text" / "prepositions.tsv"
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)
CJK = re.compile(r"[\u3400-\u9fff]")


def load_words():
    pages = defaultdict(list)
    with TSV.open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
            if row["level"] != "5" or not row["text"].strip():
                continue
            pages[int(row["page_num"])].append(
                {"top": float(row["top"]), "left": float(row["left"]), "text": row["text"].strip()}
            )
    return pages


def visual_chinese_lines(words):
    """Group Chinese-column word boxes into printed lines."""
    cw = sorted([w for w in words if w["left"] >= 300], key=lambda w: (w["top"], w["left"]))
    lines = []
    for w in cw:
        if not lines or abs(w["top"] - lines[-1]["top"]) > 5:
            lines.append({"top": w["top"], "parts": [w]})
        else:
            lines[-1]["parts"].append(w)
    result = []
    for line in lines:
        text = " ".join(p["text"] for p in sorted(line["parts"], key=lambda p: p["left"])).strip()
        if CJK.search(text) and any(k in text for k in ("中文含义", "英文结构", "编号")):
            continue
        result.append({"top": line["top"], "text": re.sub(r"[ \t]+", " ", text)})
    return result


def main():
    pages = load_words()
    records = []
    problems = []
    for page, words in sorted(pages.items()):
        anchors = sorted(
            [
                w
                for w in words
                if w["left"] < 75 and re.fullmatch(r"\d+", w["text"]) and 390 <= int(w["text"]) <= 1744
            ],
            key=lambda w: w["top"],
        )
        if not anchors:
            continue
        en_words = sorted(
            [
                w
                for w in words
                if 75 <= w["left"] < 300 and not CJK.search(w["text"])
                and w["top"] < 790
                and not any(k in w["text"] for k in ("编号", "英文结构", "中文含义"))
            ],
            key=lambda w: (w["top"], w["left"]),
        )
        en_by_no = {int(a["text"]): [] for a in anchors}
        for w in en_words:
            candidates = [a for a in anchors if a["top"] <= w["top"] + 1.6]
            if candidates:
                en_by_no[int(candidates[-1]["text"])].append(w)
        # Assign every Chinese line to the closest numbered baseline. Continuation
        # lines may sit a few points above a headword, but not far from it.
        cn_lines = {int(a["text"]): [] for a in anchors}
        for line in visual_chinese_lines(words):
            near = min(anchors, key=lambda a: abs(a["top"] - line["top"]))
            if abs(near["top"] - line["top"]) <= 24:
                cn_lines[int(near["text"])].append(line)
        for a in anchors:
            no = int(a["text"])
            en = re.sub(r"\s+", " ", " ".join(w["text"] for w in en_by_no[no])).strip()
            meaning_lines, note_lines = [], []
            in_note = False
            for line in sorted(cn_lines[no], key=lambda x: x["top"]):
                text = line["text"].strip()
                if text.startswith("辨析"):
                    in_note = True
                if in_note:
                    note_lines.append(text)
                    if re.search(r"[。！？.!?]$", text):
                        in_note = False
                else:
                    meaning_lines.append(text)
            meaning = re.sub(r"\s+", "", " ".join(meaning_lines)).strip()
            note = re.sub(r"\s+", " ", " ".join(note_lines)).strip()
            # Poppler keeps the printed "辨析：" prefix in the note line.
            cn = meaning + note
            records.append({"no": no, "en": en, "cn": cn})
            if not en or not meaning:
                problems.append({"page": page, "no": no, "en": en, "cn": cn})
    records.sort(key=lambda r: r["no"])
    numbers = [r["no"] for r in records]
    report = {
        "count": len(records),
        "missingNumbers": sorted(set(range(390, 1745)) - set(numbers)),
        "duplicates": sorted(n for n in set(numbers) if numbers.count(n) > 1),
        "incomplete": problems,
    }
    (OUT / "prepositions.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "prepositions_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "incomplete"}, ensure_ascii=False))
    print("incomplete", len(problems), problems[:8])
    for r in records[:3] + [x for x in records if x["no"] in (420, 421, 547, 726, 727)] + records[-2:]:
        print(r["no"], "|", r["en"], "|", r["cn"])


if __name__ == "__main__":
    main()
