"""Rebuild the scanned three-column vocabulary tables from OCR geometry."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)

HEADERS = {"词块", "含义", "典型例句"}


def normalize(text: str, right: bool = False) -> str:
    s = text.strip().replace("…", "…")
    s = re.sub(r"[ \t]+", " ", s)
    if right:
        s = re.sub(r"\s+([,.;:?!])", r"\1", s)
        s = re.sub(r"-\s+(?=[a-z])", "-", s)
        s = s.replace(" ;", ";").replace(" ’", "’")
    s = re.sub(r"(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])", "", s)
    return s.strip()


def detect_row_bands(image_path: Path):
    image = cv2.imread(str(image_path), 0)
    h, w = image.shape
    # Faint gray rules need a permissive threshold. A long horizontal opening
    # removes letters while leaving the printed row separators.
    # O-Z 的重点词块表用了更浅的细线；235 catches those rules without
    # turning body text into long horizontal runs.
    inverted = cv2.threshold(image, 235, 255, cv2.THRESH_BINARY_INV)[1]
    horizontal = cv2.morphologyEx(
        inverted, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(80, w // 10), 1))
    )
    row_sums = horizontal.sum(axis=1)
    ys = np.where(row_sums > max(90, w * 0.12))[0]
    lines = []
    for y in ys:
        y = int(y)
        if not lines or y > lines[-1][-1] + 1:
            lines.append([y])
        else:
            lines[-1].append(y)
    centers = [round((line[0] + line[-1]) / 2, 1) for line in lines]
    return image, centers


def parse_page(set_name: str, page_name: str):
    ocr_path = ROOT / "_work" / "ocr" / f"{set_name}_{page_name}.json"
    image_path = ROOT / "_work" / "renders" / set_name / f"page-{page_name}.png"
    data = json.loads(ocr_path.read_text(encoding="utf-8"))[0]
    boxes = []
    for b, t, s in zip(data["rec_boxes"], data["rec_texts"], data["rec_scores"]):
        boxes.append({"x1": b[0], "y1": b[1], "x2": b[2], "y2": b[3], "text": t.strip(), "score": s})
    image, lines = detect_row_bands(image_path)
    h, w = image.shape
    if len(lines) < 5:
        return [], {"page": page_name, "reason": "not a ruled table", "lines": len(lines)}
    letters = [
        (b["y1"], b["text"].strip())
        for b in boxes
        if re.fullmatch(r"[A-Z]", b["text"].strip()) and b["x1"] < w * 0.25
    ]
    letters.sort()
    records = []
    issues = []
    for y1, y2 in zip(lines, lines[1:]):
        if y2 - y1 < 12:
            continue
        inside = [b for b in boxes if y1 + 2 < (b["y1"] + b["y2"]) / 2 < y2 - 1]
        if not inside:
            continue
        cols = {"left": [], "mid": [], "right": []}
        for b in inside:
            cx = (b["x1"] + b["x2"]) / 2
            if cx < w * 0.30:
                cols["left"].append(b)
            elif cx < w * 0.50:
                cols["mid"].append(b)
            else:
                cols["right"].append(b)
        for key in cols:
            cols[key].sort(key=lambda b: (round(b["y1"] / 3), b["x1"]))
        left = normalize(" ".join(b["text"] for b in cols["left"]))
        mid = normalize(" ".join(b["text"] for b in cols["mid"]))
        right = normalize(" ".join(b["text"] for b in cols["right"]), right=True)
        if left in HEADERS or mid in HEADERS or right in HEADERS:
            continue
        if not left and not mid and not right:
            continue
        if re.fullmatch(r"[A-Z](?:\s*&\s*[A-Z])?", left) and not mid and not right:
            # A section letter that happens to sit between two rules.
            continue
        if re.fullmatch(r"[A-Z]\s*[—–-]\s*[A-Z]", left) and not mid and not right:
            # A range heading such as "U—Z" is not a vocabulary row.
            continue
        letter = ""
        for ly, lt in letters:
            if ly < y2:
                letter = lt
        rec = {
            "set": set_name,
            "page": int(page_name),
            "letter": letter,
            "y1": y1,
            "y2": y2,
            "en": left,
            "zh": mid,
            "example": right,
            "confidence": round(min([b["score"] for b in inside]), 2),
        }
        if not left or not mid or not right or len(left) > 70:
            issues.append({k: rec[k] for k in ("page", "y1", "en", "zh", "example")})
        if left or mid or right:
            records.append(rec)
    return records, {"page": page_name, "rows": len(records), "letters": [x[1] for x in letters], "issues": issues}


def main():
    all_records = []
    reports = []
    for set_name in ("an", "oz"):
        files = sorted((ROOT / "_work" / "ocr").glob(f"{set_name}_*.json"))
        for f in files:
            page = f.stem.split("_")[-1]
            if int(page) < 6:
                continue
            recs, report = parse_page(set_name, page)
            all_records += recs
            reports.append(report)
    # Stitch rows whose example wrapped onto the next scanned page, carry the
    # current alphabet section forward, and assign provenance IDs.
    stitched = []
    for set_name in ("an", "oz"):
        last_letter = ""
        for rec in [r for r in all_records if r["set"] == set_name]:
            if rec["en"].isdigit() and not rec["zh"] and not rec["example"]:
                continue
            # A ruled row can continue across the page boundary. The first
            # incomplete row on a new page belongs to the previous record.
            if (
                stitched
                and stitched[-1]["set"] == set_name
                and rec["page"] == stitched[-1]["page"] + 1
                and rec["y1"] < 180
                and (not rec["en"] or not rec["zh"] or not rec["example"])
            ):
                prev = stitched[-1]
                if rec["en"]:
                    prev["en"] = normalize(prev["en"] + " " + rec["en"])
                if rec["zh"]:
                    prev["zh"] = normalize(prev["zh"] + rec["zh"])
                if rec["example"]:
                    prev["example"] = normalize(prev["example"] + " " + rec["example"], right=True)
                continue
            if rec["example"] and not rec["en"] and not rec["zh"]:
                if stitched and stitched[-1]["set"] == set_name:
                    stitched[-1]["example"] = normalize(stitched[-1]["example"] + " " + rec["example"], right=True)
                continue
            if rec["letter"]:
                last_letter = rec["letter"]
            elif last_letter:
                rec["letter"] = last_letter
            stitched.append(rec)
    all_records = stitched
    for rec in all_records:
        if rec["set"] == "an" and rec["page"] == 17 and not rec["en"]:
            rec["en"] = "with the help of"
    for set_name in ("an", "oz"):
        subset = [r for r in all_records if r["set"] == set_name]
        for i, r in enumerate(subset, 1):
            r["id"] = f"CHUNK-{set_name.upper()}-{i:04d}"
    (OUT / "chunks_ocr.json").write_text(json.dumps(all_records, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "tables_report.json").write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")
    print("pages", len(reports), "rows", len(all_records))
    for r in reports:
        print(r["page"], r.get("rows"), r.get("letters"), "issues", len(r.get("issues", [])))
    for r in all_records[:8] + all_records[-5:]:
        print(r["id"], r["page"], r["letter"], "|", r["en"], "|", r["zh"], "|", r["example"])
    for r in reports:
        for x in r.get("issues", []):
            print("ISSUE", x)


if __name__ == "__main__":
    main()
