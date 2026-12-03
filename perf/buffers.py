#!/usr/bin/env python3
"""Frame GPU time of the multi-slice pattern with the painter's buffer traffic, by the way the batches are fed (see buffers.html):
  gpu run --perf -t benchhub-buffers -m 6 -- python -I perf/buffers.py"""
import json, pathlib, urllib.parse
from playwright.sync_api import sync_playwright
url = (pathlib.Path(__file__).parent / 'buffers.html').resolve().as_uri()
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', args=['--ignore-gpu-blocklist'])
    for dpr in (1, 2):
        ctx = b.new_context(viewport={'width': 1905, 'height': 1080})
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(url + '#' + urllib.parse.quote(json.dumps({'dpr': dpr})))
        pg.wait_for_timeout(800)
        for mode in ('same', 'orphan', 'once', 'ring'):
            for S in (1, 4, 8, 12):
                r = pg.evaluate(f'run({S}, "{mode}")')
                print(json.dumps({'dpr': dpr, **{k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()}}))
        if errs: print('errors', errs[:3])
        ctx.close()
    b.close()
