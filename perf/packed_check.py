#!/usr/bin/env python3
"""The minified packed build (python pack.py DIR --minify, served on its own port) against the same code unpacked: the same pixels, no failed
requests, no console errors, and the same state after the same inputs.
  python -I perf/packed_check.py --unpacked http://127.0.0.1:8806 --packed http://127.0.0.1:8807"""
import argparse, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import verify
from playwright.sync_api import sync_playwright
ap = argparse.ArgumentParser(); ap.add_argument('--unpacked', required=True); ap.add_argument('--packed', required=True)
a = ap.parse_args()
res = {}
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', args=verify.SW)
    for tag, base in (('unpacked', a.unpacked), ('packed', a.packed)):
        errs, bad = [], []
        for state in ({'bars': True, 'vert': True}, {}):
            ctx = b.new_context(viewport={'width': 1905, 'height': 1080}, device_scale_factor=1)
            ctx.add_init_script(verify.INJECT)
            pg = ctx.new_page()
            pg.add_style_tag(content='') if False else None
            pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
            pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and not any(x in m.text for x in verify.BENIGN) else None)
            pg.on('response', lambda r: bad.append((r.status, r.url)) if r.status >= 400 else None)
            import urllib.parse
            pg.goto(base + '/index.html#' + urllib.parse.quote(json.dumps(state, separators=(',', ':'))))
            pg.wait_for_selector('#plot canvas, #bars canvas.bar-canvas', state='attached', timeout=30000)
            pg.add_style_tag(content='#toast { display: none !important }')
            pg.wait_for_timeout(1500); pg.evaluate(verify.LOGOS); pg.wait_for_timeout(800); verify.settle(pg)
            name = 'bars' if state else 'dots'
            res[f'{tag}:{name}'] = pg.screenshot()
            pg.mouse.move(330, 400); pg.wait_for_timeout(600)
            res[f'{tag}:{name}:state'] = verify.state_of(pg) if state else None
            ctx.close()
        res[f'{tag}:errors'] = errs; res[f'{tag}:bad'] = bad
    b.close()
out = pathlib.Path(__file__).parent / 'results' / 'verify_packed'; out.mkdir(parents=True, exist_ok=True)
for name in ('bars', 'dots'):
    (out / f'{name}_unpacked.png').write_bytes(res[f'unpacked:{name}']); (out / f'{name}_packed.png').write_bytes(res[f'packed:{name}'])
    print(name, 'pixels packed vs unpacked:', json.dumps(verify.diff(verify.png(res[f'unpacked:{name}']), verify.png(res[f'packed:{name}']))))
print('bars state after hover same:', res['unpacked:bars:state'] == res['packed:bars:state'])
print('console errors  unpacked:', res['unpacked:errors'][:3], ' packed:', res['packed:errors'][:3])
print('failed requests unpacked:', res['unpacked:bad'][:3], ' packed:', res['packed:bad'][:3])
