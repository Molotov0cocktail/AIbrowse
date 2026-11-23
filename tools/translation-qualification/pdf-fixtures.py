"""Generate synthetic, page-bound PDF and OCR qualification inputs."""

import argparse
import json
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont
import pymupdf


PAGE_SIZE = (612, 792)


def make_native_page() -> pymupdf.Document:
    doc = pymupdf.open()
    page = doc.new_page(width=PAGE_SIZE[0], height=PAGE_SIZE[1])
    page.insert_text((52, 58), "Native section", fontsize=24)
    page.insert_text((52, 106), "Left column starts here.\nRecord 17 stays unchanged.\nLeft column ends here.", fontsize=13)
    page.insert_text((327, 106), "Right column follows the left.\nNo samples were discarded.\nRight column ends here.", fontsize=13)
    for x in (52, 227, 327, 560):
        page.draw_line((x, 239), (x, 335))
    for y in (239, 271, 303, 335):
        page.draw_line((52, y), (560, y))
    for index, values in enumerate((("Item", "Count", "Note"), ("Quartz", "2", "Keep"), ("Mica", "3", "Do not discard"))):
        for x, value in zip((60, 234, 334), values):
            page.insert_text((x, 259 + index * 32), value, fontsize=13)
    page.insert_text((52, 395), "E = mc²", fontsize=16)
    return doc


def scan_patch(text: str) -> bytes:
    with pymupdf.open() as document:
        page = document.new_page(width=500, height=180)
        page.insert_text((30, 60), text, fontsize=23)
        page.insert_text((30, 101), "Do not add 17 records.", fontsize=20)
        return page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False).tobytes("png")


def make_ocr_sheet(output: Path, fonts: Path) -> None:
    image = Image.new("RGB", (1150, 790), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(str(fonts / "msyh.ttc"), 36)
    japanese = ImageFont.truetype(str(fonts / "YuGothM.ttc"), 38)
    for x, y, text, face in (
        (72, 76, "Do not remove sample 17.", font),
        (72, 236, "请保留第17份样本。", font),
        (72, 396, "檢查第17份樣本。", font),
        (72, 556, "午前九時に図書館へ行きます。", japanese),
    ):
        draw.rectangle((x - 18, y - 15, 900, y + 85), outline="#dddddd")
        draw.text((x, y), text, fill="black", font=face)
    image.save(output)


def make_ocr_variations(output: Path, fonts: Path) -> None:
    cases = {}

    def place(tile, scene, position, source, rows):
        left, top = position
        ink = ImageChops.difference(tile, Image.new("RGB", tile.size, "white")).getbbox()
        if not ink:
            raise ValueError("无测试文字像素")
        scene.paste(tile, position)
        rows.append({"source": source, "ink": [ink[0] + left, ink[1] + top, ink[2] + left, ink[3] + top]})

    for name, size, degrees in (("small", 16, 0), ("rotated", 36, 12)):
        image = Image.new("RGB", (1160, 1000), "white")
        rows = []
        for index, (source, face) in enumerate((
            ("Do not remove sample 17.", "msyh.ttc"),
            ("请保留第17份样本。", "msyh.ttc"),
            ("檢查第17份樣本。", "msyh.ttc"),
            ("午前九時に図書館へ行きます。", "YuGothM.ttc"),
        )):
            font = ImageFont.truetype(str(fonts / face), size + (2 if face == "YuGothM.ttc" else 0))
            tile = Image.new("RGB", (630, 66), "white")
            ImageDraw.Draw(tile).text((18, 8), source, fill="black", font=font)
            if degrees:
                tile = tile.rotate(degrees, expand=True, fillcolor="white", resample=Image.Resampling.BICUBIC)
            place(tile, image, (64, 42 + index * 236), source, rows)
        image.save(output / f"ocr-{name}.png")
        cases[name] = {"pixels": image.size, "expectedInOrder": rows}

    image = Image.new("RGB", (720, 820), "white")
    rows = []
    font = ImageFont.truetype(str(fonts / "YuGothM.ttc"), 40)
    for x, source in ((510, "午前九時に集合"), (315, "資料を保管")):
        tile = Image.new("RGB", (80, 510), "white")
        draw = ImageDraw.Draw(tile)
        for index, letter in enumerate(source):
            draw.text((18, 12 + 54 * index), letter, fill="black", font=font)
        place(tile, image, (x, 92), source, rows)
    image.save(output / "ocr-vertical.png")
    cases["vertical"] = {"pixels": image.size, "expectedInOrder": rows}
    (output / "ocr-layout-expectation.json").write_text(
        json.dumps(cases, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--fonts", type=Path, default=Path("C:/Windows/Fonts"))
    parser.add_argument("--ocr-variance", action="store_true")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    output = args.output.resolve()
    evidence = root / "log" / "translation-integration-20261107"
    if output.parent != evidence or not output.name.startswith("pdf-fixtures-"):
        parser.error("输出必须是受控验收目录的独立运行目录")
    output.mkdir(exist_ok=False)
    with make_native_page() as native, pymupdf.open() as scanned, pymupdf.open() as mixed:
        scan = scanned.new_page(width=PAGE_SIZE[0], height=PAGE_SIZE[1])
        scan.insert_image(pymupdf.Rect(52, 80, 552, 260), stream=scan_patch("SCANNED-ONLY HEADER"))
        mixed.insert_pdf(native)
        mixed.insert_pdf(scanned)
        hybrid = mixed.new_page(width=PAGE_SIZE[0], height=PAGE_SIZE[1])
        hybrid.insert_text((52, 55), "Hybrid page selectable text.", fontsize=18)
        hybrid.insert_image(pymupdf.Rect(52, 90, 552, 270), stream=scan_patch("HYBRID RASTER INSET"))
        for name, document in (("native", native), ("scanned", scanned), ("mixed", mixed)):
            document.save(output / f"{name}.pdf", garbage=4, deflate=True)
    make_ocr_sheet(output / "multilingual.png", args.fonts)
    if args.ocr_variance:
        make_ocr_variations(output, args.fonts)

    results = {}
    for name, expected in (("native", [(True, False)]), ("scanned", [(False, True)]), ("mixed", [(True, False), (False, True), (True, True)])):
        with pymupdf.open(output / f"{name}.pdf") as document:
            facts = [(bool(page.get_text().strip()), bool(page.get_image_info())) for page in document]
            if facts != expected:
                raise ValueError(f"夹具页面形态不符: {name}")
            if name == "native":
                text = document[0].get_text()
                for token in ("Left column", "Right column", "Quartz", "Do not discard", "E = mc²"):
                    if token not in text:
                        raise ValueError("夹具丢失原文哨兵")
            results[name] = {"pages": len(document), "selectableTextAndImages": facts}
    (output / "reopen.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
