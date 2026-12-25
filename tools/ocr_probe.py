import json
import sys
import time
from pathlib import Path


def main():
    image = Path(sys.argv[1])
    output = Path(sys.argv[2])
    from paddleocr import PaddleOCR

    started = time.time()
    ocr = PaddleOCR(
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        enable_mkldnn=False,
        text_detection_model_name="PP-OCRv5_mobile_det",
        text_recognition_model_name="PP-OCRv5_mobile_rec",
        lang="ch",
    )
    print("init seconds", round(time.time() - started, 1), flush=True)
    started = time.time()
    results = list(ocr.predict(str(image)))
    print("predictions", len(results), "seconds", round(time.time() - started, 1))
    payload = []
    for result in results:
        data = result.json
        if callable(data):
            data = data()
        payload.append(data)
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    if results:
        obj = results[0]
        print("keys", sorted(obj.keys())[:40])
        texts = obj.get("rec_texts", [])
        print("lines", len(texts), "first", texts[:6])


if __name__ == "__main__":
    main()
