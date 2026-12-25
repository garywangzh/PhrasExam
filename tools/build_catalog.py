"""Build the application catalog from reviewed source extracts."""

from __future__ import annotations

import json
import re
from collections import Counter, OrderedDict, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
PARSED = DATA / "source"


def read(name):
    return json.loads((PARSED / name).read_text(encoding="utf-8"))


def read_data(name):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


def tidy_en(text: str) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"^[^A-Za-z/]+", "", s)
    s = re.sub(r"\.{2,}", "…", s)
    s = re.sub(r"\s*…\s*\.", "…", s)
    s = re.sub(r"\s+\.$", "", s)
    s = re.sub(r"\s+([,.;:!?])", r"\1", s)
    s = re.sub(r"([,;])(?=[A-Za-z])", r"\1 ", s)
    return s.strip()


def tidy_zh(text: str) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"\.{2,}", "…", s)
    s = s.replace(";", "；")
    s = re.sub(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", "", s)
    s = re.sub(r"\s+([，。；：？！、）])", r"\1", s)
    s = re.sub(r"([（])\s+", r"\1", s)
    s = s.strip(" -—")
    return s


def tidy_example(text: str) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"\s+[-—]\s*$", "", s)
    s = re.sub(r"\s+\d\s*$", "", s)
    s = re.sub(r"\s+([,.;:?!])", r"\1", s)
    s = re.sub(r"([,;])(?=[A-Za-z])", r"\1 ", s)
    s = re.sub(r"([.!?])(?=[A-Z])", r"\1 ", s)
    return s.strip()


def norm_key(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(text).lower())


def split_outside(text: str, sep: str):
    parts = []
    buf = []
    depth = 0
    for ch in text:
        if ch in "（(":
            depth += 1
        elif ch in "）)":
            depth = max(0, depth - 1)
        if ch == sep and depth == 0:
            parts.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    if "".join(buf).strip():
        parts.append("".join(buf).strip())
    return parts


def fourchar_variants(raw: str):
    raw = raw.strip()
    variants = []
    # Parenthetical alternatives such as "It is proved (或 There is evidence)".
    m = re.search(r"\s*[（(]或\s*([^）)]+)[）)]", raw)
    if m:
        base = (raw[: m.start()] + raw[m.end() :]).strip()
        alt = m.group(1).strip()
        if base:
            variants.append(base)
        variants.append(alt)
    else:
        variants.append(raw)
    # A single blank with " / " alternatives, e.g. "remain fresh / stay fresh".
    if len(variants) == 1 and " / " in raw and ";" not in raw and "；" not in raw:
        slash = [x.strip() for x in raw.split(" / ") if x.strip()]
        if len(slash) > 1:
            variants = slash
    # De-duplicate, preserve order.
    return list(dict.fromkeys(x.strip() for x in variants if x.strip()))


SOURCES = {
    "prep": {"label": "Prepositions", "detail": "Numbered entries 390–1744 as supplied"},
    "chunks": {"label": "A–N / O–Z collocations", "detail": "Scanned tables, OCR-reviewed; page references retained"},
    "fourchar1121": {"label": "1121 · Set phrases", "detail": "56 four-character translation items with answers"},
    "fourchar1128": {"label": "1128 · Set phrases II", "detail": "55 items with answers"},
    "translation": {"label": "Translation · Sentences", "detail": "89 items: tense, inversion, it, clauses, non-finites and phrases"},
    "choice": {"label": "Editorial contrast set", "detail": "Editorial contrast sets built around the supplied vocabulary"},
    "editorial-call": {"label": "Editorial supplement · call family", "detail": "Clearly marked additions: common call phrasal verbs that are not in the supplied PDF"},
}

PREP_RE = re.compile(
    r"\b(in|on|at|by|for|with|from|to|of|against|about|as|into|through|over|under|without|upon|between|among|beyond|toward|towards|despite|during|behind|off|out|up|down|within|since|until|till|throughout|besides|except|regarding|concerning)\b",
    re.I,
)

