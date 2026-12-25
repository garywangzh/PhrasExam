"""Align themed Chinese prompts with the answer-key word list.

The answer pages are laid out as two newspaper-style columns. The same numbered
sub-table appears once in the worksheets and once in the answer key, although
the two-coloured row order can differ. We therefore segment both streams into
numbered sub-tables and align each by its printed number. This avoids the
off-by-one mistakes that a naive positional zip produces.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PARSED = ROOT / "_work" / "parsed"
OCR = ROOT / "_work" / "ocr"
OUT = PARSED / "life_groups.json"

NUM = re.compile(r"(?<!\d)(\d{1,2})\s*[.．、]\s*")
CJK = re.compile(r"[\u3400-\u9fff]")


def load(n):
    return json.loads((OCR / f"life_{n:02d}.json").read_text(encoding="utf-8"))[0]


def boxes_for(d, n, answer=False):
    width = 1075
    boxes = []
    for b, text in zip(d["rec_boxes"], d["rec_texts"]):
        s = str(text).replace("\u3000", " ").strip()
        if not s:
            continue
        boxes.append({"x": b[0], "y": b[1], "x2": b[2], "y2": b[3], "text": s})
    if answer:  # Only page 22 has a preceding multiple-choice answer key.
        marker = next((b for b in boxes if "第三部分" in b["text"]), None)
        if marker:
            boxes = [b for b in boxes if b["y"] >= marker["y"]]
        # Column-major reading order for the compressed two-column answer key.
        # Left entries start around x=95–305; the right column starts at
        # x≈520. A midpoint of 450 cleanly separates the two printed columns.
        boxes.sort(key=lambda b: (0 if b["x"] < 450 else 1, int(b["y"] // 25), b["x"]))
    else:
        boxes.sort(key=lambda b: (int(b["y"] // 18), b["x"]))
    return boxes


def extract_numbered(boxes, is_answer=False, with_meta=False):
    items = []
    cur = None
    topic = ""
    for b in boxes:
        s = b["text"]
        is_topic = bool(re.search(r"[A-Za-z]", s) and CJK.search(s)) and not NUM.match(s) and not any(
            k in s for k in ("高中英语", "第三部分", "第二部分", "续表", "修订版")
        ) and len(s) < 70
        if is_topic:
            if cur is not None and cur["text"].strip():
                items.append(cur)
                cur = None
            topic = s
            continue
        matches = list(NUM.finditer(s))
        if matches:
            prefix = s[: matches[0].start()].strip()
            if prefix and cur is not None and not is_answer:
                cur["text"] += " " + prefix
            for k, m in enumerate(matches):
                if cur is not None and cur["text"].strip():
                    items.append(cur)
                end = matches[k + 1].start() if k + 1 < len(matches) else len(s)
                cur = {"printedNo": int(m.group(1)), "text": s[m.end() : end].strip(), "topic": topic}
        elif cur is not None:
            # On worksheets headings carry Latin letters or a colon/parenthesis;
            # short Chinese-only fragments are wrapped continuations.
            looks_like_heading = bool(re.search(r"[A-Za-z]{2}|[：:（）()]|^第|^Test|^续表", s))
            if not is_answer and not looks_like_heading and CJK.search(s) and len(s) <= 30:
                cur["text"] += " " + s
            elif not is_answer and s in ("的", "等"):
                cur["text"] += s
    if cur is not None and cur["text"].strip():
        items.append(cur)
    return items


def tidy_zh(s):
    s = re.sub(r"\s+", "", s)
    s = s.replace("；", "；").replace("（ ", "（").replace(" ）", "）")
    s = re.sub(r"[_＿]+", "", s)
    s = s.strip("，。；：")
    return s


def tidy_en(s):
    s = re.sub(r"\s+", " ", s).strip()
    s = s.replace("’", "'")
    s = s.strip("，。；：")
    return s


def topic_title(raw: str) -> str:
    raw = re.sub(r"\s+", " ", raw).strip()
    m = re.match(r"^(.+?)[（(]([^()（）]+)[)）]\s*$", raw)
    if not m:
        return raw.replace("&", " & ").strip()
    en = re.sub(r"\s*&\s*", " & ", m.group(1).strip()).strip()
    zh = re.sub(r"\s+", "", m.group(2))
    zh = zh.replace("[I]", " Ⅰ").replace("[Ⅱ]", " Ⅱ").replace("[II]", " Ⅱ")
    zh = zh.strip("[]［］ ")
    return f"{en} · {zh}"


def subgroups(items):
    groups = []
    cur = []
    for it in items:
        if it["printedNo"] == 1 and cur:
            groups.append(cur)
            cur = []
        cur.append(it)
    if cur:
        groups.append(cur)
    return groups


def main():
    questions = []
    for n in range(1, 22):
        questions += extract_numbered(boxes_for(load(n), n, False), False)
    answers = []
    for n in range(22, 31):
        answers += extract_numbered(boxes_for(load(n), n, True), True)
    last_topic = ""
    for answer_item in answers:
        if answer_item.get("topic"):
            last_topic = answer_item["topic"]
        elif last_topic:
            answer_item["topic"] = last_topic
    print("questions", len(questions), "answers", len(answers))
    qgroups = subgroups(questions)
    agroups = subgroups(answers)
    print("subgroups", len(qgroups), len(agroups))
    all_pairs = []
    skipped = []
    if len(qgroups) != len(agroups):
        raise SystemExit(f"Cannot align: {len(qgroups)} question subgroups vs {len(agroups)} answer subgroups")
    for gi, (qg, ag) in enumerate(zip(qgroups, agroups), 1):
        bynumber = {}
        for q in qg:
            bynumber.setdefault(q["printedNo"], []).append(q)
        used = set()
        for a in ag:
            candidates = [q for q in bynumber.get(a["printedNo"], []) if id(q) not in used]
            if not candidates:
                skipped.append({"group": gi, "number": a["printedNo"], "answer": a["text"], "topic": a.get("topic", "")})
                continue
            q = candidates[0]
            used.add(id(q))
            all_pairs.append(
                {
                    "zh": tidy_zh(q["text"]),
                    "en": tidy_en(a["text"]),
                    "printedNo": a["printedNo"],
                    "answerGroup": gi,
                    "topicRaw": a.get("topic", ""),
                }
            )
    print("pairs", len(all_pairs), "skipped", len(skipped), skipped[:12])
    for i in [0, 1, 14, 26, 27, 28, 29, 80, 300, 500, 700, 900]:
        if i < len(all_pairs):
            p = all_pairs[i]
            print(i + 1, p["zh"], "=>", p["en"], "|", topic_title(p["topicRaw"]))
    by_topic = {}
    for p in all_pairs:
        title = topic_title(p["topicRaw"]) or "生活化分类词"
        by_topic.setdefault(title, []).append({"zh": p["zh"], "en": p["en"]})
    all_groups = [
        {"id": f"life-{i:02d}", "title": title, "items": items}
        for i, (title, items) in enumerate(by_topic.items(), 1)
        if items
    ]
    OUT.write_text(json.dumps(all_groups, ensure_ascii=False, indent=2), encoding="utf-8")
    (PARSED / "life_report.json").write_text(
        json.dumps({"questions": len(questions), "answers": len(answers), "pairs": len(all_pairs), "skipped": skipped, "groups": [(g["title"], len(g["items"])) for g in all_groups]}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
