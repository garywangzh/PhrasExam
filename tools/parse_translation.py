from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "_work" / "text" / "translation_answers.txt"
OUT = ROOT / "_work" / "parsed"
OUT.mkdir(parents=True, exist_ok=True)

SECTIONS = ["时态", "倒装", "it 的用法", "名词性从句", "状语从句", "非谓语", "短语"]
CJK = re.compile(r"[\u3400-\u9fff]")


def clean_control(text: str) -> str:
    return "".join(ch for ch in text if ch in "\t\n\r" or 32 <= ord(ch) < 127 or ord(ch) >= 160).strip()


def split_heading(index: int, lines: list[str]):
    groups = []
    for n, name in enumerate(SECTIONS):
        start = next(i for i in range(index, len(lines)) if lines[i].strip() == f"【{name}】")
        end = len(lines)
        if n + 1 < len(SECTIONS):
            end = next(i for i in range(start + 1, len(lines)) if lines[i].strip() == f"【{SECTIONS[n+1]}】")
        groups.append((name, start + 1, end))
        index = end
    return groups


def split_prompt(raw: str):
    raw = re.sub(r"\s+", " ", raw).strip()
    raw = re.sub(r"^[（(]\d+[）)]\s*", "", raw)
    cues = []
    # Cue hints are English parenthetical material at the end of the Chinese line.
    while True:
        m = re.search(r"[（(]([^（）()]*)[）)]\s*$", raw)
        if not m or CJK.search(m.group(1)) or len(m.group(1)) > 36:
            break
        candidate = m.group(1).strip()
        if not candidate:
            break
        cues.insert(0, candidate)
        raw = raw[: m.start()].rstrip()
    return raw, cues


def solution_from_block(block_lines: list[str]):
    raw = [clean_control(x) for x in block_lines if clean_control(x) and not re.fullmatch(r"\d{1,3}", clean_control(x))]
    answers = []
    started = False
    for line in raw:
        bad = (
            CJK.search(line)
            or bool(re.match(r"^[（(]?[一二三四五六七八九十\d]+[)）、.]", line))
            or bool(re.search(r"[:：]$", line))
            or line.startswith(("【", "＊", "*", "eg.", "e.g.", "例"))
        )
        if not started:
            if not bad:
                started = True
                answers.append(line)
            continue
        if bad:
            break
        answers.append(line)
    # Join hard-wrapped answers. Keep slashes and alternative punctuation intact.
    answer = re.sub(r"\s+", " ", " ".join(answers)).strip()
    return answer, "\n".join(raw)


def parse_numbered(lines: list[str], start: int, end: int, expected_first=1):
    starts = []
    next_no = expected_first
    for i in range(start, end):
        m = re.match(r"^(\d+)[\.、]\s*(.+)", lines[i])
        if m and int(m.group(1)) == next_no:
            starts.append((i, next_no, m.group(2).strip()))
            next_no += 1
    result = []
    for k, (i, no, prompt_raw) in enumerate(starts):
        stop = starts[k + 1][0] if k + 1 < len(starts) else end
        prompt, cues = split_prompt(prompt_raw)
        answer, raw = solution_from_block(lines[i + 1 : stop])
        result.append({"no": no, "prompt": prompt, "cues": cues, "answer": answer, "raw": raw})
    return result


def parse_alternating(lines: list[str], start: int, end: int):
    blocks = []
    current = None
    for i in range(start, end):
        line = clean_control(lines[i])
        if not line or re.fullmatch(r"\d{1,3}", line):
            continue
        is_question = bool(CJK.search(line))
        # All Chinese lines in these two sections are prompts. Some are not numbered.
        if is_question:
            if current and current["answers"]:
                blocks.append(current)
            prompt, cues = split_prompt(line)
            current = {"prompt": prompt, "cues": cues, "answers": []}
        elif current is not None:
            current["answers"].append(line)
    if current and current["answers"]:
        blocks.append(current)
    for no, block in enumerate(blocks, 1):
        block["no"] = no
        block["answer"] = re.sub(r"\s+", " ", " ".join(block.pop("answers"))).strip()
        block["raw"] = block["answer"]
    return blocks


def main():
    lines = RAW.read_text(encoding="utf-8").splitlines()
    groups = split_heading(0, lines)
    drills = []
    notes = []
    for name, start, end in groups:
        if name == "短语":
            starts = []
            for i in range(start, end):
                m = re.match(r"^(\d+)[\.、]\s*(.+)", lines[i])
                if m:
                    starts.append((i, int(m.group(1)), m.group(2).strip()))
            for k, (i, no, title) in enumerate(starts):
                stop = starts[k + 1][0] if k + 1 < len(starts) else end
                raw_lines = []
                for line in lines[i:stop]:
                    line = clean_control(line)
                    if line and not re.fullmatch(r"\d{1,3}", line):
                        raw_lines.append(line.rstrip())
                notes.append({"no": no, "title": title, "raw": "\n".join(raw_lines)})
            continue
        if name in ("名词性从句", "非谓语"):
            blocks = parse_alternating(lines, start, end)
            for b in blocks:
                b["section"] = name
                drills.append(b)
        else:
            blocks = parse_numbered(lines, start, end)
            for b in blocks:
                b["section"] = name
                drills.append(b)
        print(name, "questions", sum(1 for b in drills if b["section"] == name))

    for i, item in enumerate(drills):
        item["id"] = f"TR-{i+1:03d}"
    (OUT / "translation_drills.json").write_text(json.dumps(drills, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "translation_notes.json").write_text(json.dumps(notes, ensure_ascii=False, indent=2), encoding="utf-8")
    print("drills", len(drills), "notes", len(notes))
    for b in drills:
        print(b["id"], b["section"], b["no"], b["prompt"][:44], "=>", b["answer"][:70])
    print("notes", [(n["no"], n["title"][:30]) for n in notes[:8]])


if __name__ == "__main__":
    main()
