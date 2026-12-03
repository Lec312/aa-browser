#!/usr/bin/env python3
"""BenchHub frame-cost harness: scripted interactions, per-frame CPU and GPU time, structured (JSON lines) results.

  python -I perf/harness.py --builds base=http://127.0.0.1:8800,work=http://127.0.0.1:8801 \
      --vp 1905x1080 --scenarios pan,pan-wheel,swap,swap-key,dots-zoom,dots-swap,idle --runs 5 --gpu hw --out perf/results/run.jsonl

Hardware GL (the real GPU) must be started under the lease:  gpu run -t benchhub-perf -m 20 -- python -I perf/harness.py ... --gpu hw
Software GL (--gpu sw, SwiftShader) is for functional checks only; its numbers say nothing about a GPU.

Builds are alternated within every run (A, B, A, B ...) so drift hits both. Each record is one scenario on a fresh page:
  cpu_*     JS time inside animation-frame callbacks per painted frame (ms)       gpu_*   EXT_disjoint_timer_query time per painted frame (ms)
  main_*    CDP Performance TaskDuration (all main-thread work) divided by painted frames; script/layout/style the same
  proc_*    CPU seconds the GPU / renderer / browser processes used during the scenario (SystemInfo.getProcessInfo)
  long_*    painted frames whose JS took over 4 / 8 / 16.7 ms
"""
import argparse, json, pathlib, statistics, sys, time, urllib.parse
import numpy as np
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
INJECT = (HERE / 'inject.js').read_text(encoding='utf-8')
STATES = {
    'bars': {"bars": True, "vert": True},
    'bars-time': {"bars": True, "vert": True, "x": "time", "bx": "time"},
    'dots': {},
}


def pct(a, q):
    return float(np.percentile(a, q)) if len(a) else None


def dist(a):
    a = [x for x in a if x is not None]
    if not a:
        return None
    return {'n': len(a), 'mean': float(np.mean(a)), 'median': pct(a, 50), 'p95': pct(a, 95), 'p99': pct(a, 99), 'max': float(max(a)), 'sum': float(sum(a))}


def launch_args(gpu):
    if gpu == 'sw':
        return ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    return ['--ignore-gpu-blocklist']


def open_page(browser, url, state, vp, dpr, count_errors):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=dpr)
    ctx.add_init_script(INJECT)
    pg = ctx.new_page()
    errs = count_errors
    pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'GL Driver' not in m.text else None)
    pg.goto(url + '/index.html#' + urllib.parse.quote(json.dumps(state, separators=(',', ':'))))
    pg.wait_for_selector('#plot canvas, #bars canvas.bar-canvas', state='attached', timeout=20000)
    settle(pg)
    return ctx, pg


def settle(pg, quiet=450, timeout=15000):
    pg.wait_for_function(f'window.__perf && __perf.idleFor({quiet})', polling=100, timeout=timeout)


def visible_tiles(pg):
    return pg.evaluate("""() => { const sh = document.getElementById('shelf').getBoundingClientRect(); const out = [];
        document.querySelectorAll('#tiles .tile').forEach((t, i) => { const r = t.getBoundingClientRect();
          if (r.width > 20 && r.height > 20 && r.left >= sh.left && r.right <= sh.right && r.top >= sh.top && r.bottom <= sh.bottom + 1) out.push([i, r.left + r.width / 2, r.top + r.height / 2]); });
        return out; }""")


def sc_idle(pg, a):
    pg.wait_for_timeout(2000)


def sc_pan(pg, a):
    pg.evaluate("document.getElementById('bars').scrollLeft = 0")
    settle(pg, 300)
    pg.evaluate(f"__perf.pan({a.pan_frames}, {a.pan_step})")


def sc_pan_wheel(pg, a):
    pg.mouse.move(900, 380)
    for i in range(a.wheel_notches):
        pg.mouse.wheel(0, 100)
        pg.wait_for_timeout(a.wheel_gap)
    pg.wait_for_timeout(900)
    for i in range(a.wheel_notches):
        pg.mouse.wheel(0, -100)
        pg.wait_for_timeout(a.wheel_gap)
    pg.wait_for_timeout(900)


