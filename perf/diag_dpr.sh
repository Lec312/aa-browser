#!/bin/sh
# GPU cost against pixel count: swap and pan at 1x, 2x, 3x (a weaker GPU's budget is a bigger canvas), frame timer and per-pass timers
URL=${1:-http://127.0.0.1:8801}; OUT=${2:-perf/results/diag_dpr.jsonl}
for d in 1 2 3; do
  python -I perf/harness.py --builds work=$URL --scenarios swap,pan --runs 3 --gpu hw --dpr $d --out $OUT
  python -I perf/harness.py --builds work=$URL --scenarios swap --runs 3 --gpu hw --dpr $d --detail --out $OUT
done
