#!/usr/bin/env python3
"""Where two screenshots differ: python -I perf/diffview.py A.png B.png out.png [--thresh 8] [--pad 12]
Writes the bounding box of the differing pixels (cut to the first 900 px wide), A above B, and prints where they are."""
import sys, numpy as np
from PIL import Image
a_p, b_p, out = sys.argv[1:4]
thr = int(sys.argv[sys.argv.index('--thresh') + 1]) if '--thresh' in sys.argv else 8
pad = int(sys.argv[sys.argv.index('--pad') + 1]) if '--pad' in sys.argv else 12
A = np.asarray(Image.open(a_p).convert('RGB'), dtype=np.int16); B = np.asarray(Image.open(b_p).convert('RGB'), dtype=np.int16)
d = np.abs(A - B).max(axis=2); ys, xs = np.nonzero(d > thr)
if not len(xs): print('no pixel above', thr); sys.exit()
y0, y1, x0, x1 = max(0, ys.min() - pad), min(A.shape[0], ys.max() + pad), max(0, xs.min() - pad), min(A.shape[1], xs.max() + pad)
x1 = min(x1, x0 + 900)
print(f'{len(xs)} px over {thr}; bbox x {xs.min()}..{xs.max()} y {ys.min()}..{ys.max()} of {A.shape[1]}x{A.shape[0]}')
c = lambda im: Image.fromarray(im[y0:y1, x0:x1].astype(np.uint8))
a, b = c(A), c(B)
im = Image.new('RGB', (a.width, a.height * 2 + 6), 'red'); im.paste(a, (0, 0)); im.paste(b, (0, a.height + 6)); im.save(out)