TRANSLATION_SECTION = {
    "时态": "Tense",
    "倒装": "Inversion",
    "it 的用法": "The uses of it",
    "名词性从句": "Noun clauses",
    "状语从句": "Adverbial clauses",
    "非谓语": "Non-finites",
}


def make_card(**kwargs):
    card = {
        "id": kwargs["id"],
        "type": kwargs["type"],
        "source": kwargs["source"],
        "prompt": kwargs["prompt"],
        "hint": kwargs.get("hint", ""),
        "contextZh": kwargs.get("contextZh", ""),
        "stem": kwargs.get("stem", ""),
        "promptExtra": kwargs.get("promptExtra", ""),
        "answers": kwargs.get("answers") or [kwargs["answer"]],
        "answer": (kwargs.get("answers") or [kwargs["answer"]])[0],
        "variants": kwargs.get("variants", []),
        "example": kwargs.get("example", ""),
        "note": kwargs.get("note", ""),
        "tags": kwargs.get("tags", []),
        "difficulty": kwargs.get("difficulty", 2),
        "core": False,
        "coreRank": 9999,
        "sourceRef": kwargs.get("sourceRef", ""),
        "originIds": kwargs.get("originIds", []),
    }
    return card


def build_prep():
    cards = []
    for r in read("prepositions.json"):
        meaning = r["cn"]
        note = ""
        if "辨析：" in meaning:
            meaning, extra = meaning.split("辨析：", 1)
            note = "Contrast: " + extra.strip()
        meaning = tidy_zh(meaning)
        answer = tidy_en(r["en"])
        cards.append(
            make_card(
                id=f"PREP-{r['no']:04d}",
                type="prep",
                source="prep",
                prompt=meaning,
                answer=answer,
                note=note,
                tags=["preposition", "collocation"],
                difficulty=2,
                sourceRef=f"Prepositions #{r['no']}",
            )
        )
    return cards


def build_chunks():
    raw = read("chunks_ocr.json")
    merged = OrderedDict()
    dup_count = 0
    for r in raw:
        en = tidy_en(r["en"])
        zh = tidy_zh(r["zh"])
        ex = tidy_example(r["example"])
        if not en or not zh or not ex:
            continue
        if re.fullmatch(r"[A-Z—–\-\s]+", en):
            continue
        key = (norm_key(en), re.sub(r"[^\u4e00-\u9fffA-Za-z0-9]+", "", zh))
        ref = {
            "originalId": r["id"],
            "set": r["set"],
            "page": r["page"],
            "sourceLabel": "A–N" if r["set"] == "an" else "O–Z",
            "confidence": r["confidence"],
        }
        if key in merged:
            prev = merged[key]
            prev["sourceRefs"].append(ref)
            prev["originIds"].append(r["id"])
            if r["confidence"] > prev["confidence"]:
                prev.update(en=en, zh=zh, example=ex, confidence=r["confidence"])
            dup_count += 1
            continue
        merged[key] = {"en": en, "zh": zh, "example": ex, "confidence": r["confidence"], "sourceRefs": [ref], "originIds": [r["id"]]}
    cards = []
    for i, r in enumerate(merged.values(), 1):
        tags = ["collocation"]
        if PREP_RE.search(r["en"]):
            tags.insert(0, "preposition")
        refs = r["sourceRefs"]
        pages = "、".join(dict.fromkeys(f"{x['sourceLabel']} p.{x['page']:02d}" for x in refs))
        cards.append(
            make_card(
                id=f"CHUNK-{i:04d}",
                type="chunk",
                source="chunks",
                prompt=r["zh"],
                answer=r["en"],
                example=r["example"],
                note="OCR-reviewed from the scanned table. If a punctuation mark or spelling looks doubtful, trust the source page." if r["confidence"] < 0.85 else "",
                tags=tags,
                difficulty=2 if r["confidence"] >= 0.85 else 3,
                sourceRef=pages,
                originIds=r["originIds"],
            )
        )
    return cards, dup_count


