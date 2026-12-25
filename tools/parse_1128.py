from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT = ROOT / "_work" / "text"
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)

PLACEHOLDER = "______"
NOISE = ("复迅学校内部资料", "Tel:", "第 ", "高三四字格（2）", "第一部分：", "第二部分：", "第三部分：")
CJK = re.compile(r"[\u3400-\u9fff]")


def clean_zh(text: str) -> str:
    text = re.sub(r"(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])", "", text)
    text = re.sub(r"(?<=[\u3400-\u9fff]) +(?=[，。；：？！、（()）])", "", text)
    text = re.sub(r"(?<=[，。；：？！、（()）]) +(?=[\u3400-\u9fff])", "", text)
    return re.sub(r"\s+", " ", text).strip()


def parse_answers(text: str):
    answers = {}
    current = None
    began = False
    for raw in text.splitlines():
        line = raw.strip()
        if "第一部分" in line:
            began = True
            continue
        if not began or not line:
            continue
        if "1128 讲义中" in line:
            break
        m = re.match(r"^(\d+)[\.、]\s*(.+)", line)
        if m:
            no = int(m.group(1))
            if 1 <= no <= 80 and no not in answers:
                current = no
                answers[no] = m.group(2).strip()
                continue
        if current and not any(x in line for x in ("参考答案", "阅读答案", "六选四")) and not re.match(r"^第[一二三四五六七八九十]+部分", line):
            answers[current] += " " + line
    return answers


def main():
    text = (TEXT / "1128_fourchar2.txt").read_text(encoding="utf-8")
    lines = text.splitlines()
    start = next(i for i, line in enumerate(lines) if "高三四字格（2）" in line)
    starts = []
    for i in range(start, len(lines)):
        m = re.match(r"^(\d+)\.\s*(.+)", lines[i])
        if m and int(m.group(1)) == len(starts) + 1:
            starts.append((i, int(m.group(1)), m.group(2).strip()))
    records = []
    for k, (i, no, title) in enumerate(starts):
        nxt = starts[k + 1][0] if k + 1 < len(starts) else len(lines)
        raw_lines = []
        for raw in lines[i + 1 : nxt]:
            line = raw.strip()
            if not line or any(x in line for x in NOISE):
                continue
            raw_lines.append(line)
        zh_lines = []
        en_lines = []
        for line in raw_lines:
            ascii_letters = len(re.findall(r"[A-Za-z]", line))
            cjk = len(CJK.findall(line))
            is_en = (ascii_letters >= 16 and ascii_letters > cjk * 1.5) or (
                cjk == 0 and (line.count("_") >= 3 or re.fullmatch(r"[A-Za-z0-9 ,.;:'\"()/?…—–\-]+", line) is not None)
            )
            (en_lines if is_en else zh_lines).append(line)
        zh_raw = clean_zh(" ".join(zh_lines))
        cues = []
        for m in re.finditer(r"[（(]([^（）()]*(?:动词|名词|形容词|副词|介词|短语)?[：:][^（）()]*)[）)]", zh_raw):
            cues.append(m.group(1).strip())
        prompt = zh_raw
        for cue in cues:
            prompt = prompt.replace(f"（{cue}）", "").replace(f"({cue})", "")
        en = re.sub(r"\s+", " ", " ".join(en_lines)).strip()
        en = re.sub(r"_{3,}", PLACEHOLDER, en)
        en = en.replace("  ", " ")
        prompt = re.sub(r"^(?:中文|英文|英\s*文|中\s*文)\s*[:：]\s*", "", prompt)
        en = re.sub(r"^(?:中文|英文|英\s*文|中\s*文)\s*[:：]\s*", "", en)
        records.append(
            {
                "no": no,
                "title": clean_zh(title),
                "promptZh": clean_zh(prompt),
                "cues": cues,
                "stemEn": en,
                "rawZh": zh_raw,
                "answersRaw": "",
            }
        )
    answers = parse_answers((TEXT / "1128_answers.txt").read_text(encoding="utf-8"))
    for r in records:
        r["answersRaw"] = answers.get(r["no"], "")
    report = {
        "items": len(records),
        "answers": len(answers),
        "missingAnswers": [r["no"] for r in records if not r["answersRaw"]],
        "noEnglishStem": [r["no"] for r in records if not r["stemEn"]],
        "noPlaceholder": [r["no"] for r in records if PLACEHOLDER not in r["stemEn"]],
        "cuesMissing": [r["no"] for r in records if not r["cues"]],
    }
    (OUT / "fourchar_1128.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "1128_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    for r in records[:3] + records[13:15] + records[-2:]:
        print(r["no"], r["title"], r["cues"], "|", r["promptZh"][:76], "|", r["stemEn"][:120], "=>", r["answersRaw"])


if __name__ == "__main__":
    main()
