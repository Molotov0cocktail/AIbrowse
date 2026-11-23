"""Bounded offline OCR qualification using a preinstalled RapidOCR runtime."""

import argparse
import hashlib
import importlib.metadata
import inspect
import json
from pathlib import Path
import socket
import time
import unicodedata

from PIL import Image
from rapidocr_onnxruntime import RapidOCR


def normalized(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKC", value).casefold()
                   if not c.isspace() and not unicodedata.category(c).startswith("P"))


def edits(source: str, observed: str) -> int:
    previous = list(range(len(observed) + 1))
    for i, original in enumerate(source, 1):
        current = [i]
        for j, found in enumerate(observed, 1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j-1] + (original != found)))
        previous = current
    return previous[-1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--ppocr-v5", type=Path, help="Optional read-only directory with det.onnx, rec.onnx and dict.txt")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    folder = args.fixture.resolve()
    if folder.parent != root / "log" / "translation-integration-20261107" or not folder.name.startswith("pdf-fixtures-"):
        parser.error("仅允许受控合成夹具")
    output = folder / ("rapidocr-local-v5.json" if args.ppocr_v5 else "rapidocr-local.json")
    model_root = Path(inspect.getfile(RapidOCR)).parent / "models"
    assets = {
        "det_model_path": model_root / "ch_PP-OCRv4_det_infer.onnx",
        "rec_model_path": model_root / "ch_PP-OCRv4_rec_infer.onnx",
        "cls_model_path": model_root / "ch_ppocr_mobile_v2.0_cls_infer.onnx",
    }
    if args.ppocr_v5:
        requested = args.ppocr_v5.resolve(strict=True)
        assets.update(det_model_path=requested / "det.onnx", rec_model_path=requested / "rec.onnx",
                      rec_keys_path=requested / "dict.txt")
    if not all(asset.is_file() and asset.stat().st_size < 25_000_000 for asset in assets.values()):
        raise RuntimeError("本地模型资产不完整")
    network_attempts = 0

    def deny_network(*_args, **_kwargs):
        nonlocal network_attempts
        network_attempts += 1
        raise OSError("离线资格拒绝联网")

    socket.create_connection = deny_network
    socket.socket.connect = deny_network
    socket.socket.connect_ex = deny_network
    started = time.perf_counter()
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1,
                      **{key: str(path) for key, path in assets.items()})
    startup = time.perf_counter() - started
    cases = {
        "multilingual.png": ["Do not remove sample 17.", "请保留第17份样本。", "檢查第17份樣本。", "午前九時に図書館へ行きます。"],
        "page-2.png": ["SCANNED-ONLY HEADER", "Do not add 17 records."],
        "page-3.png": ["Hybrid page selectable text.", "HYBRID RASTER INSET", "Do not add 17 records."],
    }
    reports = []
    for name, expected in cases.items():
        image = folder / name
        if image.stat().st_size > 3_000_000:
            raise RuntimeError("输入超限")
        with Image.open(image) as decoded:
            width, height = decoded.size
        if width * height > 3_000_000:
            raise RuntimeError("像素超限")
        started = time.perf_counter()
        result, _duration = engine(image.read_bytes())
        rows = [{"text": row[1], "confidence": float(row[2]), "quad": [[float(x), float(y)] for x, y in row[0]]} for row in (result or [])]
        source = normalized("\n".join(expected))
        recognized = normalized("\n".join(row["text"] for row in rows))
        reports.append({"name": name, "width": width, "height": height,
                        "seconds": time.perf_counter() - started, "referenceCharacters": len(source),
                        "edits": edits(source, recognized), "rows": rows,
                        "allBoxesBounded": all(0 <= x <= width and 0 <= y <= height for row in rows for x, y in row["quad"])})
    report = {"packages": {package: importlib.metadata.version(package) for package in ("rapidocr-onnxruntime", "onnxruntime")},
              "assets": {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in assets.values()},
              "startupSeconds": startup, "networkAttempts": network_attempts, "fixtures": reports}
    with output.open("x", encoding="utf-8") as file:
        file.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