def build_fourchar():
    cards = []
    raw_groups = []
    reverse = {("1121", 18), ("1128", 13)}
    for version, filename in (("1121", "fourchar_1121.json"), ("1128", "fourchar_1128.json")):
        recs = read(filename)
        guide_items = []
        for r in recs:
            raw = r["answersRaw"].strip()
            guide_items.append(
                {
                    "no": r["no"],
                    "title": r["title"],
                    "prompt": r["promptZh"],
                    "cues": r["cues"],
                    "stem": r["stemEn"],
                    "answer": raw,
                }
            )
            title_parts = [x.strip() for x in re.split(r"\s*/\s*", r["title"]) if x.strip()]
            answer_parts = [x.strip() for x in raw.split(";") if x.strip()]
            align = len(title_parts) > 1 and len(title_parts) == len(answer_parts)
            if align:
                if (version, r["no"]) in reverse:
                    answer_parts = list(reversed(answer_parts))
                cue_raw = " / ".join(r["cues"]) if r["cues"] else ""
                cue_parts = [x.strip() for x in cue_raw.split("/") if x.strip()] if cue_raw else []
                if (version, r["no"]) in reverse and len(cue_parts) == len(title_parts):
                    cue_parts = list(reversed(cue_parts))
                for k, (title_part, answer_part) in enumerate(zip(title_parts, answer_parts), 1):
                    answer_clean = answer_part.strip()
                    hint = ""
                    if cue_parts and len(cue_parts) == len(title_parts):
                        hint = cue_parts[k - 1]
                    if version == "1121" and r["no"] == 18:
                        hint = "journey" if k == 1 else "twists"
                    cards.append(
                        make_card(
                            id=f"FC{version}-{r['no']:03d}-{k}",
                            type="fourchar",
                            source=f"fourchar{version}",
                            prompt=title_part,
                            hint=f"Cue: {hint}" if hint else "",
                            contextZh=r["promptZh"],
                            answers=fourchar_variants(answer_clean),
                            note=f"The original has several blanks; this card practises one part. Full answer: {raw}",
                            tags=["fourchar", "translation"],
                            difficulty=3,
                            sourceRef=f"{version} · Set phrases #{r['no']} · blank {k}",
                        )
                    )
                continue
            ans_parts = fourchar_variants(raw)
            example = ""
            if r["stemEn"].count("______") == 1 and ans_parts:
                example = r["stemEn"].replace("______", ans_parts[0])
            cards.append(
                make_card(
                    id=f"FC{version}-{r['no']:03d}",
                    type="fourchar",
                    source=f"fourchar{version}",
                    prompt=r["title"],
                    hint="Cue: " + "; ".join(r["cues"]) if r["cues"] else "",
                    contextZh=r["promptZh"],
                    stem=r["stemEn"],
                    answers=ans_parts,
                    example=example,
                    note="Based on the source gaps and answer key. For several blanks, write the fragments in order, separated by semicolons." if len(answer_parts) > 1 else "",
                    tags=["fourchar", "translation"],
                    difficulty=3,
                    sourceRef=f"{version} · Set phrases #{r['no']}",
                )
            )
        raw_groups.append(
            {
                "id": f"fourchar{version}",
                "title": "1121 · Four-character phrases" if version == "1121" else "1128 · Four-character phrases II",
                "desc": "56 items with cues, Chinese context and answers" if version == "1121" else "55 items with cues, Chinese context and answers",
                "items": guide_items,
            }
        )
    return cards, raw_groups