def sc_pan_rail(pg, a):
    bx = pg.evaluate("(() => { const r = document.getElementById('railthumb').getBoundingClientRect(), t = document.getElementById('rail').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, t.left, t.right]; })()")
    pg.mouse.move(bx[0], bx[1])
    pg.mouse.down()
    steps = a.rail_steps
    for i in range(steps):
        pg.mouse.move(bx[0] + (bx[3] - bx[0] - 40) * (i + 1) / steps, bx[1])
        pg.wait_for_timeout(16)
    for i in range(steps):
        pg.mouse.move(bx[3] - 20 - (bx[3] - bx[2] - 40) * (i + 1) / steps, bx[1])
        pg.wait_for_timeout(16)
    pg.mouse.up()
    pg.wait_for_timeout(400)


def sc_swap(pg, a):
    n = 0
    for k in range(a.swaps):
        tiles = visible_tiles(pg)
        if len(tiles) < 3:
            break
        _, x, y = tiles[(k * 3 + 1) % len(tiles)]
        pg.mouse.click(x, y)
        n += 1
        pg.wait_for_timeout(a.swap_gap)


def sc_swap_key(pg, a):
    pg.mouse.move(5, 5)
    for k in range(a.swaps):
        pg.keyboard.press('ArrowRight' if k < a.swaps // 2 else 'ArrowLeft')
        pg.wait_for_timeout(a.swap_gap)


def sc_dots_zoom(pg, a):
    box = pg.evaluate("(() => { const r = document.getElementById('plot').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
    bx, by, bw, bh = box
    plan = [(0.15, 0.25, 0.65, 0.8), (0.2, 0.2, 0.7, 0.75), None, (0.4, 0.1, 0.9, 0.6), (0.1, 0.4, 0.5, 0.9), None, (0.3, 0.3, 0.8, 0.8), None]
    for p in plan[: a.zooms]:
        if p is None:
            pg.mouse.dblclick(bx + bw * 0.5, by + bh * 0.5)
        else:
            x0, y0, x1, y1 = bx + bw * p[0], by + bh * p[1], bx + bw * p[2], by + bh * p[3]
            pg.mouse.move(x0, y0); pg.mouse.down()
            for s in range(1, 7):
                pg.mouse.move(x0 + (x1 - x0) * s / 6, y0 + (y1 - y0) * s / 6)
                pg.wait_for_timeout(16)
            pg.mouse.up()
        pg.wait_for_timeout(a.swap_gap)


def sc_dots_scrub(pg, a):
    pg.mouse.move(900, 420)
    for k in range(a.swaps):
        pg.mouse.wheel(0, 100)
        pg.wait_for_timeout(a.swap_gap // 2)


SCENARIOS = {
    'idle': ('bars', sc_idle), 'pan': ('bars', sc_pan), 'pan-wheel': ('bars', sc_pan_wheel), 'pan-rail': ('bars', sc_pan_rail),
    'swap': ('bars', sc_swap), 'swap-key': ('bars', sc_swap_key),
    'swap-time': ('bars-time', sc_swap),
    'dots-zoom': ('dots', sc_dots_zoom), 'dots-swap': ('dots', sc_swap), 'dots-scrub': ('dots', sc_dots_scrub), 'dots-key': ('dots', sc_swap_key),
}
PROFILE = [  # page functions timed in a --profile pass (inclusive times; nested calls count in their callers too)
    ('window', 'render'), ('window', 'renderGraphs'), ('window', 'renderGrid'), ('window', 'drawLarge'), ('window', 'drawBars'), ('window', 'makeBarScene'),
    ('window', 'prepareStage'), ('window', 'paintRail'), ('window', 'placeRail'), ('window', 'drawNear'), ('window', 'drawArrows'), ('window', 'fadeAll'),
    ('window', 'bigChart'), ('window', 'chartOf'), ('window', 'buildTiles'), ('window', 'drawStepper'), ('window', 'fitLegend'), ('window', 'save'), ('window', 'announce'),
    ('window', 'wrapName'), ('window', 'fitName'), ('window', 'plot'), ('window', 'settleBars'), ('window', 'takeDims'), ('window', 'syncMenu'), ('window', 'showSplit'),
    ('Paint', 'mountBars'), ('Paint', 'scrollBars'), ('Paint', 'mount'), ('Paint', 'places'), ('Paint', 'glide'), ('UX', 'glide'), ('UX', 'places'), ('Chart', 'draw'), ('Chart', 'frontier'),
]


def summarize_profile(profile, top=30):
    """CDP CPU profile -> self and inclusive ms per function (name@file:line), biggest first."""
    nodes = {n['id']: n for n in profile['nodes']}
    parent = {}
    for n in profile['nodes']:
        for c in n.get('children', []):
            parent[c] = n['id']
    self_us, incl_us = {}, {}
    key = lambda n: f"{n['callFrame']['functionName'] or '(anon)'}@{(n['callFrame']['url'] or '').rsplit('/', 1)[-1]}:{n['callFrame']['lineNumber'] + 1}"
    for nid, dt in zip(profile['samples'], profile['timeDeltas']):
        k = key(nodes[nid])
        self_us[k] = self_us.get(k, 0) + dt
        seen = set()
        cur = nid
        while cur is not None:
            kk = key(nodes[cur])
            if kk not in seen:
                incl_us[kk] = incl_us.get(kk, 0) + dt
                seen.add(kk)
            cur = parent.get(cur)
    skip = {'(idle)', '(program)', '(root)', '(garbage collector)'}
    rows = [(k, v / 1000, incl_us.get(k, 0) / 1000) for k, v in self_us.items()]
    rows.sort(key=lambda r: -r[1])
    gc = self_us.get('(garbage collector)@:1', 0) / 1000
    return {'self': [{'fn': k, 'self_ms': round(a, 2), 'incl_ms': round(b, 2)} for k, a, b in rows if k.split('@')[0] not in skip][:top],
            'idle_ms': round(self_us.get('(idle)@:1', 0) / 1000, 1), 'program_ms': round(self_us.get('(program)@:1', 0) / 1000, 1), 'gc_ms': round(gc, 1)}


def run_scenario(br, cdp_browser, build, url, scen, a, vp, dpr, run):
    state_key, fn = SCENARIOS[scen]
    errs = []
    ctx, pg = open_page(br, url, STATES[state_key], vp, dpr, errs)
    cdp = ctx.new_cdp_session(pg)
    cdp.send('Performance.enable')
    if a.profile:
        # Paint, UX and Chart are top-level consts (not window properties): reach them by bare name inside the page
        pg.evaluate("(list) => { const objs = { window, Paint, UX, Chart }; for (const [o, n] of list) { const obj = objs[o]; if (obj) __perf.wrap(obj, n, o === 'window' ? n : o + '.' + n); } }", PROFILE)
    if a.pre_js:
        pg.evaluate(a.pre_js)  # diagnostics: e.g. stub out a stage to see what the rest costs
    pg.wait_for_timeout(300)
    m0 = {x['name']: x['value'] for x in cdp.send('Performance.getMetrics')['metrics']}
    p0 = {(p['type'], p['id']): p['cpuTime'] for p in cdp_browser.send('SystemInfo.getProcessInfo')['processInfo']}
    if a.cpuprofile:
        cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 100}); cdp.send('Profiler.start')
    pg.evaluate(f"__perf.start({'true' if a.count else 'false'}, {'true' if a.detail else 'false'})")
    wall0 = time.time()
    fn(pg, a)
    settle(pg, 500, 20000)
    res = pg.evaluate("__perf.stop()")
    prof = summarize_profile(cdp.send('Profiler.stop')['profile']) if a.cpuprofile else None
    wall = time.time() - wall0
    m1 = {x['name']: x['value'] for x in cdp.send('Performance.getMetrics')['metrics']}
    p1 = {(p['type'], p['id']): p['cpuTime'] for p in cdp_browser.send('SystemInfo.getProcessInfo')['processInfo']}
    info = pg.evaluate("({ renderer: (() => { try { const gl = document.createElement('canvas').getContext('webgl2'); const d = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(d.UNMASKED_RENDERER_WEBGL); } catch { return 'n/a'; } })(), canvas: (() => { const c = document.querySelector('#bars canvas.bar-canvas, #plot canvas'); return c ? [c.width, c.height] : null; })(), tiles: document.querySelectorAll('#tiles .tile').length, S: JSON.stringify({ y: S.y, x: S.x, bars: S.bars, bars3: S.bars3, priceBars: S.priceBars }) })")
    frames = res['frames']
    drawn = [f for f in frames if f['drew']]
    gpu = [f['gpu'] for f in drawn if f['gpu'] is not None and not f['dis']]
    d = lambda k: (m1.get(k, 0) - m0.get(k, 0)) * 1000
    nd = max(1, len(drawn))
    procs = {}
    for k, v in p1.items():
        procs[k[0]] = procs.get(k[0], 0) + (v - p0.get(k, 0))
    rec = {
        'build': build, 'scenario': scen, 'run': run, 'vp': f'{vp[0]}x{vp[1]}', 'dpr': dpr, 'gpu_mode': a.gpu, 'ts': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'frames_raf': len(frames), 'frames_drawn': len(drawn), 'wall_s': round(wall, 2), 'renderer': info['renderer'], 'canvas': info['canvas'], 'tiles': info['tiles'], 'state': info['S'],
        'cpu': dist([f['cpu'] for f in drawn]), 'cpu_all': dist([f['cpu'] for f in frames]),
        'gpu': dist(gpu),
        'long4': sum(1 for f in drawn if f['cpu'] > 4), 'long8': sum(1 for f in drawn if f['cpu'] > 8), 'long16': sum(1 for f in drawn if f['cpu'] > 16.7),
        'main_task_ms': d('TaskDuration'), 'main_script_ms': d('ScriptDuration'), 'main_layout_ms': d('LayoutDuration'), 'main_style_ms': d('RecalcStyleDuration'),
        'layouts': m1.get('LayoutCount', 0) - m0.get('LayoutCount', 0), 'styles': m1.get('RecalcStyleCount', 0) - m0.get('RecalcStyleCount', 0),
        'main_per_drawn_ms': d('TaskDuration') / nd,
        'proc_cpu_ms': {k: round(v * 1000, 1) for k, v in procs.items()},
        'gpu_proc_per_drawn_ms': procs.get('GPU', 0) * 1000 / nd,
        'longtasks': res['longtasks'], 'errors': errs[:5],
        'marks': [{'type': mk['type'], 'sync_ms': mk['dt'], 'to_frame_ms': next(((f['t0'] + f['cpu']) - mk['t0'] for f in frames if f['t0'] >= mk['t0']), None)} for mk in res['marks'] if mk['type'] in ('click', 'keydown')],
    }
    if a.count:
        keys = {}
        for f in drawn:
            for k, v in (f['gl'] or {}).items():
                keys.setdefault(k, []).append(v)
        rec['gl_per_drawn'] = {k: round(sum(v) / nd, 2) for k, v in keys.items()}
        rec['gl_max'] = {k: max(v) for k, v in keys.items()}
    if a.profile:
        rec['fn'] = {k: {'n': v['n'], 'total_ms': round(v['total'], 2), 'max_ms': round(v['max'], 2), 'median_ms': round(float(np.median(v['all'])), 3) if v['all'] else 0} for k, v in res['fn'].items() if v['n']}
    if a.detail:
        by = {}
        for f in drawn:
            seen = {}
            for dd in f.get('det') or []:
                if dd['ms'] is None: continue
                e = seen.setdefault(dd['l'], [0.0, 0, 0])
                e[0] += dd['ms']; e[1] += 1; e[2] += dd['n']
            for l, (ms, n, inst) in seen.items():
                by.setdefault(l, []).append((ms, n, inst))
        rec['gpu_pass'] = {l: {'ms_per_frame_mean': round(float(np.mean([x[0] for x in v])), 4), 'ms_per_frame_median': round(float(np.median([x[0] for x in v])), 4),
                               'p95': round(float(np.percentile([x[0] for x in v], 95)), 4), 'calls_per_frame': round(float(np.mean([x[1] for x in v])), 2), 'instances_per_frame': round(float(np.mean([x[2] for x in v])), 1)} for l, v in by.items()}
    if prof:
        rec['cpuprofile'] = prof
    if a.raw:
        rec['raw'] = {'cpu': [round(f['cpu'], 3) for f in drawn], 'gpu': [round(g, 4) for g in gpu], 'drawn_ts': [round(f['t0'], 1) for f in drawn]}
    ctx.close()
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--builds', required=True, help='name=url,name=url')
    ap.add_argument('--scenarios', default='pan,swap,dots-zoom')
    ap.add_argument('--vp', default='1905x1080')
    ap.add_argument('--dpr', type=float, default=1)
    ap.add_argument('--runs', type=int, default=3)
    ap.add_argument('--gpu', default='hw', choices=['hw', 'sw'])
    ap.add_argument('--out', default=str(HERE / 'results' / 'run.jsonl'))
    ap.add_argument('--count', action='store_true', help='count GL calls per frame (separate pass: counting costs CPU)')
    ap.add_argument('--profile', action='store_true', help='time page functions (inclusive); separate pass')
    ap.add_argument('--pre-js', default='', help='JS evaluated in the page after load, before measuring (diagnostics)')
    ap.add_argument('--detail', action='store_true', help='GPU time per pass type (a query around every draw/clear): a separate pass')
    ap.add_argument('--cpuprofile', action='store_true', help='CDP sampling CPU profile of the scenario (self/inclusive ms per function)')
    ap.add_argument('--raw', action='store_true', help='keep per-frame arrays in the records')
    ap.add_argument('--pan-frames', type=int, default=360)
    ap.add_argument('--pan-step', type=float, default=42)
    ap.add_argument('--wheel-notches', type=int, default=30)
    ap.add_argument('--wheel-gap', type=int, default=40)
    ap.add_argument('--rail-steps', type=int, default=90)
    ap.add_argument('--swaps', type=int, default=12)
    ap.add_argument('--swap-gap', type=int, default=900)
    ap.add_argument('--zooms', type=int, default=8)
    a = ap.parse_args()
    builds = [b.split('=', 1) for b in a.builds.split(',')]
    vp = tuple(int(v) for v in a.vp.split('x'))
    out = pathlib.Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        br = p.chromium.launch(channel='chrome', args=launch_args(a.gpu))
        cdp_browser = br.new_browser_cdp_session()
        with out.open('a', encoding='utf-8') as fh:
            for scen in a.scenarios.split(','):
                for run in range(a.runs):
                    for name, url in (builds if run % 2 == 0 else builds[::-1]):
                        try:
                            rec = run_scenario(br, cdp_browser, name, url, scen, a, vp, a.dpr, run)
                        except Exception as e:  # keep the sweep going; the failure is a record too
                            rec = {'build': name, 'scenario': scen, 'run': run, 'vp': a.vp, 'error': repr(e)}
                        fh.write(json.dumps(rec) + '\n'); fh.flush()
                        c, g = rec.get('cpu'), rec.get('gpu')
                        print(f"{name:6s} {scen:10s} run{run} drawn={rec.get('frames_drawn')} cpu med/p95={c and round(c['median'], 2)}/{c and round(c['p95'], 2)} "
                              f"gpu med/p95={g and round(g['median'], 3)}/{g and round(g['p95'], 3)} main/frame={rec.get('main_per_drawn_ms') and round(rec['main_per_drawn_ms'], 2)} err={rec.get('error') or rec.get('errors')}", flush=True)
        br.close()


if __name__ == '__main__':
    main()
