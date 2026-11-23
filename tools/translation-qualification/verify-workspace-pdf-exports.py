import argparse
import hashlib
import json
from pathlib import Path

import pymupdf
from PIL import Image


def pixels(page, scale):
    return page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)


def pdf_check(original, translated, bilingual, expected):
    with pymupdf.open(original) as source, pymupdf.open(translated) as target, pymupdf.open(bilingual) as pair:
        assert len(source) == len(target) == len(expected)
        assert len(pair) == 2 * len(expected)
        checks = []
        for number, phrases in enumerate(expected):
            first, second = source[number], target[number]
            before, after = pair[number * 2], pair[number * 2 + 1]
            assert first.rect == second.rect == before.rect == after.rect
            assert first.get_text() == before.get_text()
            assert second.get_text() == after.get_text()
            assert pixels(first, 2).samples == pixels(before, 2).samples
            assert pixels(second, 2).samples == pixels(after, 2).samples
            for page in (before, second, after):
                assert not page.get_links() and not page.first_annot
            chars = second.get_text()
            cursor = 0
            bounds = {}
            for phrase in phrases:
                offset = chars.find(phrase, cursor)
                assert offset >= cursor, f'第 {number + 1} 页内容或顺序不同：{phrase}'
                cursor = offset + len(phrase)
                hits = second.search_for(phrase)
                assert hits and all(hit in second.rect for hit in hits)
                bounds[phrase] = list(hits[0])
            rules = len(second.get_drawings())
            if any('石英' in phrase for phrase in phrases):
                assert rules == 9
                assert bounds['左栏从此处开始。'][0] + 100 < bounds['右栏接续左栏。'][0]
                assert bounds['条目'][0] < bounds['计数'][0] and bounds['条目'][1] < bounds['云母'][1]
                assert second.get_text().splitlines()[10:16] == ['石英', '2', '保留', '云母', '3', '请勿丢弃']
            checks.append({'page': number + 1, 'phrases': phrases, 'bounds': bounds, 'rules': rules})
        return {'sourcePages': len(source), 'translatedPages': len(target), 'bilingualPages': len(pair),
                'originalPixelsPreserved': True, 'translatedPixelsPreserved': True, 'checks': checks,
                'sha256': {file.name: hashlib.sha256(file.read_bytes()).hexdigest()
                           for file in (original, translated, bilingual)}}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('run', type=Path)
    args = parser.parse_args()
    root = args.run.resolve(strict=True)
    narrow_root = Path(__file__).resolve().parents[2] / 'log/translation-integration-20261107'
    assert root.parent == narrow_root.resolve() and root.name.startswith('workspace-native-')
    if not json.loads((root / 'result.json').read_text(encoding='utf-8'))['completed']:
        raise SystemExit('此桌面运行未完成')
    text = ['正文', '左栏从此处开始。', '编号17保持不变。', '右栏接续左栏。',
            '条目', '计数', '石英', '云母', 'E = mc²']
    scan = ['扫描页标题', '不要添加17条记录。']
    hybrid = ['混合页可选文字。', '混合页图像区', '不要添加17条记录。']
    checks = {}
    for name, prefix, expected in [('native', '', [text]), ('scanned', 'scanned-', [scan]),
                                   ('mixed', 'mixed-', [text, scan, hybrid])]:
        checks[name] = pdf_check(root / (name + '.pdf'), root / (prefix + 'translated.pdf'),
                                 root / (prefix + 'bilingual.pdf'), expected)
    with (root / 'pdf-export-independent-reopen.json').open('x', encoding='utf-8') as report:
        json.dump(checks, report, ensure_ascii=False, indent=2)
    with pymupdf.open(root / 'mixed-bilingual.pdf') as mixed:
        rendered = [pixels(page, .58) for page in mixed]
        width, height = rendered[0].width, rendered[0].height
        combined = Image.new('RGB', (width * 3 + 40, height * 2 + 30), '#ddd')
        for index, page in enumerate(rendered):
            left = 10 + index // 2 * (width + 10)
            top = 10 + index % 2 * (height + 10)
            combined.paste(Image.frombytes('RGB', (page.width, page.height), page.samples), (left, top))
        with (root / 'pdf-export-visual.png').open('xb') as output:
            combined.save(output, 'PNG')
    print(json.dumps({kind: facts['bilingualPages'] for kind, facts in checks.items()}))


if __name__ == '__main__':
    main()
