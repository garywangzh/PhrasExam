"""OCR scanned handouts in parallel. Results are resumable page JSON files."""

from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import time
from pathlib import Path

os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

_ocr = None
_out_dir = None


def init_worker(out_dir: str, threads: int):
    global _ocr, _out_dir
    _out_dir = Path(out_dir)
    from paddleocr import PaddleOCR

    _ocr = PaddleOCR(
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        enable_mkldnn=False,
        cpu_threads=threads,
        text_detection_model_name="PP-OCRv5_mobile_det",
        text_recognition_model_name="PP-OCRv5_mobile_rec",
        lang="ch",
    )


def run_page(task: tuple[str, str, str]):
    source_set, image_name, out_name = task
    target = _out_dir / f"{out_name}.json"
    if target.exists():
        return out_name, "skip", 0.0
    started = time.time()
    result = list(_ocr.predict(image_name))
    payload = []
    for item in result:
        data = item.json
        if callable(data):
            data = data()
        payload.append(data)
    # Keep only OCR geometry and text; visualization payloads are unnecessary.
    slim = []
    for wrapper in payload:
        obj = wrapper.get("res", wrapper)
        slim.append(
            {
                key: obj.get(key)
                for key in (
                    "input_path",
                    "rec_texts",
                    "rec_scores",
                    "rec_boxes",
                    "rec_polys",
                    "rec_polygons",
                )
                if key in obj
            }
        )
    target.write_text(json.dumps(slim, ensure_ascii=False), encoding="utf-8")
    return out_name, "ok", round(time.time() - started, 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--only", default="")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    out_dir = root / "_work" / "ocr"
    out_dir.mkdir(parents=True, exist_ok=True)
    tasks = []
    for source_set in ("an", "oz", "life"):
        if args.only and source_set not in args.only.split(","):
            continue
        for image in sorted((root / "_work" / "renders" / source_set).glob("*.png")):
            n = image.stem.rsplit("-", 1)[-1]
            tasks.append((source_set, str(image), f"{source_set}_{n}"))
    print(f"pages={len(tasks)} workers={args.workers}", flush=True)
    started = time.time()
    with mp.Pool(args.workers, initializer=init_worker, initargs=(str(out_dir), args.threads)) as pool:
        for i, (name, status, seconds) in enumerate(pool.imap_unordered(run_page, tasks), 1):
            print(f"[{i}/{len(tasks)}] {name} {status} {seconds}s elapsed={round(time.time()-started)}s", flush=True)
    print("done", round(time.time() - started, 1), flush=True)


if __name__ == "__main__":
    mp.freeze_support()
    main()