def build_translation():
    recs = read("translation_drills.json")
    corrections = read_data("translation_corrections.json")
    cards = []
    section_tags = {
        "时态": ["tense", "syntax"],
        "倒装": ["syntax"],
        "it 的用法": ["syntax"],
        "名词性从句": ["syntax"],
        "状语从句": ["syntax"],
        "非谓语": ["syntax"],
    }
    for r in recs:
        c = corrections.get(r["id"], {})
        prompt = c.get("prompt", r["prompt"])
        answer = c.get("answer", r["answer"])
        answer = re.sub(r"\s+", " ", answer).strip()
        prompt = re.sub(r"\s+", " ", prompt).strip()
        corrected = bool(c)
        note = c.get("note", "")
        if not note and corrected:
            note = "The source answer contained an obvious slip. It has been corrected against the Chinese sentence."
        if not note and "\n" in r.get("raw", "") and len(r["raw"]) > len(answer) + 20:
            note = r["raw"]
        tags = ["translation"] + section_tags.get(r["section"], ["syntax"])
        cards.append(
            make_card(
                id=r["id"],
                type="translation",
                source="translation",
                prompt=prompt,
                hint=("Cue: " + "; ".join(r["cues"])) if r["cues"] else "",
                answer=answer,
                note=note,
                tags=list(dict.fromkeys(tags)),
                difficulty=3 if len(answer) > 95 else 2,
                sourceRef=f"Translation · Sentences · {TRANSLATION_SECTION.get(r['section'], r['section'])} #{r['no']}",
            )
        )
    return cards


def build_choice(clusters):
    cards = []
    out_clusters = []
    by_word = {}
    for cluster in clusters:
        practice = []
        for i, cand in enumerate(cluster["candidates"], 1):
            cid = f"CHOICE-{cluster['id']}-{i:02d}"
            note = f"{cand['nuance']}\nPattern: {cand['pattern']}\nWatch: {cand['caution']}"
            card = make_card(
                id=cid,
                type="choice",
                source="choice",
                prompt=cand["gloss"],
                hint="Some candidates overlap; compare the nuance after answering.",
                answer=cand["word"],
                example=cand["example"],
                note=note,
                tags=["word-choice", "collocation"] + (["preposition"] if PREP_RE.search(cand["word"]) else []),
                difficulty=3,
                sourceRef=f"Precision choice · {cluster['title']}",
            )
            # "Decisive/critical to success" is a genuine overlap. Accept
            # critical alongside the precision target crucial and show why.
            if cid == "CHOICE-important-03":
                card["answers"] = ["crucial", "critical"]
            card["setTitle"] = cluster["title"]
            cards.append(card)
            practice.append(cid)
            by_word[(cluster["id"], cand["word"])] = cid
        c2 = dict(cluster)
        c2["practiceIds"] = practice
        out_clusters.append(c2)
    return cards, out_clusters, by_word


def build_call_supplement():
    """High-frequency call phrases absent from the supplied excerpt (begins at 390).

    These are explicitly editorial additions, never presented as source rows.
    """
    rows = [
        ("CALL-IN", "请来；召来（医生、专家、警察等）", "call in", "The school called in a security expert after the break-in.", "call in sb / call sb in；也可表示顺路拜访：call in on sb。"),
        ("CALL-ON", "号召；呼吁（某人做某事）；拜访（某人）", "call on", "The mayor called on residents to save water.", "call on sb to do sth；call on / upon sb 也可表示“拜访某人”。"),
        ("CALL-FOR", "需要（某种行动）；公开要求", "call for", "The situation calls for immediate action.", "后常接事物或行动：call for sth；也可说 call for sb to do sth。"),
        ("CALL-OFF", "取消（活动、计划等）", "call off", "The match was called off because of heavy rain.", "call off sth / call sth off；代词放中间：call it off。"),
        ("CALL-UP", "使回想起；给……打电话；征召", "call up", "The old photograph called up memories of my childhood.", "call up memories；call sb up 是“给某人打电话”。"),
        ("CALL-BACK", "回电话；叫某人回来", "call back", "I'll call you back this afternoon.", "call sb back；代词放中间。"),
        ("CALL-AT", "（列车等）停靠；到（某地）拜访", "call at", "The train calls at several small stations.", "call at + 地点；call on + 人。"),
        ("CALL-BY", "顺路拜访", "call by", "I'll call by your office after lunch.", "call by + 地点 / call by to do sth。"),
        ("CALL-OUT", "大声呼喊；叫来（救援人员等）", "call out", "She called out for help when she saw the smoke.", "call out for help；call sb/sth out 也可表示“叫某人/某物出来”。"),
    ]
    cards = []
    for slug, meaning, en, example, note in rows:
        cards.append(
            make_card(
                id="EXTRA-" + slug,
                type="chunk",
                source="editorial-call",
                prompt=meaning,
                answer=en,
                example=example,
                note=note,
                tags=["collocation", "phrasal-verb", "editorial"],
                difficulty=2,
                sourceRef="Editorial supplement · call family (not in supplied PDF)",
            )
        )
    return cards


