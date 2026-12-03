#!/bin/sh
# diagnostic variants of the pan scenario on one build: what each piece of the page costs per frame
URL=${1:-http://127.0.0.1:8800}; OUT=${2:-perf/results/diag_pan.jsonl}
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='v0'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='nopaint'; Paint.scrollBars = () => {}"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='railhide'; document.getElementById('rail').style.display='none'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='railwc'; document.getElementById('railthumb').style.willChange='translate'"
