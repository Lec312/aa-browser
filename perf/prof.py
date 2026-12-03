#!/usr/bin/env python3
"""Print the CPU-profile hot spots of harness records: python -I perf/prof.py file.jsonl [scenario] [top]"""
import json, sys
f = sys.argv[1]
only = sys.argv[2] if len(sys.argv) > 2 else None
top = int(sys.argv[3]) if len(sys.argv) > 3 else 18
for l in open(f, encoding='utf-8'):
    r = json.loads(l)
    if 'cpuprofile' not in r or (only and r['scenario'] != only):
        continue
    p = r['cpuprofile']
    print(f"\n== {r['build']} {r['scenario']} run{r['run']} {r['vp']}  drawn={r['frames_drawn']} raf={r['frames_raf']}  idle={p['idle_ms']}ms program={p['program_ms']}ms gc={p['gc_ms']}ms")
    for e in p['self'][:top]:
        print(f"   self {e['self_ms']:8.2f}  incl {e['incl_ms']:8.2f}  {e['fn']}")
