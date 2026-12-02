#!/usr/bin/env python3
"""Rebuild the three JJF cover strings from the two reference PDFs."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import xml.etree.ElementTree as ET

SVG = '{http://www.w3.org/2000/svg}'
HREF = '{http://www.w3.org/1999/xlink}href'
BANNER = '中华人民共和国国家计量技术规范'
OLD = '国家质量监督检验检疫总局'
MODERN = '国家市场监督管理总局'


def first_page(pdf, output):
    subprocess.run(['pdftocairo', '-f', '1', '-l', '1', '-svg', pdf, output], check=True)
    return ET.parse(output).getroot()


def glyphs(sheet, baseline, text):
    definitions = {
        group.get('id'): group.find(SVG + 'path').get('d').strip()
        for group in sheet.iter(SVG + 'g')
        if (group.get('id') or '').startswith('glyph-') and group.find(SVG + 'path') is not None
    }
    row = sorted(
        (float(use.get('x')), use.get(HREF)[1:])
        for use in sheet.iter(SVG + 'use')
        if use.get('y') and abs(float(use.get('y')) - baseline) < .005
    )
    if len(row) != len(text):
        raise ValueError(f'{text}: expected {len(text)} glyphs, found {len(row)}')
    return [(x, baseline, definitions[ref]) for x, ref in row]


def artwork(row, box, fit, dx=0, dy=0):
    return {
        'box': box,
        'fit': fit,
        'glyphs': [[round(x + dx, 6), round(y + dy, 6), path] for x, y, path in row]
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('jjf1071', type=Path)
    parser.add_argument('jjf2242', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        old = first_page(args.jjf1071, Path(tmp) / '1071.svg')
        modern = first_page(args.jjf2242, Path(tmp) / '2242.svg')
    modern_banner = glyphs(modern, 136.744084, BANNER)
    historic_banner = glyphs(old, 153.535761, BANNER)
    dx = modern_banner[0][0] - historic_banner[0][0]
    dy = modern_banner[0][1] - historic_banner[0][1]
    # Corrections measured on Chromium PDF output. Fit at 1152 DPI and
    # check the result again at 144 and 576 DPI before selecting a correction.
    data = {
        'banner': artwork(modern_banner, [72, 110, 466, 34], [.2890625, -.125, 1.0013233, 1.00184]),
        'publishers': {
            OLD: {**artwork(glyphs(old, 777.626251, OLD), [120, 741, 326, 26],
                            [.234375, .40625, 1.00134, 1.0009015], dx, dy), 'labelLeft': 449},
            MODERN: {**artwork(glyphs(modern, 760.964956, MODERN), [146, 741, 270, 26],
                               [.0195312, .78125, 1.001591, 1.0024]), 'labelLeft': 423},
        }
    }
    target = Path(__file__).resolve().parents[2] / 'assets' / 'jjf-cover-outlines.json'
    target.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    main()
