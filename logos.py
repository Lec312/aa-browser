#!/usr/bin/env python3
"""Fetches the logo of every lab in data.js from Artificial Analysis into logos/ and writes logos.js, the lab -> file map the
standing bars read. Run it when a new lab shows up (the bars draw its colour and initial until then): python3 logos.py"""
import json, pathlib, re, urllib.request

ROOT = pathlib.Path(__file__).parent
AA = "https://artificialanalysis.ai"


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; aa-viewer)"})
    with urllib.request.urlopen(request, timeout=45) as response:
        return response.read()


def main():
    page = get(AA + "/models").decode("utf-8").replace('\\"', '"')
    paths = {}
    for name, logo in re.findall(r'"name":"([^"]+)","logo":"(/img/logos/[^"]+)"', page):
        paths.setdefault(name, logo)
    for logo, name in re.findall(r'"logo":"(/img/logos/[^"]+)","name":"([^"]+)"', page):
        paths.setdefault(name, logo)
    labs = sorted(set(re.findall(r'"creator":"([^"]+)"', (ROOT / "data.js").read_text(encoding="utf-8"))))
    (ROOT / "logos").mkdir(exist_ok=True)
    files = {}
    for lab in labs:
        if lab not in paths:
            print("no logo for", lab)
            continue
        name = paths[lab].rsplit("/", 1)[-1]
        target = ROOT / "logos" / name
        if not target.exists():
            target.write_bytes(get(AA + paths[lab]))
        files[lab] = name
    (ROOT / "logos.js").write_text(
        "// Written by logos.py: each lab's logo file in logos/, as Artificial Analysis shows it under a bar.\n"
        f"const LOGOS = {json.dumps(files, indent=1, ensure_ascii=False)};\n", encoding="utf-8")
    print(len(files), "logos")


if __name__ == "__main__":
    main()
