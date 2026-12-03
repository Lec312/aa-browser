#!/usr/bin/env python3
"""Summarise harness JSONL: python -I perf/report.py perf/results/a.jsonl [more.jsonl ...] [--fn] [--gl]
Per scenario and build: runs, painted frames, and (pooled over runs when --raw frames are present, else the median of the runs' figures)
CPU ms per painted frame (median / p95), GPU ms per painted frame (median / p95), main-thread ms per painted frame, long-frame counts."""
import json, sys, collections
import numpy as np

args = [a for a in sys.argv[1:] if not a.startswith('--')]
flags = {a for a in sys.argv[1:] if a.startswith('--')}
rows = [json.loads(l) for f in args for l in open(f, encoding='utf-8') if l.strip()]
rows = [r for r in rows if 'error' not in r and r.get('cpu') and not any('PAGEERR' in str(e) for e in r.get('errors', []))]  # a run that failed to load (a server hiccup) says nothing about the page
groups = collections.OrderedDict()
for r in rows:
    groups.setdefault((r['scenario'], r['vp'], r.get('dpr', 1), r['gpu_mode']), collections.OrderedDict()).setdefault(r['build'], []).append(r)


def pooled(rs, key):
    arr = [x for r in rs for x in (r.get('raw') or {}).get(key, [])]
    return arr


def med(a): return float(np.median(a)) if len(a) else float('nan')
def p95(a): return float(np.percentile(a, 95)) if len(a) else float('nan')


for (scen, vp, dpr, mode), builds in groups.items():
    print(f'\n== {scen}  {vp} @{dpr}x  [{mode}]')
    print(f"{'build':8s} {'runs':>4s} {'drawn':>6s} | {'cpu med':>8s} {'cpu p95':>8s} {'cpu sum':>8s} | {'gpu med':>8s} {'gpu p95':>8s} {'gpu sum':>8s} | {'main/fr':>8s} {'main tot':>9s} | {'>4':>4s} {'>8':>4s} {'>16':>4s} | {'gpuproc/fr':>10s}")
    for b, rs in builds.items():
        cpu_p, gpu_p = pooled(rs, 'cpu'), pooled(rs, 'gpu')
        cm = med(cpu_p) if cpu_p else med([r['cpu']['median'] for r in rs])
        cp = p95(cpu_p) if cpu_p else med([r['cpu']['p95'] for r in rs])
        gm = med(gpu_p) if gpu_p else med([r['gpu']['median'] for r in rs if r.get('gpu')])
        gp = p95(gpu_p) if gpu_p else med([r['gpu']['p95'] for r in rs if r.get('gpu')])
        n = np.median([r['frames_drawn'] for r in rs])
        cs = np.median([r['cpu']['sum'] for r in rs]); gs = np.median([r['gpu']['sum'] for r in rs if r.get('gpu')] or [float('nan')])
        mf = np.median([r['main_per_drawn_ms'] for r in rs]); mt = np.median([r['main_task_ms'] for r in rs])
        l = [np.median([r[k] for r in rs]) for k in ('long4', 'long8', 'long16')]
        gp_ = np.median([r['gpu_proc_per_drawn_ms'] for r in rs])
        print(f'{b:8s} {len(rs):4d} {n:6.0f} | {cm:8.3f} {cp:8.3f} {cs:8.1f} | {gm:8.3f} {gp:8.3f} {gs:8.1f} | {mf:8.3f} {mt:9.1f} | {l[0]:4.0f} {l[1]:4.0f} {l[2]:4.0f} | {gp_:10.3f}')
    if 'swap' in scen or 'key' in scen or 'dots' in scen:
        for b, rs in builds.items():
            sync = [m['sync_ms'] for r in rs for m in r['marks']]
            to = [m['to_frame_ms'] for r in rs for m in r['marks'] if m['to_frame_ms'] is not None]
            if sync:
                print(f"   {b:8s} input handler sync ms: median {med(sync):.2f} p95 {p95(sync):.2f} max {max(sync):.2f} | input->frame JS done: median {med(to):.2f} p95 {p95(to):.2f}   (n={len(sync)})")
    if '--gl' in flags:
        for b, rs in builds.items():
            gl = collections.defaultdict(list)
            for r in rs:
                for k, v in (r.get('gl_per_drawn') or {}).items(): gl[k].append(v)
            if gl: print(f'   gl/frame {b}: ' + ', '.join(f'{k}={np.median(v):.1f}' for k, v in sorted(gl.items()) if np.median(v) > 0))
    if '--fn' in flags:
        for b, rs in builds.items():
            fn = collections.defaultdict(lambda: [0, 0.0, 0.0])
            for r in rs:
                for k, v in (r.get('fn') or {}).items():
                    fn[k][0] += v['n']; fn[k][1] += v['total_ms']; fn[k][2] = max(fn[k][2], v['max_ms'])
            if fn:
                print(f'   profile {b} (inclusive, summed over {len(rs)} runs): ' + '; '.join(f'{k} n={v[0]} avg={v[1] / v[0]:.2f} max={v[2]:.1f}' for k, v in sorted(fn.items(), key=lambda kv: -kv[1][1])[:16]))