def tag_slice(cards, tag):
    return [c["id"] for c in cards if tag in c.get("tags", [])]


def main():
    report = {}
    clusters_raw = read_data("clusters.json")
    quicklookup = read("quicklookup_1205.json")
    for item in quicklookup:
        item["level"] = {"中等": "Medium", "较易": "Easy"}.get(item["level"], item["level"])
    prep_cards = build_prep()
    chunk_cards, chunk_dups = build_chunks()
    four_cards, four_groups = build_fourchar()
    trans_cards = build_translation()
    choice_cards, clusters, choice_by_word = build_choice(clusters_raw)
    call_supplement = build_call_supplement()
    all_cards = prep_cards + chunk_cards + four_cards + trans_cards + choice_cards + call_supplement

    # Resolve original-source IDs after cross-file de-duplication.
    by_origin = {}
    for c in chunk_cards:
        for oid in c["originIds"]:
            by_origin[oid] = c["id"]
    by_id = {c["id"]: c for c in all_cards}

    prep_core = [392, 437, 441, 451, 509, 522, 647, 675, 802, 846, 927, 935, 1015, 1069, 1087, 1199, 1222, 1231, 1252, 1268, 1275, 1298, 1303, 1327, 1328, 1409, 1512, 1514, 1575, 1594, 1627]
    chunk_core_origin = [
        "CHUNK-AN-0025", "CHUNK-AN-0029", "CHUNK-AN-0030", "CHUNK-AN-0039", "CHUNK-AN-0058", "CHUNK-AN-0060",
        "CHUNK-AN-0094", "CHUNK-AN-0111", "CHUNK-AN-0118", "CHUNK-AN-0133", "CHUNK-AN-0153", "CHUNK-AN-0168",
        "CHUNK-AN-0203", "CHUNK-AN-0228", "CHUNK-AN-0229", "CHUNK-AN-0261", "CHUNK-AN-0280", "CHUNK-AN-0304",
        "CHUNK-AN-0363", "CHUNK-AN-0370", "CHUNK-AN-0379", "CHUNK-AN-0413", "CHUNK-AN-0435", "CHUNK-AN-0446",
        "CHUNK-AN-0457", "CHUNK-OZ-0108", "CHUNK-OZ-0147", "CHUNK-OZ-0187", "CHUNK-OZ-0193", "CHUNK-OZ-0294",
    ]
    four_core = (
        [f"FC1121-{n:03d}" for n in (10, 11, 16, 23, 39, 40, 41, 44)]
        + [f"FC1128-{n:03d}" for n in (3, 15, 19, 21, 23, 25, 30, 32)]
    )
    trans_core = [
        "TR-001", "TR-005", "TR-007", "TR-011", "TR-013", "TR-014",
        "TR-016", "TR-017", "TR-019", "TR-020", "TR-021",
        "TR-022", "TR-026", "TR-034", "TR-036", "TR-038", "TR-044", "TR-045",
        "TR-049", "TR-054", "TR-058", "TR-061",
        "TR-062", "TR-065", "TR-066", "TR-069",
        "TR-070", "TR-074", "TR-077", "TR-083", "TR-085", "TR-089",
    ]
    choice_core_words = [
        ("attribution", "be attributed to"), ("increase-improve", "enhance"), ("prevent", "hinder"),
        ("important", "crucial"), ("evidence", "suggest"), ("solve", "cope with"),
        ("participate", "participate in"), ("provide", "provide"), ("spend-devote", "devote"),
        ("protect", "preserve"), ("promote-facilitate", "facilitate"), ("fit", "adapt to"),
        ("focus", "attach importance to"), ("growing", "increasingly"), ("affect", "affect"),
        ("argue", "maintain"),
    ]
    core_ids = [f"PREP-{n:04d}" for n in prep_core]
    core_ids += [by_origin[x] for x in chunk_core_origin if x in by_origin]
    core_ids += four_core
    core_ids += trans_core
    core_ids += [choice_by_word[x] for x in choice_core_words]
    # Preserve order, discard any unknown selection, assign balanced ranks.
    core_ids = [x for x in dict.fromkeys(core_ids) if x in by_id]
    buckets = defaultdict(list)
    for cid in core_ids:
        buckets[by_id[cid]["type"]].append(cid)
    ordered = []
    order_types = ["prep", "chunk", "choice", "translation", "fourchar"]
    while any(buckets.values()):
        for t in order_types:
            if buckets[t]:
                ordered.append(buckets[t].pop(0))
    for rank, cid in enumerate(ordered, 1):
        by_id[cid]["core"] = True
        by_id[cid]["coreRank"] = rank

    # A short, fixed diagnostic set: production-heavy and spread over error types.
    diagnostic = [
        choice_by_word[("important", "crucial")],
        choice_by_word[("evidence", "suggest")],
        "PREP-0441", "PREP-1303",
        by_origin.get("CHUNK-AN-0025"), by_origin.get("CHUNK-AN-0203"), by_origin.get("CHUNK-AN-0363"),
        "FC1121-011", "FC1128-023",
        "TR-007", "TR-065", "TR-089",
    ]
    diagnostic = [x for x in diagnostic if x in by_id]

    # Lookup-only material: polysemy and word-quick-lookup.
    lookup = []
    for g in read("polysemy_1121.json"):
        for it in g["items"]:
            lookup.append(
                {
                    "id": f"LOOKUP-1121-{g['name']}-{it['no']:02d}",
                    "title": f"{it['word']} {it['pos']}",
                    "subtitle": "；".join(it["senses"]),
                    "body": (it.get("examplesRaw") or "") + "\n" + "；".join(it["senses"]),
                    "tags": ["polysemy", "lookup"],
                    "source": "1121 supplement · Polysemy",
                }
            )
    for it in quicklookup:
        lookup.append(
            {
                "id": it["id"],
                "title": f"{it['word']} {it['pos']}",
                "subtitle": "；".join(it["senses"]),
                "body": "；".join(it["senses"]),
                "tags": ["polysemy", "lookup", "quicklookup"],
                "source": f"1205 Quick Lookup · {it['level']}",
            }
        )

    # Curated thematic recitation tables.
    def ids(predicate, sort=True):
        xs = [c["id"] for c in all_cards if predicate(c)]
        if sort:
            xs.sort(key=lambda x: (0 if by_id[x]["core"] else 1, by_id[x].get("coreRank", 9999), x))
        return xs

    syllabi = [
        {
            "id": "tense-adverb",
            "title": "Tense & time adverbials",
            "desc": "Tense, before / by the time / the moment / Hardly…when and other high-frequency translation patterns",
            "cardIds": [c["id"] for c in trans_cards if c["id"] in trans_core and any(x in [r["section"] for r in read("translation_drills.json") if r["id"] == c["id"]] for x in ("时态", "状语从句"))],
        },
        {
            "id": "inversion-it",
            "title": "Inversion, emphasis & it",
            "desc": "Under no circumstances, Not only, So…that, It is…that, formal subject and object",
            "cardIds": [c["id"] for c in trans_cards if c["id"] in trans_core and any(r["section"] in ("倒装", "it 的用法") for r in read("translation_drills.json") if r["id"] == c["id"])],
        },
        {
            "id": "clauses-nonfinite",
            "title": "Clauses & non-finites",
            "desc": "Noun clauses, adverbial clauses, non-finites and logical subjects — full-sentence work",
            "cardIds": [c["id"] for c in trans_cards if c["id"] in trans_core and any(r["section"] in ("名词性从句", "非谓语") for r in read("translation_drills.json") if r["id"] == c["id"])],
        },
        {"id": "core-prep", "title": "High-frequency prepositions · Core", "desc": "Notice whether a preposition takes a noun or -ing, then separate look-alike patterns", "cardIds": ids(lambda c: c["core"] and c["type"] == "prep")},
        {"id": "core-chunks", "title": "Verb & adjective collocations · Core", "desc": "Ready-made chunks for writing and translation", "cardIds": ids(lambda c: c["core"] and c["type"] == "chunk")},
        {"id": "core-fourchar", "title": "Set phrases for writing · Core", "desc": "Transferable phrases chosen from both four-character handouts, with their original context", "cardIds": ids(lambda c: c["core"] and c["type"] == "fourchar")},
        {"id": "choice-all", "title": "Precision choice · 21 contrast sets", "desc": "Choose by object, strength, collocation and syntax — not by synonym alone", "cardIds": ids(lambda c: c["type"] == "choice")},
        {"id": "core-all", "title": "14-day core · All", "desc": "All core items in one place. Day to day, let Today schedule them for you", "cardIds": ordered},
    ]
    # Remove empty topics defensively.
    syllabi = [x for x in syllabi if x["cardIds"]]

    # Life vocabulary is optional until the OCR pass exists.
    life_path = PARSED / "life_groups.json"
    life = read("life_groups.json") if life_path.exists() else []
    if life:
        for g in life:
            for w in g.get("items", []):
                lookup.append(
                    {
                        "id": "LIFE-" + w["en"].lower().replace(" ", "-"),
                        "title": w["en"],
                        "subtitle": w.get("zh", ""),
                        "body": f"{g['title']} · {w.get('zh', '')}",
                        "tags": ["life", "lookup"],
                        "source": "Everyday vocabulary",
                    }
                )

    tabs = [
        {"id": "clusters", "label": "Precision"},
        {"id": "topics", "label": "Topic sheets"},
        {"id": "patterns", "label": "Patterns"},
        {"id": "fourchar", "label": "Set phrases"},
        {"id": "polysemy", "label": "Polysemy"},
        {"id": "phrases", "label": "Phrase notes"},
    ]
    if life:
        tabs.append({"id": "life", "label": "Everyday words"})

    catalog = {
        "meta": {
            "name": "PhrasExam",
            "version": "1.4.0",
            "builtAt": "2026-12-25",
            "note": "The public repository contains reviewed study data only. Progress lives in each browser profile’s IndexedDB.",
        },
        "sources": SOURCES,
        "cards": all_cards,
        "diagnosticIds": diagnostic,
        "guides": {
            "tabs": tabs,
            "clusters": clusters,
            "syllabi": syllabi,
            "patterns": read("patterns.json"),
            "fourchar": four_groups,
            "translationNotes": read("translation_notes.json"),
            "polysemy1121": read("polysemy_1121.json"),
            "quicklookup": quicklookup,
            "life": life,
        },
        "lookup": lookup,
    }
    report = {
        "cards": len(all_cards),
        "byType": dict(Counter(c["type"] for c in all_cards)),
        "bySource": dict(Counter(c["source"] for c in all_cards)),
        "core": len(core_ids),
        "coreByType": dict(Counter(by_id[x]["type"] for x in core_ids)),
        "diagnostic": len(diagnostic),
        "chunkRowsAfterDedup": len(chunk_cards),
        "chunkDuplicatesMerged": chunk_dups,
        "lookup": len(lookup),
        "clusters": len(clusters),
        "candidateCount": sum(len(x["candidates"]) for x in clusters),
        "patterns": len(catalog["guides"]["patterns"]),
        "translationNotes": len(catalog["guides"]["translationNotes"]),
        "syllabi": [(x["title"], len(x["cardIds"])) for x in syllabi],
        "lifeGroups": len(life),
        "lifeWords": sum(len(g["items"]) for g in life),
        "missingCoreIds": [x for x in core_ids if x not in by_id],
    }
    (DATA / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (DATA / "stats.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
