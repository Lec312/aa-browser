#!/usr/bin/env python3
"""Parity and functional checks between two builds, in software GL (SwiftShader: deterministic, no GPU lease needed), numerically:

  python -I perf/verify.py --a http://127.0.0.1:8800 --b http://127.0.0.1:8801 [--out DIR] [--only shots,glide,interact,fallback,studio]

  shots     settled screenshots (bars default / time / expanded / compare, small viewport, dark, dots, 2x density): max and mean abs difference
  glide     frames in the middle of a glide, rendered offline through the export studio's own entry points (Paint.studio.renderBarsAt with an
            explicit time), the blur included: the same inputs must give the same pixels; at 1x and 2x density
  interact  hover/tooltip, click to pin, shift-click, wheel scroll, rail drag, shelf tile click, arrow keys, Local on, expanded: the state each leaves
  fallback  the same pages with WebGL off (--disable-webgl --disable-3d-apis --disable-gpu): the Canvas2D painters
  studio    window.StudioBridge: a frame built and painted through Paint.studio
Every page is also watched for errors (a failed external fetch the page makes on its own is the one kind let through)."""
import argparse, base64, io, json, pathlib, sys, urllib.parse
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
INJECT = (HERE / 'inject.js').read_text(encoding='utf-8') + '''
// every Image the page makes (the logos load when a column is first drawn, or earlier): so a comparison can wait for all of them
(() => { const O = window.Image; window.__imgs = []; window.Image = function (...a) { const i = new O(...a); window.__imgs.push(i); return i; }; window.Image.prototype = O.prototype; })();
'''
SW = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
NOGL = ['--disable-webgl', '--disable-3d-apis', '--disable-gpu']
BENIGN = ('ERR_CONNECTION_REFUSED', 'GL Driver Message', 'GPU stall due to ReadPixels')

VIEWS = {
    'bars':      ({'bars': True, 'vert': True}, (1905, 1080), 1, 'light'),
    'bars_time': ({'pins': ['qwen3-6-35b-a3b', 'gpt-6-2-astra-high'], 'x': 'time', 'bars': True, 'vert': True, 'bx': 'time'}, (1905, 1080), 1, 'light'),
    'bars_deck': ({'bars': True, 'vert': True, 'expanded': True}, (1905, 1080), 1, 'light'),
    'bars_small': ({'bars': True, 'vert': True}, (1366, 768), 1, 'light'),
    'bars_dark': ({'bars': True, 'vert': True}, (1905, 1080), 1, 'dark'),
    'bars_compare': ({'bars': True, 'vert': True, 'view': 'compare'}, (1905, 1080), 1, 'light'),
    'bars_2x':   ({'bars': True, 'vert': True}, (1366, 768), 2, 'light'),
    'dots':      ({}, (1905, 1080), 1, 'light'),
    'dots_small': ({}, (1366, 768), 1, 'light'),
    'dots_dark': ({}, (1905, 1080), 1, 'dark'),
    'dots_2x':   ({}, (1366, 768), 2, 'light'),
}


def settle(pg, quiet=700, timeout=40000):
    pg.wait_for_function(f'window.__perf && __perf.idleFor({quiet})', polling=150, timeout=timeout)


LOGOS = '''async () => {
  const bx = document.getElementById('bars');
  if (bx && bx.scrollWidth > bx.clientWidth) {  // draw every column once, so every logo has been asked for
    for (let x = 0; x <= bx.scrollWidth - bx.clientWidth; x += bx.clientWidth * 0.8) { bx.scrollLeft = x; await new Promise(r => setTimeout(r, 200)); }
    bx.scrollLeft = 0;
  }
  await Promise.all(window.__imgs.map(i => i.complete ? 0 : new Promise(r => { i.addEventListener('load', r); i.addEventListener('error', r); })));
}'''


def open_page(b, base, state, vp, dpr, scheme, errs):
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=dpr, color_scheme=scheme)
    ctx.add_init_script(INJECT)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and not any(x in m.text for x in BENIGN) else None)
    pg.goto(base + '/index.html#' + urllib.parse.quote(json.dumps(state, separators=(',', ':'))))
    pg.add_style_tag(content='#toast { display: none !important }')  # it dismisses itself on a timer: a screenshot would catch it in one build and not in the other
    pg.wait_for_selector('#plot canvas, #bars canvas.bar-canvas', state='attached', timeout=30000)
    pg.wait_for_timeout(1500)
    pg.evaluate(LOGOS)  # both builds in the same state: every logo in, whatever the order each build asked for them in
    pg.wait_for_timeout(800)
    settle(pg)
    return ctx, pg


