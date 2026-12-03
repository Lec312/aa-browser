# perf: frame-cost harness for BenchHub

Scripted, repeatable scenarios on fixed viewports, per-frame CPU and GPU time, JSON-lines logs, and a parity checker. Nothing here ships:
`pack.py` publishes an explicit list of files, and `perf/` is not on it.

Needs Python 3 with `playwright` (Chrome channel), `numpy` and `pillow`. Serve each build you compare on its own port; `serve.py` is a static
server with a deep listen queue (http.server's backlog of 5 loses scripts under a burst of requests on Windows, and a run that lost a script
says nothing about the page):

    python -I perf/serve.py DIR 8800 &          # a copy of the old build
    python -I perf/serve.py . 8801 &            # this checkout

## Timing runs

Real-GPU runs go through the lease, and a run that *times* something is a `--perf` run (it runs alone on the GPU, once it is quiet):

    gpu run --perf -t benchhub-ab -m 60 -- python -I perf/harness.py \
        --builds base=http://127.0.0.1:8800,work=http://127.0.0.1:8801 \
        --scenarios pan,pan-wheel,pan-rail,swap,swap-key,dots-zoom,dots-swap --vp 1905x1080 --runs 6 --gpu hw --raw --out perf/results/ab.jsonl
    python -I perf/report.py perf/results/ab.jsonl [--fn] [--gl]

`perf/ab_final.sh` is the whole delivery matrix (both viewports, then 2x density) and `perf/ab_dpr.sh` the dense-screen part. Builds are
alternated within every round (A, B, A, B ...), so drift on the machine hits all of them, and every record is one scenario on a fresh page.

| scenario | what it does |
|---|---|
| `pan` | the standing bars scrolled by script, one 42 px step per frame, bouncing end to end (360 frames) |
| `pan-wheel` | 30 wheel notches (the app's own spring carries them) |
| `pan-rail` | the rail's thumb dragged back and forth |
| `swap` | 12 clicks on shelf tiles, 900 ms apart: the bars glide to the next benchmark, blur and all |
| `swap-key` | the same with the arrow keys |
| `dots-zoom`, `dots-swap`, `dots-scrub`, `dots-key` | the dots chart: wheel zoom, tile clicks, a drag, arrow keys |
| `idle` | nothing: the cost of a page at rest |

What a record holds (`--raw` also keeps the per-frame arrays, which `report.py` pools over runs for medians and p95):

* `cpu_*`: JS time inside animation-frame callbacks per painted frame (ms). `long4/8/16`: painted frames whose JS took over 4 / 8 / 16.7 ms.
* `gpu_*`: `EXT_disjoint_timer_query_webgl2` around the GL work the page queued in a frame.
* `main_*`: CDP `TaskDuration` of the main thread divided by painted frames (script, layout and style separately), i.e. what the page *and the
  browser's frame pipeline in its process* cost.
* `proc_cpu_ms`, `gpu_proc_per_drawn_ms`: CPU time of the browser / renderer / GPU processes over the scenario (`SystemInfo.getProcessInfo`).
  The GPU process's CPU is the nearest thing to "what a frame costs the graphics side" that does not depend on one machine's clocks.
* `marks`: for the input scenarios, how long each handler ran (`sync_ms`) and when the frame it caused had its JS done (`to_frame_ms`).

Diagnostic passes (each changes what it measures, so each is its own run and none is mixed into the numbers above):

* `--detail`: a timer query around every draw, clear and upload, labelled by program (`gpu_pass`). The sum of the passes is the GPU's own work;
  the frame query also spans waits, so the two disagree on purpose.
* `--count`: every GL call counted per frame (`gl_per_drawn`): uploads, draws, instances, binds.
* `--profile`: page functions timed (inclusive). `--cpuprofile`: a CDP sampling profile (self time per function).
* `--dpr 2` / `--dpr 3`: a denser screen. A weaker GPU has the same work on a bigger budget, so this is the stand-in for one.

`trace.py` records a Chrome trace of one scenario and sums it per process, thread and event; `atlas_probe.py` logs every sprite upload;
`floor.py` / `floor.html` is a page that only clears a canvas (what the browser costs before the page draws); `slices.py` / `slices.html` is the
multi-slice blur pattern on its own, against slice count and size.

## Parity

    python -I perf/verify.py --a http://127.0.0.1:8800 --b http://127.0.0.1:8801 --only shots,glide,interact,studio
    python -I perf/verify.py --a ... --b ... --only shots,interact --fallback     # WebGL off: the Canvas2D painters

Software GL (SwiftShader) is deterministic, so two builds fed the same inputs must give the same pixels, and the comparison is numeric (max and
mean absolute difference per channel, number of pixels that differ). `glide` renders frames in the middle of a glide through the export
studio's own entry points (`Paint.studio.renderBarsAt` with an explicit time), so the springs and the blur are compared, not just the end state.
Run the base against itself once to see what is timing noise (the shelf's thumbnails paint lazily; a toast dismisses itself on a timer).
Differing pixels are written to `perf/results/verify*/` and `diffview.py A.png B.png out.png` cuts the region out side by side.

## Reading the numbers

* The machine's GPU is fast and sits at low clocks under a light load: its *draws* are microseconds. What a page costs it shows up as uploads,
  waits and the GPU process's CPU, and at 2x and 3x as real pixel work. Look at all of `gpu_*`, `gpu_pass` and `gpu_proc_per_drawn_ms`.
* About a millisecond of every frame's main-thread time is the browser's frame pipeline (an empty scrolling page with one canvas costs 1.1 ms),
  so `main_per_drawn_ms` has a floor that no change to the page's own code goes under.
* A run is dropped from `report.py` if the page threw (a server hiccup, usually); the console's other errors are listed per run.

## Rules that keep a comparison honest

* Serve builds with `perf/serve.py`, not `python -m http.server` (its listen backlog of 5 loses scripts under a burst of requests, and the page then throws "DATA is not defined").
* Time with `gpu run --perf` (alone on the GPU); judge pixels in software GL with `verify.py`. A different GPU, or a lease shared with another project's jobs, moves the timer-query numbers.
* Sprites that go to the GL atlas are made on software canvases only when they are plain text without a halo (`makeTextSprite`); stroked, rotated and haloed text rasterises differently there and fails the pixel check. That change is only a gain together with the 4096 square atlas: on a dense screen the small atlas wraps mid-frame and every software sprite is uploaded again.
* The frame timer query must end in a microtask, not at the next frame, or it counts the compositor's work too.
* A settled screenshot is only comparable once every logo is in and the shelf's thumbnails have finished (they paint a few at a time); `verify.py` loads all logos first, and a differing shelf strip that is gone six seconds later is timing, not a difference.
* Run the checker's own baseline once (build against itself) to see what is noise before reading a difference.
