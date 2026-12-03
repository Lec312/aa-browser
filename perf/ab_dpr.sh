#!/bin/sh
# the same A/B at denser screens: sh perf/ab_dpr.sh name=url,name=url [runs]
B=$1; R=${2:-4}
for d in 1.5 2 3; do
  python -I perf/harness.py --builds $B --scenarios pan,swap,swap-key,dots-swap --runs $R --gpu hw --dpr $d --raw --out perf/results/ab_dpr_$d.jsonl
done
