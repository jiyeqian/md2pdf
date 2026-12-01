#!/usr/bin/env python3
"""Generate the JJF cover mark from the JJF 2204—2025 stencil geometry."""
from pathlib import Path

# The stencil coordinate system is 1233 × 487. Both Js share the hook
# construction with a subpixel correction on the right edge of the second J.
width, height = 1233, 487
dot_pitch_x, dot_pitch_y, dot_radius = 16.525, 16.255, 3.55


def j_geometry(edge):
    outline = (
        f'M2 0H387V134H{edge}V333'
        f'C{edge} 350.3 {edge - 11.55:g} 387.25 {edge - 25.4:g} 410.5'
        'C271.7 464.25 220.75 481 168 481C115.7 481 62.7 464.4 27.15 410.5'
        'C11.1 386.15 0 354.4 0 332V235H136V332'
        'C136 350.2 155.9 360 168 360C183.25 360 196 347.8 196 332V135H2Z'
    )
    facets = (
        'M16.9 8H377.15L322.7 64H59.45Z',
        'M10 12.8L50.55 66.2 10 118.1Z',
        'M16.8 243H126.85L73.8 280.6Z',
        'M8 247.1L69.25 288V332C69.25 355.7 81.8 382 101.1 397'
        'L57.8 433.5C29.4 406 8 365.5 8 331.5Z',
        f'M{edge - 66:g} 76.8V332'
        f'C{edge - 66:g} 376.8 224.5 417.8 172 417.8C145 417.8 119 410.8 104.9 396.2'
        'L143.4 360.85C150.3 366.05 159.9 368.45 167 368.45'
        'C187.5 368.45 204 352 204 333V135.15Z',
    )
    return outline, facets


def letter(identifier, outline, facets, origin, offset=0):
    facet_path = ' '.join(facets)
    x, y = origin
    definitions = f'    <clipPath id="{identifier}-facets"><path d="{facet_path}"/></clipPath>'
    transform = f' transform="translate({offset} 0)"' if offset else ''
    shapes = f'''  <g{transform}>
    <path fill-rule="evenodd" d="{outline} {facet_path}"/>
    <g clip-path="url(#{identifier}-facets)">
      <use href="#dot-grid" x="{x:g}" y="{y:g}"/>
    </g>
  </g>'''
    return definitions, shapes


def lattice():
    # A single row and a single grid are shared across all three letters.
    columns = '\n'.join(f'      <use href="#dot" x="{i * dot_pitch_x:g}"/>' for i in range(-1, 26))
    rows = '\n'.join(f'      <use href="#dot-row" y="{i * dot_pitch_y:g}"/>' for i in range(-1, 30))
    return f'''    <circle id="dot" r="{dot_radius:g}"/>
    <g id="dot-row">
{columns}
    </g>
    <g id="dot-grid">
{rows}
    </g>'''


def render_svg():
    letters = (
        letter('j-first', *j_geometry(330), (18.98, 19.21)),
        letter('j-second', *j_geometry(329.45), (18.9, 19.20), offset=406),
        letter(
            'f', 'M813 0H1233V136H946V191H1233V333H948V487H813Z',
            (
                'M825.49 8H1225.69L1183.94 58H877.21Z',
                'M821 15.39L874 66.37V424.57L821 476.04Z',
                'M942.72 199H1225.98L1181.48 256H891.62Z',
            ),
            (823.566, 18.54),
        ),
    )
    definitions = '\n'.join(definition for definition, _ in letters)
    shapes = '\n'.join(shape for _, shape in letters)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="52.197mm" height="20.616mm" viewBox="0 0 {width} {height}">
  <title>JJF</title>
  <defs>
{lattice()}
{definitions}
  </defs>
{shapes}
</svg>
'''


if __name__ == '__main__':
    Path(__file__).resolve().parents[2].joinpath('assets/jjf-logo.svg').write_text(render_svg(), encoding='utf-8')
