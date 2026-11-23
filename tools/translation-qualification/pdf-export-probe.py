"""Reopen both synthetic complex-PDF output forms and check page identity."""

import argparse
import json
from pathlib import Path
from uuid import uuid4

import pymupdf


NATIVE = {
    "Native section": "原生文本",
    "Left column starts here.": "左栏从这里开始。",
    "Record 17 stays unchanged.": "第17条记录保持原样。",
    "Left column ends here.": "左栏到这里结束。",
    "Right column follows the left.": "右栏接在左栏之后。",
    "No samples were discarded.": "没有丢弃任何样本。",
    "Right column ends here.": "右栏到这里结束。",
    "Item": "项目", "Count": "数量", "Note": "备注",
    "Quartz": "石英", "Keep": "保留", "Mica": "云母", "Do not discard": "不要丢弃",
}
RASTER = {
    "SCANNED-ONLY HEADER": "扫描页标题",
    "HYBRID RASTER INSET": "混合页扫描区",
    "Do not add 17 records.": "不要添加17条记录。",
}
ACTUAL_EXPECTED = [
    [*NATIVE.values(), "E = mc²", "2", "3"],
    [RASTER["SCANNED-ONLY HEADER"], RASTER["Do not add 17 records."]],
    ["混合页可选文本。", RASTER["HYBRID RASTER INSET"], RASTER["Do not add 17 records."]],
]


def native_blocks(page, translations):
    selected = []
    for source, target in translations.items():
        positions = page.search_for(source)
        if len(positions) != 1:
            raise ValueError(f"Fixture source does not match one position: {source}")
        selected.append((positions[0], target))
    return selected


def image_blocks(page, recognized):
    positions = []
    for row in recognized["rows"]:
        target = RASTER.get(row["text"])
        if target is None:
            continue  # The native layer covers the one overlapping hybrid-page line.
        x, y = zip(*row["quad"])
        sx, sy = page.rect.width / recognized["width"], page.rect.height / recognized["height"]
        positions.append((pymupdf.Rect(min(x) * sx, min(y) * sy, max(x) * sx, max(y) * sy), target))
    if len(positions) != 2:
        raise ValueError("Fixture raster coverage mismatch")
    return positions


def project_text(page, blocks, embedded_font):
    snapshot = [(pymupdf.Rect(box.x0, box.y0, box.x1, box.y1), text) for box, text in blocks]
    for box, _ in snapshot:
        page.add_redact_annot(box, fill=(1, 1, 1), cross_out=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_PIXELS, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
    face = "FixtureCJK"
    page.insert_font(fontname=face, fontbuffer=embedded_font.buffer)
    for box, text in snapshot:
        size = min(14, (box.width - 2) / max(1, len(text)), box.height * 0.72)
        if size < 7:
            raise ValueError("Fixture text would not be readable")
        page.insert_text((box.x0 + 1, box.y1 - box.height * 0.12), text, fontname=face, fontsize=size)
    return len(snapshot)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--font", type=Path, default=Path("C:/Windows/Fonts/msyh.ttc"))
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2] / "log" / "translation-integration-20261107"
    folder = args.fixture.resolve(strict=True)
    if folder.parent != root or not folder.name.startswith("pdf-fixtures-"):
        parser.error("仅允许受控合成夹具")
    output = folder / f"export-probe-{uuid4().hex}"
    output.mkdir(exist_ok=False)
    oracle = json.loads((folder / "rapidocr-local-v5.json").read_text(encoding="utf-8"))
    ocr = {sample["name"]: sample for sample in oracle["fixtures"]}
    face = pymupdf.Font(fontfile=str(args.font))
    source = folder / "mixed.pdf"
    translated_file = output / "translated.pdf"
    bilingual_file = output / "bilingual.pdf"
    with pymupdf.open(source) as translated:
        blocks = [
            native_blocks(translated[0], NATIVE),
            image_blocks(translated[1], ocr["page-2.png"]),
            native_blocks(translated[2], {"Hybrid page selectable text.": "混合页可选文本。"}) + image_blocks(translated[2], ocr["page-3.png"]),
        ]
        counts = [project_text(translated[index], rows, face) for index, rows in enumerate(blocks)]
        translated.subset_fonts()
        translated.save(translated_file, garbage=4, deflate=True)
    with pymupdf.open(source) as source_doc, pymupdf.open(translated_file) as translated, pymupdf.open() as bilingual:
        for page in range(len(source_doc)):
            bilingual.insert_pdf(source_doc, from_page=page, to_page=page)
            bilingual.insert_pdf(translated, from_page=page, to_page=page)
        bilingual.save(bilingual_file, garbage=4, deflate=True)
    with pymupdf.open(source) as original, pymupdf.open(translated_file) as translated, pymupdf.open(bilingual_file) as bilingual:
        if len(translated) != len(original) or len(bilingual) != 2 * len(original):
            raise ValueError("Fixture page count mismatch")
        for page, required in enumerate(ACTUAL_EXPECTED):
            target_text = translated[page].get_text()
            if any(token not in target_text for token in required):
                raise ValueError("Fixture output did not preserve all target tokens")
            if original[page].get_pixmap().samples != bilingual[2 * page].get_pixmap().samples:
                raise ValueError("Original page changed in the bilingual output")
            if translated[page].get_pixmap().samples != bilingual[2 * page + 1].get_pixmap().samples:
                raise ValueError("Translated page changed in the bilingual output")
    (output / "reopen.json").write_text(json.dumps({"translatedPages": 3, "bilingualPages": 6,
                                                    "coveredBlocks": counts, "passed": True}, indent=2) + "\n", encoding="utf-8")
    print(output)


if __name__ == "__main__":
    main()
