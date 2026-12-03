#!/usr/bin/env python3
"""Where the sprite atlas puts things: every texSubImage2D (x, y, w, h) during the swap scenario, per frame.
  gpu run -t benchhub-atlas -m 10 -- python -I perf/atlas_probe.py --url http://127.0.0.1:8801 --dpr 2"""
import argparse, collections, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import harness
from playwright.sync_api import sync_playwright
ap = argparse.ArgumentParser()
ap.add_argument('--url', required=True); ap.add_argument('--dpr', type=float, default=2); ap.add_argument('--vp', default='1905x1080')
ap.add_argument('--scenario', default='swap')
a = ap.parse_args()
class A: pass
args = A()
args.pan_frames, args.pan_step, args.wheel_notches, args.wheel_gap, args.rail_steps, args.swaps, args.swap_gap, args.zooms = 360, 42, 30, 40, 90, 4, 900, 8
vp = tuple(int(v) for v in a.vp.split('x'))
state_key, fn = harness.SCENARIOS[a.scenario]
PROBE = """
window.__up = [];
const o = WebGL2RenderingContext.prototype.texSubImage2D;
WebGL2RenderingContext.prototype.texSubImage2D = function (...a) {
  if (window.__upOn) { const s = a[a.length - 1]; window.__up.push({ f: window.__frame, x: a[2], y: a[3], w: s && s.width, h: s && s.height }); }
  return o.apply(this, a);
};
const raf = window.requestAnimationFrame.bind(window); window.__frame = 0;
window.requestAnimationFrame = cb => raf(ts => { if (ts !== window.__ts) { window.__ts = ts; window.__frame++; } cb(ts); });
"""
with sync_playwright() as p:
    br = p.chromium.launch(channel='chrome', args=harness.launch_args('hw'))
    errs = []
    ctx, pg = harness.open_page(br, a.url, harness.STATES[state_key], vp, a.dpr, errs)
    pg.evaluate(PROBE)
    pg.evaluate("window.__upOn = true")
    fn(pg, args)
    harness.settle(pg, 500, 20000)
    ups = pg.evaluate("window.__up")
    ctx.close(); br.close()
by = collections.Counter(u['f'] for u in ups)
print(f'dpr {a.dpr}: {len(ups)} uploads over {len(by)} frames; per frame: ' + ' '.join(str(by[f]) for f in sorted(by)[:40]))
sizes = collections.Counter((u['w'], u['h']) for u in ups)
print('sizes (w,h): count', sizes.most_common(12))
ys = [u['y'] for u in ups]
print('y range', min(ys), max(ys), ' x range', min(u['x'] for u in ups), max(u['x'] for u in ups))
first = sorted(by)[:6]
for f in first[:3]:
    row = [(u['x'], u['y'], u['w'], u['h']) for u in ups if u['f'] == f][:12]
    print('frame', f, row)
