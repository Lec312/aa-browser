#!/usr/bin/env python3
"""The cost of a page that does nothing but clear a WebGL canvas each frame, with and without preserveDrawingBuffer: what a frame costs
the browser, the GPU process and the renderer before the page draws anything.
  gpu run --perf -t benchhub-floor -m 5 -- python -I perf/floor.py"""
import json, pathlib, time, urllib.parse
from playwright.sync_api import sync_playwright
url = (pathlib.Path(__file__).parent / 'floor.html').resolve().as_uri()
variants = [{'pdb': True}, {'pdb': False}, {'pdb': True}, {'pdb': False}, {'pdb': True}, {'pdb': False}]
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', args=['--ignore-gpu-blocklist'])
    cdpb = b.new_browser_cdp_session()
    for v in variants:
        v = dict(v, frames=400)
        ctx = b.new_context(viewport={'width': 1905, 'height': 1080})
        pg = ctx.new_page()
        pg.goto(url + '#' + urllib.parse.quote(json.dumps(v)))
        pg.wait_for_timeout(1500)
        pg.evaluate("window.stop_ = true")
        p0 = {(q['type'], q['id']): q['cpuTime'] for q in cdpb.send('SystemInfo.getProcessInfo')['processInfo']}
        t0 = time.time()
        pg.evaluate("new Promise(r=>{ let k=0; const f=()=>{ gl.clearColor((k%10)/10,0.5,0.5,1); gl.clear(gl.COLOR_BUFFER_BIT); if(++k<400) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); })")
        wall = time.time() - t0
        p1 = {(q['type'], q['id']): q['cpuTime'] for q in cdpb.send('SystemInfo.getProcessInfo')['processInfo']}
        d = {}
        for k, x in p1.items(): d[k[0]] = d.get(k[0], 0) + x - p0.get(k, 0)
        print(json.dumps({'variant': v, 'wall_s': round(wall, 2), 'cpu_ms_per_frame': {k: round(x * 1000 / 400, 3) for k, x in d.items() if k in ('GPU', 'renderer', 'browser')}}))
        ctx.close()
    b.close()
