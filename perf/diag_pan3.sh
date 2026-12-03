#!/bin/sh
URL=${1:-http://127.0.0.1:8800}; OUT=${2:-perf/results/diag_pan3.jsonl}
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='v0'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='tile-contain'; for (const t of document.querySelectorAll('#tiles .tile')) t.style.contain='layout paint style'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='shelf-contain'; document.getElementById('shelf').style.contain='layout paint style'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='bars-contain+rail-wc'; document.getElementById('bars').style.contain='layout paint style'; document.getElementById('railthumb').style.willChange='translate'"
python -I perf/harness.py --builds base=$URL --scenarios pan --runs 3 --gpu hw --out $OUT --pre-js "window.__v='all'; for (const t of document.querySelectorAll('#tiles .tile')) t.style.contain='layout paint style'; document.getElementById('shelf').style.contain='layout paint style'; document.getElementById('bars').style.contain='layout paint style'; document.getElementById('railthumb').style.willChange='translate'"