def png(b): return np.asarray(Image.open(io.BytesIO(b)).convert('RGB'), dtype=np.int16)


def diff(a, b):
    if a.shape != b.shape: return {'shape': [list(a.shape), list(b.shape)]}
    d = np.abs(a - b)
    return {'max': int(d.max()), 'mean': round(float(d.mean()), 5), 'px': int((d.max(axis=2) > 0).sum()), 'px>8': int((d.max(axis=2) > 8).sum())}


def state_of(pg):
    return pg.evaluate("""(() => { const g = k => { try { return JSON.parse(JSON.stringify(S[k] ?? null)); } catch { return null; } };
      const bx = document.getElementById('bars');
      return { pins: g('pins'), view: g('view'), x: g('x'), y: g('y'), bx: g('bx'), bars: g('bars'), vert: g('vert'), expanded: g('expanded'), bars3: g('bars3'), priceBars: g('priceBars'),
               scrollLeft: bx ? Math.round(bx.scrollLeft) : null, scrollWidth: bx ? bx.scrollWidth : null,
               tipHidden: document.getElementById('tip')?.hidden ?? null, tip: (document.getElementById('tip')?.innerText || '').slice(0, 200),
               rail: (() => { const t = document.getElementById('railthumb'); return t ? [t.style.width, t.style.translate] : null; })() }; })()""")


# ---- the suites: each returns {name: value}; a value is a PNG (bytes) to compare numerically, or plain data to compare for equality ----

def suite_shots(b, base, errs, only=None):
    out = {}
    for name, (state, vp, dpr, scheme) in VIEWS.items():
        if only and name not in only: continue
        ctx, pg = open_page(b, base, state, vp, dpr, scheme, errs)
        out['shot:' + name] = pg.screenshot()
        ctx.close()
    return out


GLIDE = """
async (opts) => {
  const B = window.StudioBridge, A = B.captureState();
  const tops = B.listTopBenchmarks();
  const other = { ...A, S: { ...A.S, x: tops[1].x, y: tops[1].y } };  // the next benchmark in the list: the bars glide to it
  const W = opts.w, H = opts.h, dpr = opts.dpr, res = {};
  const fa = B.buildFrameScene(A, W, H, { l: 52, r: 16, t: 14, b: 24 }), fb = B.buildFrameScene(other, W, H, { l: 52, r: 16, t: 14, b: 24 });
  res.kinds = [fa.kind, fb.kind];
  if (fa.kind !== 'bars' || fb.kind !== 'bars') return res;
  for (const [i, [tHead, shutter]] of opts.frames.entries()) {
    const cv = Paint.studio.createCanvas(W, H, dpr);
    Paint.studio.mountBars(cv, fb.scene, fa.scene);
    Paint.studio.renderBarsAt(cv, { tHead, tTail: Math.max(0, tHead - shutter), shutterSec: shutter, settled: false, dpr, dark: opts.dark, labelScale: 1, propStep: 1 });
    res['glide' + i + '_t' + tHead + '_s' + shutter] = cv.toDataURL('image/png');
    Paint.studio.disposeCanvas(cv);
  }
  const cv = Paint.studio.createCanvas(W, H, dpr);
  Paint.studio.mountBars(cv, fb.scene, null);
  Paint.studio.renderBarsAt(cv, { dpr, settled: true, dark: opts.dark, labelScale: 1, propStep: 1 });
  res.settled = cv.toDataURL('image/png');
  return res;
}
"""


