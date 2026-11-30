#!/usr/bin/env python3
"""Generate the JJF 2204—2025 cover mark from measured vector primitives."""
from pathlib import Path

# Coordinates are measured against the sample's 1233 x 487, 600 dpi stencil.
# Repeat distance, outlines and inset facets remain independently editable.
width, height, repeat = 1233, 487, 406
j_outline = 'M0 0H387V135H330V330C330 422 264 487 165 487S0 422 0 330V235H136V330C136 347 148 360 166 360S196 347 196 330V135H0Z'
j_facets = [
    'M17 8H377L322 64H59Z',
    'M8 14L49 64 8 117Z',
    'M17 243H126L74 280Z',
    'M8 249L68 290V330C68 358 80 380 101 395L57 433C25 401 8 365 8 330Z',
    'M264 77V330C264 383 229 418 166 418C143 418 122 410 106 397L145 361C151 365 159 368 166 368C188 368 204 353 204 330V135Z',
]
f_outline = 'M813 0H1233V135H948V191H1233V333H948V487H813Z'
f_facets = ['M829 8H1225L1176 58H879Z', 'M821 21L874 68V422L821 472Z', 'M943 199H1225L1174 250H893Z']

def paths(items):
    return '\n'.join(f'      <path d="{p}"/>' for p in items)

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="52.197mm" height="20.616mm" viewBox="0 0 {width} {height}">
  <title>JJF</title>
  <defs>
    <pattern id="dots" width="16.5" height="16.5" patternUnits="userSpaceOnUse">
      <rect width="16.5" height="16.5" fill="white"/>
      <circle cx="2.5" cy="2.5" r="3.3" fill="black"/>
    </pattern>
    <g id="j">
      <path d="{j_outline}"/>
      <g fill="url(#dots)">
{paths(j_facets)}
      </g>
    </g>
  </defs>
  <g fill="black">
    <use href="#j"/>
    <use href="#j" x="{repeat}"/>
    <path d="{f_outline}"/>
    <g fill="url(#dots)">
{paths(f_facets)}
    </g>
  </g>
</svg>
'''
Path(__file__).resolve().parents[2].joinpath('assets/jjf-logo.svg').write_text(svg)
