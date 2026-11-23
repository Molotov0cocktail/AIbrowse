"""Run the pinned local OCR assessment through data-only stdin and stdout."""

import hashlib
import io
import os
from pathlib import Path
import socket
import sys


MODEL_HASHES = {
    "det.onnx": "8d7522a27e03f4976b412da76905a227bb07fbcfd434e0ae482051bd19f5f9ce",
    "rec.onnx": "89ba7ff3401f752c1ac7cd5647ebfd2eebb60f3d91ee97f7ead71ec37d332acb",
    "dict.txt": "d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b",
}
BYTE_LIMIT = 12 * 1024 * 1024


def deny_network(*_args, **_kwargs):
    raise OSError("OCR assessment is offline")


def main():
    import argparse
    import math
    import json

    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    args = parser.parse_args()
    model = args.model.resolve(strict=True)
    for name, expected in MODEL_HASHES.items():
        source = model / name
        if source.stat().st_size > 25_000_000 or source.is_symlink():
            raise ValueError("model file limit")
        if hashlib.sha256(source.read_bytes()).hexdigest() != expected:
            raise ValueError("model identity")

    png = sys.stdin.buffer.read(BYTE_LIMIT + 1)
    if not 33 <= len(png) <= BYTE_LIMIT or png[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("image limit")
    socket.create_connection = deny_network
    socket.socket.connect = deny_network
    socket.socket.connect_ex = deny_network
    os.environ["OMP_NUM_THREADS"] = "2"
    from PIL import Image
    from rapidocr_onnxruntime import RapidOCR

    with Image.open(io.BytesIO(png), formats=["PNG"]) as frame:
        width, height = frame.size
        if max(width, height) > 4_096 or width * height > 12_000_000:
            raise ValueError("pixel limit")
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1, det_model_path=str(model / "det.onnx"),
                      rec_model_path=str(model / "rec.onnx"), rec_keys_path=str(model / "dict.txt"))
    detected, _duration = engine(png, use_cls=False)
    rows = []
    for quad, source, score in detected or []:
        left = math.floor(min(float(point[0]) for point in quad) * 1000 / width)
        top = math.floor(min(float(point[1]) for point in quad) * 1000 / height)
        right = math.ceil(max(float(point[0]) for point in quad) * 1000 / width)
        bottom = math.ceil(max(float(point[1]) for point in quad) * 1000 / height)
        if not (0 <= left < right <= 1000 and 0 <= top < bottom <= 1000 and
                0 < len(source) <= 2048 and 0 <= float(score) <= 1):
            raise ValueError("result shape")
        rows.append({"x": left, "y": top, "width": right-left, "height": bottom-top,
                     "source": source, "confidence": round(float(score), 4)})
    output = json.dumps({"width": width, "height": height, "rows": rows}, ensure_ascii=False).encode("utf-8")
    if len(rows) > 128 or len(output) > 128_000:
        raise ValueError("result budget")
    sys.stdout.buffer.write(output + b"\n")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.stderr.write("本地OCR运行失败\n")
        sys.exit(1)
