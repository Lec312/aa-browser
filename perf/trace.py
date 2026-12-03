#!/usr/bin/env python3
"""Chrome trace of one scenario, summarised per process/thread/event: where the CPU goes outside our own JS.
  gpu run -t benchhub-trace -m 10 -- python -I perf/trace.py --url http://127.0.0.1:8800 --scenario pan [--pre-js "..."] [--top 25]"""
import argparse, collections, json, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import harness
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--url', required=True)
ap.add_argument('--scenario', default='pan')
ap.add_argument('--vp', default='1905x1080')
ap.add_argument('--dpr', type=float, default=1)
ap.add_argument('--pre-js', default='')
ap.add_argument('--top', type=int, default=22)
ap.add_argument('--cats', default='toplevel,gpu,viz,cc,disabled-by-default-gpu.service,blink,benchmark,devtools.timeline,gpu.angle')
ap.add_argument('--out', default=str(pathlib.Path(__file__).parent / 'results' / 'trace.json'))
a = ap.parse_args()
# the harness' scenario functions read these knobs
class A: pass
args = A()
args.pan_frames, args.pan_step, args.wheel_notches, args.wheel_gap, args.rail_steps, args.swaps, args.swap_gap, args.zooms = 360, 42, 30, 40, 90, 12, 900, 8
vp = tuple(int(v) for v in a.vp.split('x'))
state_key, fn = harness.SCENARIOS[a.scenario]
with sync_playwright() as p:
    br = p.chromium.launch(channel='chrome', args=harness.launch_args('hw'))
    errs = []
    ctx, pg = harness.open_page(br, a.url, harness.STATES[state_key], vp, a.dpr, errs)
    if a.pre_js:
        pg.evaluate(a.pre_js)
    pg.wait_for_timeout(300)
    br.start_tracing(page=pg, path=a.out, categories=a.cats.split(','))
    pg.evaluate("__perf.start(false)")
    fn(pg, args)
    harness.settle(pg, 500, 20000)
    res = pg.evaluate("__perf.stop()")
    br.stop_tracing()
    ctx.close(); br.close()
nframes = sum(1 for f in res['frames'] if f['drew'])
ev = json.loads(pathlib.Path(a.out).read_text(encoding='utf-8'))
events = ev['traceEvents'] if isinstance(ev, dict) else ev
pname, tname = {}, {}
for e in events:
    if e.get('ph') == 'M':
        if e['name'] == 'process_name': pname[e['pid']] = e['args']['name']
        elif e['name'] == 'thread_name': tname[(e['pid'], e['tid'])] = e['args']['name']
tot = collections.defaultdict(lambda: [0.0, 0])
stack = collections.defaultdict(list)
for e in events:
    ph = e.get('ph')
    if ph == 'X':
        k = (pname.get(e['pid'], e['pid']), tname.get((e['pid'], e['tid']), e['tid']), e['name'])
        tot[k][0] += e.get('dur', 0); tot[k][1] += 1
    elif ph == 'B':
        stack[(e['pid'], e['tid'])].append(e)
    elif ph == 'E':
        st = stack[(e['pid'], e['tid'])]
        if st:
            b = st.pop()
            k = (pname.get(b['pid'], b['pid']), tname.get((b['pid'], b['tid']), b['tid']), b['name'])
            tot[k][0] += e['ts'] - b['ts']; tot[k][1] += 1
print(f'{a.scenario}: painted frames {nframes}; per-frame = total / {max(1, nframes)}')
for proc in sorted({k[0] for k in tot}):
    rows = sorted(((k, v) for k, v in tot.items() if k[0] == proc), key=lambda kv: -kv[1][0])
    # only the biggest thread-level groups
    by_thread = collections.defaultdict(float)
    for k, v in rows: by_thread[k[1]] += v[0]
    print(f'\n## {proc}')
    for k, v in rows[: a.top]:
        print(f'   {v[0] / 1000 / max(1, nframes):8.3f} ms/frame  n/frame={v[1] / max(1, nframes):6.2f}   [{k[1]}] {k[2]}')
