"""Fast structural checks for the generated study catalog."""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main():
    catalog = json.loads((ROOT / "data" / "catalog.json").read_text(encoding="utf-8"))
    cards = catalog["cards"]
    ids = [c["id"] for c in cards]
    assert len(ids) == len(set(ids)), "duplicate card IDs"
    by_id = {c["id"]: c for c in cards}
    required = ["id", "type", "source", "prompt", "answer", "answers", "tags", "core", "coreRank"]
    for c in cards:
        for key in required:
            assert key in c, (c.get("id"), key)
        assert c["prompt"].strip(), ("empty prompt", c["id"])
        assert c["answer"].strip(), ("empty answer", c["id"])
        assert all(str(a).strip() for a in c["answers"]), ("empty variant", c["id"])
        assert c["type"] in {"prep", "chunk", "fourchar", "translation", "choice"}
        assert isinstance(c["core"], bool)
    core = [c for c in cards if c["core"]]
    assert len(core) == 125, len(core)
    assert sorted(c["coreRank"] for c in core) == list(range(1, 126))
    assert len(catalog["diagnosticIds"]) == 12
    assert all(i in by_id for i in catalog["diagnosticIds"])
    assert len({by_id[i]["type"] for i in catalog["diagnosticIds"]}) >= 4
    assert len(catalog["guides"]["clusters"]) == 21
    assert all(len(c["candidates"]) >= 5 for c in catalog["guides"]["clusters"])
    assert sum(len(c["candidates"]) for c in catalog["guides"]["clusters"]) == 120
    choice_ids = {c["id"] for c in cards if c["type"] == "choice"}
    cluster_practice = {x for c in catalog["guides"]["clusters"] for x in c.get("practiceIds", [])}
    assert choice_ids == cluster_practice
    assert len(catalog["guides"]["syllabi"]) == 8
    for s in catalog["guides"]["syllabi"]:
        assert s["cardIds"] and all(i in by_id for i in s["cardIds"]), s["title"]
    assert len(catalog["guides"]["patterns"]) == 117
    assert len(catalog["guides"]["translationNotes"]) == 48
    assert len(catalog["guides"]["quicklookup"]) == 215
    assert len(catalog["guides"]["life"]) == 20
    assert sum(len(g["items"]) for g in catalog["guides"]["life"]) == 915
    sources = Counter(c["source"] for c in cards)
    print("OK", json.dumps({"cards": len(cards), "core": len(core), "byType": dict(Counter(c["type"] for c in cards)), "bySource": dict(sources)}, ensure_ascii=False))
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    assert html.count("<script") >= 2 and "__CATALOG__" not in html and "/*__CSS__*/" not in html
    assert "ghp_" not in html and "github_pat_" not in html, "token in HTML!"
    print("HTML OK", len(html.encode("utf-8")), "bytes")


if __name__ == "__main__":
    main()
