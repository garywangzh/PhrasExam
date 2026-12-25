from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT = ROOT / "_work" / "text"
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)

PLACEHOLDER = "______"


def clean_spaced(text: str) -> str:
    text = re.sub(r"[ \t]+", " ", text)
    # PDF extraction adds visual spacing inside labels and between some Han glyphs.
    text = re.sub(r"(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])", "", text)
    for a, b in [("英 文 ：", "英文："), ("中 文 ：", "中文："), ("（ ", "（"), (" ）", "）"), ("( ", "("), (" )", ")")]:
        text = text.replace(a, b)
    return text.strip()


def parse_answers(text: str):
    answers = {}
    current = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line or re.fullmatch(r"\d+", line) or "第" in line and "页" in line:
            continue
        m = re.match(r"^(\d+)[\.、]\s*(.*)", line)
        if m and 1 <= int(m.group(1)) <= 120:
            no = int(m.group(1))
            if no in answers or no < (current or 0):
                continue
            current = no
            answers[no] = m.group(2).strip()
        elif current:
            answers[current] += " " + line
    return answers


def parse_fourchar(text: str, answers: dict[int, str]):
    lines = text.splitlines()
    stop = next(i for i, line in enumerate(lines) if "常考一次多义" in line)
    starts = []
    for i, raw in enumerate(lines[:stop]):
        m = re.match(r"^(\d+)\.\s*(.+)", raw)
        if m:
            starts.append((i, int(m.group(1)), m.group(2).strip()))
    records = []
    for k, (i, no, title) in enumerate(starts):
        nxt = starts[k + 1][0] if k + 1 < len(starts) else stop
        block_lines = []
        for raw in lines[i + 1 : nxt]:
            line = raw.strip()
            if not line or "第" in line and "页" in line or line == "1121 补充用" or line.startswith("G3-140YY"):
                continue
            block_lines.append(line)
        block = clean_spaced(" ".join(block_lines))
        em = re.search(r"英\s*文\s*[:：]", block)
        cm = re.search(r"中\s*文\s*[:：]", block)
        if not em or not cm:
            raise ValueError(f"bad block {no}: {block[:140]}")
        zh_part = block[cm.end() : em.start()].strip()
        en_part = block[em.end() :].strip()
        en_part = re.sub(r"_{3,}", PLACEHOLDER, en_part)
        en_part = re.sub(r"\s+([,.;:?!])", r"\1", en_part)
        # English cue annotations in the Chinese stem.
        cues = []
        for m in re.finditer(r"[（(]([^（）()]*[A-Za-z][^（）()]*)[）)]", zh_part):
            cues.append(re.sub(r"\s+", " ", m.group(1)).strip())
        prompt = re.sub(r"\s*[（(]([^（）()]*[A-Za-z][^（）()]*)[）)]\s*", "", zh_part).strip()
        prompt = re.sub(r"\s+([，。；！？])", r"\1", prompt)
        records.append(
            {
                "no": no,
                "title": clean_spaced(title),
                "promptZh": prompt,
                "cues": cues,
                "stemEn": en_part,
                "answersRaw": answers.get(no, ""),
            }
        )
    return records


def parse_polysemy(text: str):
    lines = text.splitlines()
    start = next(i for i, line in enumerate(lines) if "常考一次多义" in line)
    groups = []
    current_group = None
    current_item = None
    for raw in lines[start + 1 :]:
        line = raw.strip()
        if not line or re.fullmatch(r"\d+", line) or ("第" in line and "页" in line) or line == "1121 补充用" or line.startswith("G3-140YY"):
            continue
        hm = re.match(r"^[一二三四五六七八九十]+、\s*(.+?)\s*(?:\([^)]*\))?\s*及其含义$", line)
        if hm:
            if current_item:
                current_group["items"].append(current_item)
                current_item = None
            if current_group:
                groups.append(current_group)
            current_group = {"name": hm.group(1).strip(), "items": []}
            continue
        m = re.match(r"^(\d+)[\.、]\s*([A-Za-z][A-Za-z -]*?)\s*[：:]\s*(.+)", line)
        if m and current_group:
            if current_item:
                current_group["items"].append(current_item)
            current_item = {"no": int(m.group(1)), "word": m.group(2).strip(), "body": m.group(3).strip()}
        elif current_item:
            current_item["body"] += " " + line
    if current_item:
        current_group["items"].append(current_item)
    if current_group:
        groups.append(current_group)
    for group in groups:
        for item in group["items"]:
            item["body"] = clean_spaced(item["body"])
            body = item["body"]
            # The first sentence before 例： is the gloss list; the remainder is examples.
            if "例：" in body:
                gloss, examples = body.split("例：", 1)
                senses = [s.strip() for s in re.split(r"[；;]", gloss.strip("。 ")) if s.strip()]
                item["senses"] = senses
                item["examplesRaw"] = examples.strip()
            else:
                item["senses"] = [body.strip("。 ")]
                item["examplesRaw"] = ""
            item["pos"] = "v." if group["name"] == "动词" else "n." if group["name"] == "名词" else ""
            item["group"] = group["name"]
    return groups


def main():
    text = (TEXT / "1121_supplement.txt").read_text(encoding="utf-8")
    ans = parse_answers((TEXT / "1121_answers.txt").read_text(encoding="utf-8"))
    four = parse_fourchar(text, ans)
    groups = parse_polysemy(text)
    missing = [r["no"] for r in four if not r["answersRaw"]]
    report = {
        "fourchar": len(four),
        "answerNumbers": len(ans),
        "missingAnswers": missing,
        "groups": {g["name"]: len(g["items"]) for g in groups},
        "badPlaceholders": [r["no"] for r in four if PLACEHOLDER not in r["stemEn"]],
    }
    (OUT / "fourchar_1121.json").write_text(json.dumps(four, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "polysemy_1121.json").write_text(json.dumps(groups, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "1121_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    for r in four[:3] + four[-2:]:
        print(r["no"], r["title"], "|", r["promptZh"][:52], "|", r["cues"], "|", r["stemEn"][:95], "=>", r["answersRaw"])
    for g in groups:
        print(g["name"], len(g["items"]), g["items"][0], g["items"][-1])


if __name__ == "__main__":
    main()
