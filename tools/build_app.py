"""Inline the reviewed catalog, CSS and JS into the single deployable HTML."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main():
    catalog = json.loads((ROOT / "data" / "catalog.json").read_text(encoding="utf-8"))
    css = (ROOT / "src" / "app.css").read_text(encoding="utf-8")
    js = (ROOT / "src" / "app.js").read_text(encoding="utf-8")
    shell = (ROOT / "src" / "shell.html").read_text(encoding="utf-8")
    data = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    html = shell.replace("/*__CSS__*/", css).replace("__CATALOG__", data).replace("/*__JS__*/", js)
    target = ROOT / "index.html"
    target.write_text(html, encoding="utf-8", newline="\n")
    print("index.html", len(html.encode("utf-8")), "bytes", "cards", len(catalog["cards"]))


if __name__ == "__main__":
    main()
