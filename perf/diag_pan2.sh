#!/bin/sh
URL=${1:-http://127.0.0.1:8800}; OUT=${2:-perf/results/diag_pan2.jsonl}
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='v0'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='io-off'; watcher.disconnect(); farWatcher.disconnect()"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='tiles-none'; document.getElementById('tiles').style.display='none'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='rail-hide+nopaint'; document.getElementById('rail').style.display='none'; Paint.scrollBars = () => {}"
python -I perf/trace.py --url $URL --scenario pan --pre-js "Paint.scrollBars = () => {}" --top 14 > perf/results/trace_nopaint.txt 2>&1