def suite_glide(b, base, errs, only=None):
    out = {}
    frames = [[0.004, 0.016], [0.02, 0.016], [0.045, 0.016], [0.08, 0.03], [0.14, 0.03], [0.22, 0.016], [0.33, 0.016]]
    for tag, dpr, dark, scheme in (('1x', 1, False, 'light'), ('2x', 2, False, 'light'), ('1x_dark', 1, True, 'dark')):
        ctx, pg = open_page(b, base, {'bars': True, 'vert': True}, (1366, 768), 1, scheme, errs)
        r = pg.evaluate(GLIDE, {'w': 1200, 'h': 460, 'dpr': dpr, 'frames': frames, 'dark': dark})
        for k, v in r.items():
            if isinstance(v, str) and v.startswith('data:image/png'):
                out[f'glide:{tag}:{k}'] = base64.b64decode(v.split(',', 1)[1])
            else:
                out[f'glide:{tag}:{k}'] = v
        ctx.close()
    return out


def suite_interact(b, base, errs, only=None, tag='interact'):
    out = {}
    ctx, pg = open_page(b, base, {'bars': True, 'vert': True}, (1905, 1080), 1, 'light', errs)
    pg.mouse.move(330, 400); pg.wait_for_timeout(700); out[f'{tag}:hover'] = state_of(pg)
    out[f'{tag}:hover_png'] = pg.screenshot()
    pg.mouse.click(330, 400); pg.wait_for_timeout(1500); out[f'{tag}:pin'] = state_of(pg)
    pg.keyboard.down('Shift'); pg.mouse.click(520, 400); pg.keyboard.up('Shift'); pg.wait_for_timeout(1500); out[f'{tag}:shift_click'] = state_of(pg)
    out[f'{tag}:shift_png'] = pg.screenshot()
    pg.mouse.move(900, 300); pg.mouse.wheel(0, 600); pg.wait_for_timeout(2500); settle(pg); out[f'{tag}:wheel'] = state_of(pg)
    out[f'{tag}:wheel_png'] = pg.screenshot()
    box = pg.evaluate("(() => { const r = document.getElementById('railthumb')?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height]; })()")
    if box:
        x, y = box[0] + box[2] / 2, box[1] + box[3] / 2
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + 260, y, steps=8); pg.mouse.up(); pg.wait_for_timeout(2500); settle(pg)
        out[f'{tag}:rail'] = state_of(pg)
        out[f'{tag}:rail_png'] = pg.screenshot()
    tiles = pg.query_selector_all('#tiles .tile')
    out[f'{tag}:tiles'] = len(tiles)
    tiles[2].click(); pg.wait_for_timeout(3500); settle(pg); out[f'{tag}:tile'] = state_of(pg)
    out[f'{tag}:tile_png'] = pg.screenshot()
    pg.keyboard.press('ArrowRight'); pg.wait_for_timeout(3500); settle(pg); out[f'{tag}:key_right'] = state_of(pg)
    out[f'{tag}:key_right_png'] = pg.screenshot()
    pg.keyboard.press('ArrowLeft'); pg.wait_for_timeout(3500); settle(pg); out[f'{tag}:key_left'] = state_of(pg)
    pg.click('#kind [data-id="deck"]'); pg.wait_for_timeout(3000); settle(pg); out[f'{tag}:deck'] = state_of(pg)
    out[f'{tag}:deck_png'] = pg.screenshot()
    ctx.close()
    # Local on (a bar set per local rig)
    ctx, pg = open_page(b, base, {'bars': True, 'vert': True, 'x': 'speed', 'bx': 'speed'}, (1905, 1200), 1, 'light', errs)
    pg.click('[data-act="localon"]'); pg.wait_for_timeout(3500); settle(pg)
    out[f'{tag}:local'] = {**state_of(pg), 'L.on': pg.evaluate('L.on')}
    out[f'{tag}:local_png'] = pg.screenshot()
    ctx.close()
    # dots chart: hover, pin, wheel zoom
    ctx, pg = open_page(b, base, {}, (1905, 1080), 1, 'light', errs)
    pg.mouse.move(900, 450); pg.wait_for_timeout(600); out[f'{tag}:dots_hover'] = state_of(pg)
    pg.mouse.click(900, 450); pg.wait_for_timeout(1200); out[f'{tag}:dots_click'] = state_of(pg)
    pg.mouse.move(700, 400); pg.mouse.wheel(0, -400); pg.wait_for_timeout(2500); settle(pg); out[f'{tag}:dots_zoom'] = state_of(pg)
    out[f'{tag}:dots_zoom_png'] = pg.screenshot()
    ctx.close()
    return out


