#!/usr/bin/env python3
"""Packs the site for deploy: python3 pack.py [outdir] [--minify]

The sources stay as they are (open index.html and it runs). This writes a copy that loads with the fewest and
smallest requests, and that a returning visitor mostly does not need the network for:

  index.html        the page, pointing at the three files below by what they hold
  style.<hash>.css  the stylesheet that sits in index.html
  data.<hash>.js    data.js, priors.js, epoch.js and boards.js: what changes when the crawl finds something new
  code.<hash>.js    chart.js, paint.js, ux.js and app.js: what changes when the site does
  sw.js             a service worker that keeps this build's files, and asks the network only for the page
  logos/            the labs' logos, copied as they are

A file's name holds its hash, so a name is never reused for different bytes: the browser and the worker may keep
it for good, and a new build brings new names. --minify shrinks the three with esbuild (needs npx and the network).
"""
import hashlib, pathlib, re, shutil, subprocess, sys

ROOT = pathlib.Path(__file__).parent
ESBUILD = 'esbuild@0.28.2'
DATA = {'data.js', 'priors.js', 'epoch.js', 'boards.js', 'speeds.js'}  # written by build.py; every other script is code


def minify(text, loader):
    npx = shutil.which('npx')
    if not npx: sys.exit('--minify needs npx (Node.js)')
    done = subprocess.run([npx, '--yes', ESBUILD, '--minify', f'--loader={loader}', '--log-level=warning'],
                          input=text, capture_output=True, text=True, encoding='utf-8')
    if done.returncode: sys.exit(done.stderr)
    return done.stdout


def pack(out, shrink):
    page = (ROOT / 'index.html').read_text(encoding='utf-8')
    names = re.findall(r'<script src="([^"]+)"></script>', page)
    code = [n for n in names if n not in DATA]
    data = [n for n in names if n in DATA]
    if names != data + code: sys.exit('index.html must load the data scripts before the code')
    style = re.search(r'<style>(.*?)</style>', page, re.S)[1]

    def joined(files):  # classic scripts share one global scope, so one after another they behave as they did apart
        return ';\n'.join((ROOT / f).read_text(encoding='utf-8').strip() for f in files) + '\n'

    out.mkdir(parents=True, exist_ok=True)
    named = {}
    code_text = joined(code)
    # Emit export.js as a separate lazy-loaded hashed chunk so initial page load stays untouched
    if (ROOT / 'export.js').exists():
        exp_text = (ROOT / 'export.js').read_text(encoding='utf-8')
        exp_raw = (minify(exp_text, 'js') if shrink else exp_text).encode('utf-8')
        exp_name = f'export.{hashlib.sha256(exp_raw).hexdigest()[:10]}.js'
        (out / exp_name).write_bytes(exp_raw)
        named['export'] = exp_name
        code_text = code_text.replace("const EXPORT_URL = 'export.js'", f"const EXPORT_URL = {exp_name!r}", 1)

    parts = {'style': (style, 'css'), 'data': (joined(data), 'js'), 'code': (code_text, 'js')}
    for kind, (text, ext) in parts.items():
        raw = (minify(text, ext) if shrink else text).encode('utf-8')
        named[kind] = f'{kind}.{hashlib.sha256(raw).hexdigest()[:10]}.{ext}'
        (out / named[kind]).write_bytes(raw)

    # in the head, so the browser asks for all three while it is still reading the page; scripts run in order, after it
    page = re.sub(r'<style>.*?</style>', f'<link rel="stylesheet" href="{named["style"]}">'
                  f'<script defer src="{named["data"]}"></script><script defer src="{named["code"]}"></script>', page, count=1, flags=re.S)
    page = re.sub(r'\s*<script src="[^"]+"></script>', '', page)
    page = page.replace('</html>', "<script>addEventListener('load', () => navigator.serviceWorker?.register('sw.js'))</script>\n</html>")
    (out / 'index.html').write_text(page, encoding='utf-8')
    if (ROOT / 'logos').is_dir():  # the labs' logos the bars show under each column (logos.js maps a lab to its file)
        shutil.copytree(ROOT / 'logos', out / 'logos', dirs_exist_ok=True)

    files = sorted(v for k, v in named.items() if k != 'export')
    version = hashlib.sha256(' '.join(sorted(named.values())).encode()).hexdigest()[:10]  # a new build is a new worker, which keeps the new files
    header = f'const VERSION = {version!r}, FILES = {files!r};\n'
    (out / 'sw.js').write_text(header + (ROOT / 'sw.js').read_text(encoding='utf-8'), encoding='utf-8')
    for f in sorted(out.iterdir()):
        print(f'{f.stat().st_size:9,d}  {f.name}')


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    pack(pathlib.Path(args[0] if args else '_site'), '--minify' in sys.argv)
