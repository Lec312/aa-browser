#!/usr/bin/env python3
"""Frame GPU time of the multi-slice blur pattern in isolation (see slices.html), against slice count and canvas size:
  gpu run --perf -t benchhub-slices -m 6 -- python -I perf/slices.py"""
import json, pathlib, urllib.parse
from playwright.sync_api import sync_playwright
url = (pathlib.Path(__file__).parent / 'slices.html').resolve().as_uri()
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', args=['--ignore-gpu-blocklist'])
    for dpr in (1, 2, 3):
        for pdb in (False, True):
            ctx = b.new_context(viewport={'width': 1905, 'height': 1080})
            pg = ctx.new_page()
            pg.goto(url + '#' + urllib.parse.quote(json.dumps({'dpr': dpr, 'pdb': pdb})))
            pg.wait_for_timeout(800)
            for S in (1, 2, 4, 8, 12, 16):
                r = pg.evaluate(f'run({S})')
                print(json.dumps({'dpr': dpr, 'pdb': pdb, **{k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()}}))
            ctx.close()
    b.close()
