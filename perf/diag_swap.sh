#!/bin/sh
# where a swap's GPU time goes: per-pass and upload timers, GL call counts; and a CPU profile of pan on the working copy
URL=${1:-http://127.0.0.1:8801}; OUT=${2:-perf/results/diag_swap.jsonl}
python -I perf/harness.py --builds work=$URL --scenarios swap --runs 3 --gpu hw --detail --out $OUT
python -I perf/harness.py --builds work=$URL --scenarios swap --runs 3 --gpu hw --count --out $OUT
python -I perf/harness.py --builds work=$URL --scenarios pan --runs 3 --gpu hw --count --out $OUT
python -I perf/harness.py --builds work=$URL --scenarios pan --runs 3 --gpu hw --cpuprofile --out $OUT
