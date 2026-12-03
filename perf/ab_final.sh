#!/bin/sh
# the delivery A/B: sh perf/ab_final.sh name=url,name=url [tag] [runs]
# every scenario at the two viewports (1x), then the denser screens a weaker GPU's budget stands in for. Under `gpu run --perf`: it times things.
B=$1; T=${2:-final}; R=${3:-6}
S=pan,pan-wheel,pan-rail,swap,swap-key,dots-zoom,dots-swap
python -I perf/harness.py --builds $B --scenarios $S --runs $R --gpu hw --vp 1905x1080 --raw --out perf/results/${T}_1905x1080.jsonl
python -I perf/harness.py --builds $B --scenarios $S --runs $R --gpu hw --vp 1366x768 --raw --out perf/results/${T}_1366x768.jsonl
python -I perf/harness.py --builds $B --scenarios pan,swap,swap-key,dots-swap --runs 3 --gpu hw --vp 1905x1080 --dpr 2 --raw --out perf/results/${T}_1905x1080_dpr2.jsonl