def suite_studio(b, base, errs, only=None):
    out = {}
    ctx, pg = open_page(b, base, {'bars': True, 'vert': True}, (1905, 1080), 1, 'light', errs)
    out['studio:keys'] = sorted(pg.evaluate('Object.keys(window.StudioBridge)'))
    out['studio:paint'] = sorted(pg.evaluate('Object.keys(Paint.studio)'))
    r = pg.evaluate("""(() => { const B = window.StudioBridge, snap = B.captureState(), f = B.buildFrameScene(snap, 1280, 520, { l: 52, r: 16, t: 14, b: 24 }), sc = f.scene;
      const cv = Paint.studio.createCanvas(1280, 520, 1); Paint.studio.mountBars(cv, sc, null); Paint.studio.renderBarsAt(cv, { dpr: 1, settled: true });
      return { kind: f.kind, panels: sc.panels.length, items: sc.items.length, h: sc.h, w: sc.w, png: cv.toDataURL('image/png') }; })()""")
    png_ = r.pop('png')
    out['studio:frame'] = r
    out['studio:frame_png'] = base64.b64decode(png_.split(',', 1)[1])
    ctx.close()
    return out


def run_suites(base, names, only, flags):
    out, errs = {}, []
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chrome', args=flags)
        for n in names:
            e0 = len(errs)
            res = {'shots': suite_shots, 'glide': suite_glide, 'interact': suite_interact, 'studio': suite_studio}[n](b, base, errs, only)
            out.update(res)
            out[f'errors:{n}'] = errs[e0:]
        b.close()
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--a', required=True); ap.add_argument('--b', required=True)
    ap.add_argument('--only', default='shots,glide,interact,studio')
    ap.add_argument('--fallback', action='store_true', help='WebGL off: the Canvas2D painters')
    ap.add_argument('--views', default='', help='comma list of shot names')
    ap.add_argument('--out', default=str(HERE / 'results' / 'verify'))
    a = ap.parse_args()
    outdir = pathlib.Path(a.out); outdir.mkdir(parents=True, exist_ok=True)
    names = [n for n in a.only.split(',') if n]
    flags = NOGL if a.fallback else SW
    only = set(a.views.split(',')) if a.views else None
    A = run_suites(a.a, names, only, flags)
    B = run_suites(a.b, names, only, flags)
    worst, bad = 0, 0
    for k in sorted(set(A) | set(B)):
        va, vb = A.get(k), B.get(k)
        if isinstance(va, (bytes, bytearray)) or isinstance(vb, (bytes, bytearray)):
            if va is None or vb is None: print(f'{k:44s} MISSING in one build'); bad += 1; continue
            d = diff(png(va), png(vb))
            tag = a.only.replace(',', '+') + ('_nogl' if a.fallback else '')
            if d.get('max', 1) != 0:
                stem = k.replace(':', '_')
                Image.open(io.BytesIO(va)).save(outdir / f'{stem}_A.png'); Image.open(io.BytesIO(vb)).save(outdir / f'{stem}_B.png')
            print(f'{k:44s} {json.dumps(d)}')
            worst = max(worst, d.get('max', 255)); bad += d.get('max', 1) != 0
        else:
            same = va == vb
            print(f'{k:44s} {"same" if same else "DIFFERENT"}' + ('' if same else f'\n    A: {json.dumps(va)[:300]}\n    B: {json.dumps(vb)[:300]}'))
            if not same and not k.startswith('errors:'): bad += 1
    for tag in ('1x', '2x', '1x_dark'):  # a glide that did not move would pass any comparison
        fr = [v for k, v in A.items() if k.startswith(f'glide:{tag}:glide') and isinstance(v, (bytes, bytearray))]
        if fr: print(f'glide:{tag}: {len({hash(bytes(v)) for v in fr})} distinct frames of {len(fr)} (the glide really moves)')
    print(f'\nworst pixel difference (max abs over channels, 0..255): {worst}; items that differ: {bad}')
    (outdir / 'last.json').write_text(json.dumps({'a': a.a, 'b': a.b, 'worst': worst, 'differing': bad}), encoding='utf-8')


if __name__ == '__main__':
    main()
