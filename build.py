#!/usr/bin/env python3
"""Build data.js (Artificial Analysis), priors.js (mypriors.com), epoch.js (Epoch AI), boards.js
(ARC Prize's and OSWorld's own leaderboards), speeds.js (OpenRouter 24h avg + AA Providers + tiers)
and manifest.json (upstream ETags for the 5-minute release watcher). Standard library only.

python build.py          re-crawl AA only if its models page, custom-models.json or this file
                         changed; refresh other sources (speeds every ~6h or for new models)
python build.py --force  always re-crawl AA and every speed endpoint
"""
import csv, gzip, hashlib, html, io, json, math, re, statistics, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).parent
OUT = ROOT / "data.js"
PRIORS_OUT = ROOT / "priors.js"
EPOCH_OUT = ROOT / "epoch.js"
EPOCH_URL = "https://epoch.ai/data/"  # Epoch AI's public files, CC BY 4.0
# Epoch's names for labs, in Artificial Analysis's spelling, so one lab keeps one colour and one filter.
LAB_NAMES = {"Google DeepMind": "Google", "Meta AI": "Meta", "xAI": "SpaceXAI", "Moonshot": "Kimi",
             "Z.ai (Zhipu AI)": "Z AI", "Mistral AI": "Mistral", "Nvidia": "NVIDIA"}
EPOCH_ALIASES = {"GSO-Bench": "gso"}  # an ECI input that Epoch's benchmark list files under another name
BOARDS_OUT = ROOT / "boards.js"
SPEEDS_OUT = ROOT / "speeds.js"
MANIFEST_OUT = ROOT / "manifest.json"
ARC_URL = "https://arcprize.org/leaderboard"
OSWORLD_URL = "https://osworld-v2.xlang.ai/"
OSWORLD_JSON_URL = "https://osworld-v2.xlang.ai/static/data/leaderboard/official-results.json"
POSTTRAINBENCH_URL = "https://posttrainbench.com/scores-v1.2.js"
KERNELBENCH_URL = "https://kernelbench.com/"
RLI_URL = "https://labs.scale.com/leaderboard/rli"
EXTRA_SCORES_FILE = ROOT / "extra-scores.json"
PLANS_URL = "https://mypriors.com/api/plan-prices"
SNAPSHOT_URL = "https://raw.githubusercontent.com/adamholter/priors/data-live/data/snapshots/latest.json.gz"
OR_MODELS_URL = "https://openrouter.ai/api/v1/models"
OR_STATS_URL = "https://openrouter.ai/api/frontend/v1/stats"
AA_PROVIDERS_URL = "https://artificialanalysis.ai/leaderboards/providers"
SLOPALYTICS_URL = "https://slopalytics.com/data/t3-usage.json"
WATCH_URLS = {
    "aa": "https://artificialanalysis.ai/models",
    "aa_providers": AA_PROVIDERS_URL,
    "epoch": EPOCH_URL + "eci_scores.csv",
    "epoch_cyber": EPOCH_URL + "cyber/eci_scores.csv",
    "arc": ARC_URL,
    "osworld": OSWORLD_JSON_URL,
    "posttrainbench": POSTTRAINBENCH_URL,
    "kernelbench": KERNELBENCH_URL,
    "rli": RLI_URL,
    "priors": SNAPSHOT_URL,
    "slopalytics": SLOPALYTICS_URL,
}
_SNAPSHOT_CACHE = None


def priors_snapshot():
    global _SNAPSHOT_CACHE
    if _SNAPSHOT_CACHE is None:
        _SNAPSHOT_CACHE = json.loads(gzip.decompress(download(SNAPSHOT_URL)))
    return _SNAPSHOT_CACHE
# Dashboards that re-publish other people's results: their copies give way to the original.
AGGREGATORS = {"boggs": "Boggs", "benchmarkheaven": "BenchmarkHeaven"}
# mypriors categories that measure serving rather than ability share one group.
GROUP_NAMES = dict.fromkeys(("speed", "cost", "reliability", "other"), "Serving & cost")

# One column per line: key, format, path in AA's model object, label.
# Formats: n number, i integer, % fraction, $ dollars, s seconds, k tokens, b billions,
# d date. A trailing "-" means lower is better.
# Benchmark groups use mypriors' category names, so both sources share one set of categories.
COLUMNS = {
    "Overview": """
        ii          n   intelligenceIndex                             Intelligence
        cost        $-  intelligenceIndexCostPerTask.cost.total       $/task
        time        s-  intelligenceIndexTimePerTask                  Time/task
        speed       i   headline.outputSpeed                          Tokens/s
        ctx         k   contextWindowTokens                           Context
        released    d   releaseDate                                   Released
        params      b-  parameters                                    Parameters
        active      b-  inferenceParametersActiveBillions             Active params
        openness    n   openness.opennessIndex                        Openness
    """,
    "Price & latency": """
        price_in    $-  price1mInputTokens                            Input $/M
        price_out   $-  price1mOutputTokens                           Output $/M
        price_cache $-  cacheHitPrice                                 Cache hit $/M
        cache_off   %   cacheHitDiscountPercent                       Cache discount
        blend_721   $-  price1mBlended7To2To1                         Blended 7:2:1
        blend_031   $-  price1mBlended0To3To1                         Blended 0:3:1
        run_cost    $-  intelligenceIndexCost.total                   Index run cost
        out_tokens  i-  intelligenceIndexOutputTokensPerTask.output   Output tokens/task
        ttft        s-  headline.timeToFirstToken                     First token
        ttfa        s-  headline.timeToFirstAnswerToken               First answer
    """,
    "Coding": """
        fc20        %   frontierCode20                                FrontierCode 2.0
        fc          %   frontierCode                                  FrontierCode
        livecode    %   livecodebench                                 LiveCodeBench
    """,
    "Agentic": """
        tb41        %   terminalBench41                               Terminal-Bench 4.1
        tb40        %   terminalBench40                               Terminal-Bench 4.0
        tb21        %   terminalBench21                               Terminal-Bench 2.1
        tb_hard     %   terminalbenchHard                             Terminal-Bench Hard
        automation  %   automationBenchPartialScore                   AutomationBench
        tau_bank    %   tauBanking                                    Tau Banking
        tau2        %   tau2                                          Tau2
        itbench     %   itBenchSre                                    ITBench SRE
        ops         %   enterpriseOpsGym                              EnterpriseOps Gym
    """,
    "Science": """
        tb_sci      %   terminalBenchScience                          Terminal-Bench Science
        critpt_hard %   critptAgenticHard                             CritPt v2 hard
        critpt      %   critpt                                        CritPt
        gpqa        %   gpqa                                          GPQA
        scicode     %   scicode                                       SciCode
        physics     %   frontierphysics                               Frontier Physics
        vials       %   vials                                         Vials
    """,
    "Knowledge": """
        hle_d       %   hleDiamond                                    HLE Diamond
        hle         %   hle                                           HLE
        omni        n   omniscience                                   Omniscience
        omni_acc    %   omniscienceAccuracy                           Omniscience accuracy
        omni_hall   %-  omniscienceHallucinationRate                  Hallucination rate
        health      %   healthbench                                   HealthBench
        health_pro  %   healthbenchProfessional                       HealthBench Pro
    """,
    "Professional": """
        gdpval      i   gdpval                                        GDPval Elo
        gdppdf      %   gdpPdfAllPass                                 GDP.pdf
        analyst     %   analystAgent                                  Analyst Agent
        apex        %   apexAgents                                    APEX Agents
        harvey      %   harveyLab                                     Harvey LAB
        mka         %   mkaClimbWsr                                   MKA Climb WSR
        elo_brief   i   briefcaseBreakdown.overall.elo                Briefcase Elo
    """,
    "Long context": """
        lcr         %   lcr                                           LCR
        mlcr        %   mlcrOverall                                   MLCR
    """,
    "Vision": """
        mmmu        %   mmmuPro                                       MMMU-Pro
    """,
    "Behavior": """
        ifbench     %   ifbench                                       IFBench
        pers_expr   n   personalityBench.indexScores.expressiveness   AA-PersonalityBench Expressiveness
        pers_org    n   personalityBench.indexScores.organization     AA-PersonalityBench Organization
        pers_info   n   personalityBench.indexScores.informativeness  AA-PersonalityBench Informativeness
        pers_trans  n   personalityBench.indexScores.transparency     AA-PersonalityBench Transparency
        pers_warm   n   personalityBench.indexScores.warmth           AA-PersonalityBench Warmth
        pers_conv   n   personalityBench.indexScores.conviction       AA-PersonalityBench Conviction
        pers_imag   n   personalityBench.indexScores.imagination      AA-PersonalityBench Imagination
        pers_slop   n-  personalityBench.indexScores.slop             AA-PersonalityBench Slop
    """,
    "Math": """
        aime25      %   aime25                                        AIME 2025
    """,
    "Creative": """
        elo_3d      i   aa3dElo                                       3D Elo
        elo_video   i   code2videoElo                                 Code2Video Elo
    """,
    "Composite": """
        cap_eng     n   capabilities.engineering                      Engineering
        cap_econ    n   capabilities.economics                        Economics
        cap_fin     n   capabilities.financeAndAccounting             Finance
        cap_strat   n   capabilities.strategyAndOps                   Strategy & ops
        cap_legal   n   capabilities.legal                            Legal
        cap_health  n   capabilities.healthcareAndMedical             Healthcare
    """,
}


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; aa-viewer)"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                return response.read()
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2**attempt)


def fetch(slug=""):
    """Return the data payload of AA's models page, or of one model's page."""
    return page_data(download("https://artificialanalysis.ai/models" + (slug and "/" + slug)).decode("utf-8"))


def page_data(page):
    """The data a Next.js page ships with itself, as JSON string chunks: self.__next_f.push([1,"..."])."""
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)\s*</script>', page, re.S)
    return "".join(json.loads(f'"{chunk}"') for chunk in chunks)


def array(payload, key):
    """Decode the JSON array stored under `key`."""
    start = payload.index(f'"{key}":[') + len(key) + 3
    return json.JSONDecoder().raw_decode(payload, start)[0]


def model_page(slug):
    try:
        return array(fetch(slug), "initialModels")
    except (OSError, ValueError) as error:
        print(f"skipped {slug}: {error}", file=sys.stderr)
        return []


def crawl(models, releases):
    """Each model page carries full metrics for about 29 models, so fetch pages only
    until every model variant has been seen: AA keeps the figures of the models it has retired (`deprecated`)
    and those hold most of what the other sources know, so they are crawled too."""
    found = {m["slug"]: m for m in models}
    tried = set()
    with ThreadPoolExecutor(6) as pool:
        while True:
            seen = {}
            for m in found.values():
                seen.setdefault(m["release"]["slug"], set()).add(m["name"])
            todo = [
                r["slug"] for r in releases
                if r["slug"] not in tried
                and (r["slug"] not in seen or set(r.get("modelNames") or []) - seen[r["slug"]])
            ][:6]
            if not todo:
                print(f"fetched {len(tried)} model pages")
                return found
            tried.update(todo)
            for page in pool.map(model_page, todo):
                for m in page:
                    found.setdefault(m["slug"], m)


def value(model, path, fmt):
    for part in path.split("."):
        model = model.get(part) if isinstance(model, dict) else None
    if fmt == "d":
        return model if isinstance(model, str) and model[:1].isdigit() else None
    if isinstance(model, bool) or not isinstance(model, (int, float)):
        return None
    return model if isinstance(model, int) else rounded(model)


def rounded(number):
    return float(f"{number:.5g}")


def load_js(path):
    """Read back a `const NAME = {...};` file written by this script."""
    text = path.read_text("utf-8") if path.exists() else ""
    return json.loads(text[text.index("{"):text.rindex(";")]) if text else {}


def aa_slug(source):
    url = (source or {}).get("url") or ""
    prefix = "https://artificialanalysis.ai/models/"
    return url[len(prefix):].rstrip("/") if url.startswith(prefix) else None


def plan_data(prices, slugs):
    """Subscription plans per AA slug. A share is what a subscriber pays per API dollar when the
    plan's whole monthly allowance is used: plan $/M tokens divided by API list $/M tokens."""
    def share(p):
        note = (p.get("preliminary") or {}).get("short") or ""
        if not note and p.get("confidence") not in ("high", "medium", None):
            note = f"confidence: {p['confidence']}"
        if not note and "assumed same as" in p.get("plan", ""):
            note = "no measurement of its own: share assumed from another model"
        return [p["ratio"], p.get("feeUsd"), note]

    plans, of = [], {}
    for model in prices["models"]:
        mine = [s for s in model["aa"] if s in slugs]
        if not mine:
            continue
        of.update(dict.fromkeys(mine, len(plans)))
        options = {name: share(p) for name, p in (model.get("plans") or {}).items()}
        plans.append({"lab": model["lab"], "plan": model["plan"], "is": share(model), "options": options})
    labs = [{"id": lab["id"], "name": lab["name"], "plans": [[p["plan"], p.get("feeUsd")] for p in lab["plans"]]}
            for lab in prices["labs"]]
    return {"labs": labs, "plans": plans, "plan": of}


def agree(pairs):
    """True if at least five pairs of numbers are given and nearly all are equal."""
    return len(pairs) >= 5 and sum(abs(a - b) <= max(5e-4, abs(b) * 5e-3) for a, b in pairs) >= len(pairs) * 0.95


def same_as_column(values, rows, keys):
    """True if one of AA's own columns already holds these numbers."""
    return any(agree([(v, rows[s][key]) for s, v in values.items() if key in rows[s]]) for key in keys)


def plain_name(label):
    """A benchmark's name as a second source might spell it."""
    return re.sub(r"\(.*?\)|[^a-z0-9]", "", label.lower())


def extra_benchmarks(snapshot, rows, aa_cols, minimum=3):
    """Published benchmark results from the mypriors snapshot, joined to AA rows by the AA
    model page each variant came from, falling back to exact modelId/name + effort resolution
    when mypriors uses an effort label (e.g. @max or @default) that AA spells differently.
    mypriors' estimates are never read."""
    rows_list = list(rows.values())
    row_rank = {r["slug"]: i for i, r in enumerate(rows_list)}
    aa_by_model, aa_by_family = {}, {}
    for r in rows_list:
        aa_by_model.setdefault(r["model"], []).append(r)
        aa_by_family.setdefault(plain_name_id(r["family"]), r["model"])

    slug_of, exact_vid = {}, set()
    for v in snapshot["variants"]:
        slug = aa_slug(v.get("sourceModel"))
        slug_of[v["id"]] = slug
        if slug in rows:
            exact_vid.add(v["id"])
    # A published score sits on `model@effort`, AA's own run of that model and effort on `model@effort~aa-...`, and only the
    # second names an AA page. A variant with no page of its own takes the one its siblings name, when they name one row.
    pages = {}
    for vid, slug in slug_of.items():
        if slug in rows:
            pages.setdefault(vid.split("~")[0], set()).add(slug)
    for vid, slug in list(slug_of.items()):
        if slug not in rows and len(siblings := pages.get(vid.split("~")[0], ())) == 1:
            slug_of[vid] = next(iter(siblings))
            exact_vid.add(vid)

    # Resolve remaining mypriors modelIds to their primary AA model, then match effort tier cleanly.
    aa_models_for_mid = {}
    for v in snapshot["variants"]:
        slug = slug_of.get(v["id"])
        if slug in rows:
            aa_models_for_mid.setdefault(v["modelId"], set()).add(rows[slug]["model"])
    mid_to_aa = {}
    for m in snapshot.get("models", ()):
        mid = m["id"]
        cands = aa_models_for_mid.get(mid, set())
        m_plain = plain_name_id(m.get("name") or "")
        stripped = mid[3:] if mid.startswith("aa-") else mid
        stripped_plain = plain_name_id(stripped)
        chosen = None
        if len(cands) == 1:
            chosen = next(iter(cands))
        elif len(cands) > 1:
            for cm in cands:
                r0 = aa_by_model[cm][0]
                if plain_name_id(r0["family"]) == m_plain or plain_name_id(cm) == stripped_plain:
                    chosen = cm
                    break
            if not chosen:
                chosen = min(cands, key=lambda cm: (
                    bool(aa_by_model[cm][0].get("retired")),
                    "preview" in cm or bool(re.search(r"-\d{4}$", cm)),
                    row_rank[aa_by_model[cm][0]["slug"]],
                ))
        elif m_plain in aa_by_family:
            chosen = aa_by_family[m_plain]
        elif stripped in aa_by_model:
            chosen = stripped
        else:
            for cm in aa_by_model:
                if plain_name_id(cm) == stripped_plain:
                    chosen = cm
                    break
        if chosen:
            mid_to_aa[mid] = chosen

    tier_rank = {"non-reasoning": 0, "none": 0, "minimal": 1, "low": 2, "medium": 3, "high": 4, "xhigh": 5, "max": 6}
    for v in snapshot["variants"]:
        vid = v["id"]
        if slug_of.get(vid) in rows:
            continue
        aa_m = mid_to_aa.get(v["modelId"])
        if not aa_m:
            continue
        aa_rs = aa_by_model[aa_m]
        eff = (v.get("effort") or "").lower()
        want = "non-reasoning" if eff == "none" else eff
        hit = next((r["slug"] for r in aa_rs if (r.get("tier") or "").lower() == want), None)
        if hit:
            slug_of[vid] = hit
            exact_vid.add(vid)
            continue
        if len(aa_rs) == 1:
            r0 = aa_rs[0]
            r0_tier = (r0.get("tier") or "").lower()
            if want == "non-reasoning":
                if not r0.get("reasoning") or r0_tier == "non-reasoning":
                    hit = r0["slug"]
            elif eff in ("max", "xhigh", "high", "default", ""):
                hit = r0["slug"]
            elif r0_tier == "" and not r0.get("reasoning") and eff in ("medium", "low"):
                hit = r0["slug"]
        else:
            top_r = aa_rs[0]
            top_tier = (top_r.get("tier") or "").lower()
            top_rank = tier_rank.get(top_tier, 4)
            eff_rank = tier_rank.get(want, -1)
            if eff in ("default", ""):
                hit = top_r["slug"]
            elif eff_rank >= top_rank and eff_rank >= 4:
                hit = top_r["slug"]
            elif eff in ("xhigh", "high"):
                # Nearest reasoning tier within 1 step (e.g. xhigh -> max when AA has max & high; high -> xhigh when AA has max & xhigh)
                near = [r for r in aa_rs if r.get("reasoning") and abs(tier_rank.get((r.get("tier") or "").lower(), 4) - eff_rank) <= 1]
                if near:
                    hit = near[0]["slug"]
        if hit:
            slug_of[vid] = hit

    benchmarks = {b["id"]: b for b in snapshot["benchmarks"]  # ECI is in epoch.js, ARC-AGI-3 in boards.js
                  if not b.get("proxy") and b["id"] not in ("epoch-eci", "arc-agi-3")}
    best, best_exact, unstated = {}, {}, set()
    for o in snapshot["observations"]:
        bench, slug = benchmarks.get(o["benchmarkId"]), slug_of.get(o["variantId"])
        if not bench or slug not in rows:
            continue
        bid = bench["id"]
        got = best.setdefault(bid, {})
        got_ex = best_exact.setdefault(bid, set())
        is_ex = o["variantId"] in exact_vid
        if slug in got_ex and not is_ex:
            continue  # never let a fallback effort overwrite an exact-tier observation
        sign = 1 if bench["higherIsBetter"] else -1  # like mypriors: the best harness is the value
        if slug not in got or (is_ex and slug not in got_ex) or sign * o["value"] > sign * got[slug]["value"]:
            got[slug] = o
            if is_ex:
                got_ex.add(slug)
    columns, values = [], {}
    held = {}  # plain name -> the numbers already shown under it
    for col in aa_cols:
        held.setdefault(plain_name(col["l"]), []).append(
            {s: row[col["k"]] for s, row in rows.items() if col["k"] in row})
    aa_keys = [col["k"] for col in aa_cols]
    # the fullest first, and of two equally full an original before an aggregator's copy
    for bid, got in sorted(best.items(), key=lambda item: (
            -len(item[1]), benchmarks[item[0]]["sourceId"] in AGGREGATORS, item[0])):
        bench = benchmarks[bid]
        scale = 0.01 if bench["unit"] == "percent" else 1
        score = {s: rounded(o["value"] * scale) for s, o in got.items()}
        if len(score) < minimum or (bench["sourceId"] == "aa" and same_as_column(score, rows, aa_keys)):
            continue
        namesakes = held.setdefault(plain_name(bench["name"]), [])
        if any(score.keys() <= other.keys() and agree([(score[s], other[s]) for s in score]) for other in namesakes):
            continue  # a copy: same name, same numbers, no model of its own
        # an aggregator's different numbers under a name already shown are marked as its own reading
        reading = AGGREGATORS.get(bench["sourceId"]) if namesakes else None
        namesakes.append(score)
        column = {
            "k": "p:" + bid,
            "g": GROUP_NAMES.get(bench["category"]) or bench["category"].replace("-", " ").capitalize(),
            "l": bench["name"] + (f" ({reading} reading)" if reading else "")
                 + (" (best effort)" if bench.get("effortBasis") else ""),
            "f": {"percent": "%", "elo": "i", "usd": "$", "seconds": "s"}.get(bench["unit"], "n"),
            "low": not bench["higherIsBetter"], "url": bench.get("url") or "",
            "sub": bool(bench.get("variantOf")),  # a split of another benchmark
        }
        series = [(column, score)]
        if bench["sourceId"] != "aa":  # measured on the benchmark's own runs
            for field, suffix, fmt, noun in (("costUsd", ".$", "$", "cost"), ("durationSec", ".t", "s", "time")):
                measured = {s: rounded(o[field]) for s, o in got.items() if o.get(field) is not None}
                if len(measured) >= minimum:
                    series.append(({**column, "k": column["k"] + suffix, "l": f"{column['l']}: {noun}",
                                    "f": fmt, "low": True}, measured))
        for entry, numbers in series:
            columns.append(entry)
            for slug, number in numbers.items():
                values.setdefault(slug, {})[entry["k"]] = number
                if got[slug].get("effortUnstated"):
                    unstated.add((slug, entry["k"]))
    for slug, key in sorted(unstated):
        values[slug].setdefault("?", []).append(key)
    return columns, values


def update_priors():
    data = load_js(OUT)
    rows = {r["slug"]: r for r in data["rows"]}
    prices = json.loads(download(PLANS_URL))
    snapshot = priors_snapshot()
    columns, values = extra_benchmarks(snapshot, rows, [c for c in data["cols"] if c["f"] != "d"])
    fresh = {"cols": columns, **plan_data(prices, rows), "rows": dict(sorted(values.items()))}
    old = load_js(PRIORS_OUT)
    for part in ("cols", "plan"):
        if len(fresh[part]) < max(20, len(old.get(part, ())) * 0.7):
            raise ValueError(f"only {len(fresh[part])} {part} entries (previously {len(old.get(part, ()))})")
    if {k: v for k, v in old.items() if k != "date"} == fresh:
        print("mypriors unchanged")
        return
    body = json.dumps({"date": snapshot["date"], **fresh}, ensure_ascii=False, separators=(",", ":"))
    PRIORS_OUT.write_text(f"const PRIORS = {body};\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(columns)} mypriors columns, plans for {len(fresh['plan'])} rows")


def epoch_table(path):
    return list(csv.DictReader(io.StringIO(download(EPOCH_URL + path).decode("utf-8-sig"))))


def epoch_set(folder):
    """One fit of the index: benchmark difficulty and slope, each model's best result on each
    benchmark, the scored models, and the small pull towards the scale's centre."""
    scores, results, difficulty, scaling = (epoch_table(folder + name) for name in (
        "eci_scores.csv", "processed_data_for_eci.csv", "edi_scores.csv", "eci_scaling.csv"))
    bench = {e["benchmark_name"]: (float(e["edi"]), float(e["estimated_slope_scaled"])) for e in difficulty}
    best = {}
    for r in results:
        model, name = r.get("model") or r.get("model_group"), r["benchmark"]
        if model and name:
            at, value = best.setdefault(model, {}), float(r["performance"])
            at[name] = max(value, at.get(name, value))
    models = {r["Model"]: r for r in scores if r["Model"] in best}
    center, scale = float(scaling[0]["a"]), float(scaling[0]["b"])
    return bench, best, models, (0.01 / (len(models) + 2 * len(bench) - 1) / scale**2, center)


def capability(observed, pull, low=-100.0, high=300.0):
    """Epoch's domain refit (epoch.ai/data/eci-documentation/domain-specific-eci): the capability C that
    minimises the squared error of 1 / (1 + exp(-slope * (C - difficulty))) against each (score, difficulty,
    slope), difficulties and slopes held fixed, plus the regulariser 0.01 / (M + 2B - 1) * C_raw**2 on the
    unscaled capability C_raw = (C - a) / b. Damped Newton from the pooled logit, as Epoch's ECI page
    solves it, with a golden-section / parabolic search should it not settle."""
    weight, center = pull

    def at(c):  # loss, slope of the loss, and its (Gauss-Newton) curvature
        off = c - center
        loss, g, h = weight * off * off, 2 * weight * off, 2 * weight
        for score, difficulty, slope in observed:
            t = slope * (c - difficulty)
            expected = 1.0 if t > 500 else 0.0 if t < -500 else 1 / (1 + math.exp(-t))
            miss, change = score - expected, slope * expected * (1 - expected)
            loss, g, h = loss + miss * miss, g - 2 * miss * change, h + 2 * change * change
        return loss, g, h

    pooled = sum(s * s * (d + math.log(p / (1 - p)) / s) for p, d, s in observed) / sum(s * s for _, _, s in observed)
    x = min(high, max(low, pooled))
    here, longest = at(x), 4 / min(s for _, _, s in observed)
    for _ in range(200):
        if not math.isfinite(here[0]) or here[2] < 1e-15:
            break
        step = max(-longest, min(longest, here[1] / here[2]))
        to = max(low, min(high, x - step))
        there = at(to)
        for _ in range(5):  # halve a step that overshoots
            if there[0] <= here[0] * (1 + 1e-12):
                break
            step /= 2
            before, to = to, max(low, min(high, x - step))
            if to == before:
                break
            there = at(to)
        if there[0] > here[0] * (1 + 1e-12):
            break
        moved, x, here = abs(x - to), to, there
        if moved < 1e-9:
            return x
    return smallest(lambda c: at(c)[0], low, high)


def smallest(f, a, b, tolerance=1e-8):
    """Brent's minimiser on [a, b]."""
    gold = 0.3819660112501051
    x = w = v = a + gold * (b - a)
    fx = fw = fv = f(x)
    d = e = 0.0
    for _ in range(10000):
        middle, t1 = (a + b) / 2, tolerance * abs(x) + 1e-10
        t2 = 2 * t1
        if abs(x - middle) <= t2 - (b - a) / 2:
            break
        parabola = False
        if abs(e) > t1:
            r, q = (x - w) * (fx - fv), (x - v) * (fx - fw)
            p, q = (x - v) * q - (x - w) * r, 2 * (q - r)
            p, q = (-p, q) if q > 0 else (p, -q)
            if abs(p) < abs(q * e / 2) and q * (a - x) < p < q * (b - x):
                e, d, parabola = d, p / q, True
                if x + d - a < t2 or b - x - d < t2:
                    d = t1 if x < middle else -t1
        if not parabola:
            e = (b if x < middle else a) - x
            d = gold * e
        u = x + d if abs(d) >= t1 else x + (t1 if d > 0 else -t1)
        fu = f(u)
        if fu <= fx:
            a, b = (a, x) if u < x else (x, b)
            v, fv, w, fw, x, fx = w, fw, x, fx, u, fu
        else:
            a, b = (u, b) if u < x else (a, u)
            if fu <= fw or w == x:
                v, fv, w, fw = w, fw, u, fu
            elif fu <= fv or v in (x, w):
                v, fv = u, fu
    return x


def domain_scores(fitted, chosen, least=2):
    """A domain ECI for every model scoring 5-95 % on at least `least` of the domain's benchmarks;
    the fit takes all its results there, held within 0.001-0.999."""
    bench, best, models, pull = fitted
    out = {}
    for model in models:
        have = [name for name in chosen if name in best[model]]
        if sum(0.05 <= best[model][name] <= 0.95 for name in have) >= least:
            out[model] = capability([(min(0.999, max(0.001, best[model][n])), *bench[n]) for n in have], pull)
    return out


def listed_benchmarks(about):
    """Epoch's benchmark list, found by id or title however either is punctuated."""
    out = {}
    for entry in about.values():
        for key in (entry.get("id"), entry.get("title")):
            if key:
                out.setdefault(plain_name_id(key), entry)
    return out


def plain_name_id(text):
    return re.sub(r"[^a-z0-9]", "", text.lower())


def in_domain(bench, listed, domain):
    """The benchmarks Epoch's ECI page puts in a domain: tagged with it, not retired, and scored as a share."""
    chosen = []
    for name in bench:
        entry = listed.get(plain_name_id(EPOCH_ALIASES.get(name, name)), {})
        if domain in entry.get("domains", ()) and not entry.get("hidden") and not entry.get("non_percentage_score"):
            chosen.append(name)
    return chosen


def number(text):
    try:
        return rounded(float(text))
    except (TypeError, ValueError):
        return None


def first_per_model(table):
    """Epoch lists one row per version of a model; take each fact from the first version that has it."""
    out = {}
    for r in table:
        facts = out.setdefault(r.get("model_group") or r.get("Model") or "", {})
        for key, text in r.items():
            if text and text.strip():
                facts.setdefault(key, text.strip())
    return out


def lab_name(organizations):
    first = (organizations or "").split(",")[0].strip()
    return LAB_NAMES.get(first, first) or "Other"  # as Epoch's own charts file a model with no lab


def core_name(name):
    """A name without what only one source adds: "Preview", "IT" (instruction-tuned), "550B A55B"."""
    return plain_name_id(re.sub(r"(?i)\s+(preview|it|\d+B\s+A\d+B)\b", "", name))


def join_aa(models, rows):
    """Give a model the slug of its AA model's best variant (rows are best-first) when the lab and the
    name match; a name that differs only by the extras above also needs the same release date."""
    exact, near = {}, {}
    for r in rows:
        if r["model"] not in (seen["model"] for seen in exact.values()):
            exact.setdefault((plain_name_id(r["family"]), r["creator"]), r)
    for r in exact.values():
        near.setdefault((core_name(r["family"]), r["creator"], r.get("released")), r)
    taken = set()
    for same_name in (True, False):
        for item in models:
            if "aa" in item:
                continue
            found = exact.get((plain_name_id(item["n"]), item["org"])) if same_name else near.get(
                (core_name(item["n"]), item["org"], item["date"]))
            if found and found["slug"] not in taken:
                item["aa"] = found["slug"]
                taken.add(found["slug"])


def epoch_data(rows):
    """Every model Epoch scores: the general index with its 90 % interval, the software, maths and
    cyber indices worked out from Epoch's benchmark results, those results, and training compute.
    A model is joined to its Artificial Analysis model only where name and lab both match."""
    general, cyber = epoch_set(""), epoch_set("cyber/")
    listed = listed_benchmarks(json.loads(download(EPOCH_URL + "benchmarks.json")))
    facts = first_per_model(epoch_table("benchmarked_models.csv"))
    cyber_facts = first_per_model(epoch_table("cyber/benchmarked_models.csv"))
    domains = {
        "sw": domain_scores(general, in_domain(general[0], listed, "Software engineering")),
        "math": domain_scores(general, in_domain(general[0], listed, "Mathematics")),
        "cyber": domain_scores(cyber, list(cyber[0])),
    }
    inputs = []
    for prefix, fitted in (("ep:", general), ("epc:", cyber)):
        for name, (difficulty, _) in fitted[0].items():
            title = listed.get(plain_name_id(EPOCH_ALIASES.get(name, name)), {}).get("title") or name
            inputs.append({"k": prefix + name, "l": title, "edi": rounded(difficulty), "cyber": prefix == "epc:"})

    def entry(name, row, about):
        out = {"id": name, "n": row.get("Display name") or name, "org": lab_name(row.get("Organization") or about.get("Organization")),
               "country": (row.get("Country (of organization)") or about.get("Country (of organization)") or "").split(",")[0],
               "access": row.get("Model accessibility") or about.get("Model accessibility") or "",
               "date": row.get("date") or about.get("Version release date") or "", "slug": about.get("slug") or ""}
        for key, source in (("flops", "Training compute (FLOP)"), ("params", "Parameters")):
            if (value := number(about.get(source))) is not None:
                out[key] = value
        return out

    models = {}
    bench, best, scored, _ = general
    for name, row in scored.items():
        item = entry(name, row, facts.get(name, {}))
        item.update(eci=number(row["eci"]), lo=number(row["eci_ci_low"]), hi=number(row["eci_ci_high"]),
                    s={"ep:" + b: rounded(v) for b, v in sorted(best[name].items()) if b in bench})
        models[name] = item
    cyber_bench, cyber_best, cyber_scored, _ = cyber
    for name, row in cyber_scored.items():  # most are general-index models under a cyber name
        known = row.get("general_model_name") or name
        results = {"epc:" + b: rounded(v) for b, v in sorted(cyber_best[name].items()) if b in cyber_bench}
        if known not in models:
            if name not in domains["cyber"]:
                continue
            models[known] = {**entry(known, row, cyber_facts.get(name, {})), "s": {}}
        models[known]["s"].update(results)
        if name in domains["cyber"]:
            models[known]["cyber"] = rounded(domains["cyber"][name])
    for key in ("sw", "math"):
        for name, value in domains[key].items():
            models[name][key] = rounded(value)

    join_aa(models.values(), rows)
    ranked = sorted(models.values(), key=lambda m: (m.get("eci") or -1, m.get("cyber") or -1), reverse=True)
    return {"inputs": inputs, "models": [{k: v for k, v in m.items() if v is not None} for m in ranked]}


def update_epoch():
    fresh = epoch_data(load_js(OUT)["rows"])
    old = load_js(EPOCH_OUT)
    for part, count in (("general", lambda d: sum("eci" in m for m in d.get("models", ()))),
                        ("software", lambda d: sum("sw" in m for m in d.get("models", ()))),
                        ("math", lambda d: sum("math" in m for m in d.get("models", ()))),
                        ("cyber", lambda d: sum("cyber" in m for m in d.get("models", ())))):
        if count(fresh) < max({"general": 200, "software": 60, "math": 60, "cyber": 25}[part], count(old) * 0.8):
            raise ValueError(f"only {count(fresh)} {part} ECI scores (previously {count(old)})")
    if {k: v for k, v in old.items() if k != "date"} == fresh:
        print("Epoch unchanged")
        return
    body = json.dumps({"date": f"{datetime.now(timezone.utc):%Y-%m-%d}", **fresh}, ensure_ascii=False, separators=(",", ":"))
    EPOCH_OUT.write_text(f"const EPOCH = {body};\n", encoding="utf-8", newline="\n")
    models = fresh["models"]
    print(f"wrote {len(models)} Epoch models, {sum('aa' in m for m in models)} matched to AA; "
          + ", ".join(f"{sum(k in m for m in models)} {k}" for k in ("eci", "sw", "math", "cyber")))


def arc_results(page):
    """ARC Prize's verified ARC-AGI-3 results, one per model and effort: the standard harness, which
    ARC ranks by, and the provider-adapter run, each with what that whole run cost."""
    for group in array(page_data(page), "groups"):
        for row in group["rows"]:
            runs = (("p:board-arc-agi-3", row["evaluations"].get("v3_Semi_Private")),
                    ("p:board-arc-agi-3-adapter", row.get("providerAdapterEvaluation")))
            scores = {key + suffix: rounded(run[field]) for key, run in runs if isinstance(run, dict) and run.get("display")  # else "$undefined"
                      for suffix, field in (("", "score"), (".$", "cost")) if isinstance(run.get(field), (int, float))}
            if scores:
                yield row["name"], row.get("effort") or "", scores


def match_efforts(results, rows):
    """Results by the slug of the AA row with that model and effort. A result that names no effort
    counts only where AA lists the model once. Returns them with the names that matched nothing."""
    exact, every = {}, {}
    for r in rows:
        name = plain_name_id(r["family"])
        exact.setdefault((name, r.get("tier") or ""), r["slug"])
        every.setdefault(name, []).append(r["slug"])
    out, missed = {}, set()
    for model, effort, scores in results:
        clean_m = re.sub(r"(?i)^anthropic\s+", "Claude ", model).strip()
        if re.match(r"(?i)^(opus|sonnet|haiku|fable)\b", clean_m):
            clean_m = "Claude " + clean_m
        name, tier = plain_name_id(clean_m), effort.lower().strip("\u2014 ")
        slug = exact.get((name, "non-reasoning" if tier == "none" else tier))
        if not slug and not tier and len(every.get(name, ())) == 1:
            slug = every[name][0]
        if slug:
            out.setdefault(slug, {}).update(scores)
        else:
            missed.add(f"{model} {effort}".strip())
    return out, missed


def osworld_json_results(payload, rows, models):
    """Official OSWorld 2.0/2.1 results from osworld-v2.xlang.ai (both Epoch model ids and AA slugs)."""
    ep_ids = {plain_name_id(m["n"]): m["id"] for m in models}
    aa_by_fam = {}
    for r in rows:
        aa_by_fam.setdefault(plain_name_id(r["family"]), []).append(r)
    tier_rank = {"non-reasoning": 0, "none": 0, "minimal": 1, "low": 2, "medium": 3, "high": 4, "xhigh": 5, "max": 6}
    ep_out, aa_out, missed = {}, {}, set()
    for row in payload.get("results", ()):
        if row.get("stepBudget") not in (500, None):
            continue
        raw_name = (row.get("model") or "").strip()
        if " w/ " in raw_name:  # third-party multi-agent wrapper around a base model
            continue
        norm = plain_name_id(re.sub(r"(?i)^kimi\s+(\d)", r"Kimi K\1", raw_name))
        ep_id = ep_ids.get(norm)
        aa_rs = aa_by_fam.get(norm)
        if not ep_id and not aa_rs:
            missed.add(raw_name)
            continue
        b_val, p_val = row.get("binaryAccuracy"), row.get("partialCredit") or row.get("partialScore") or row.get("partialAccuracy")
        if ep_id:
            mine = ep_out.setdefault(ep_id, {})
            if isinstance(b_val, (int, float)) and row.get("datasetScope") in ("full", None):
                mine["p:board-osworld-2"] = max(rounded(b_val / 100), mine.get("p:board-osworld-2", 0))
            if isinstance(p_val, (int, float)):
                mine["p:board-osworld-2-partial"] = max(rounded(p_val / 100), mine.get("p:board-osworld-2-partial", 0))
        if aa_rs:
            eff = (row.get("reasoning") or "").lower()
            want = "non-reasoning" if eff == "none" else eff
            slug = next((r["slug"] for r in aa_rs if (r.get("tier") or "").lower() == want), None)
            if not slug and (eff in ("max", "xhigh", "high", "adaptive", "enabled", "thinking", "") or tier_rank.get(want, -1) >= 4):
                slug = aa_rs[0]["slug"]
            if slug:
                mine = aa_out.setdefault(slug, {})
                if isinstance(b_val, (int, float)) and row.get("datasetScope") in ("full", None):
                    mine["p:board-osworld-2"] = max(rounded(b_val / 100), mine.get("p:board-osworld-2", 0))
                if isinstance(p_val, (int, float)):
                    mine["p:board-osworld-2-partial"] = max(rounded(p_val / 100), mine.get("p:board-osworld-2-partial", 0))
    return ep_out, aa_out, missed


def posttrainbench_results(js_text, rows):
    """PostTrainBench v1.2 aggregated scores from posttrainbench.com/scores-v1.2.js."""
    m = re.search(r'"aggregatedScores"\s*:\s*(\{.*?\})\s*,\s*"stdData"', js_text, re.S)
    if not m:
        m = re.search(r'aggregatedScores\s*:\s*(\{.*?\})\s*,\s*stdData', js_text, re.S)
    if not m:
        return {}, set()
    agg = json.loads(re.sub(r'(\{|,)\s*([a-zA-Z0-9_.-]+)\s*:', r'\1"\2":', m.group(1)))
    aa_by_fam, aa_by_model = {}, {}
    for r in rows:
        aa_by_fam.setdefault(plain_name_id(r["family"]), []).append(r)
        aa_by_model.setdefault(r["model"], []).append(r)
    out, missed = {}, set()
    for raw_k, entry in agg.items():
        avg = entry.get("avg") if isinstance(entry, dict) else None
        if not isinstance(avg, (int, float)):
            continue
        k = raw_k.lower()
        eff = ""
        for t in ("xhigh", "max", "high", "medium", "low"):
            if k.endswith("-" + t):
                eff, k = t, k[: -(len(t) + 1)]
                break
        if re.match(r"^(opus|sonnet|haiku|fable)-", k):
            k = "claude-" + k
        norm = plain_name_id(k)
        aa_rs = aa_by_fam.get(norm) or aa_by_model.get(k.replace(".", "-"))
        if not aa_rs:
            missed.add(raw_k)
            continue
        slug = next((r["slug"] for r in aa_rs if eff and (r.get("tier") or "").lower() == eff), aa_rs[0]["slug"])
        val = rounded(avg / 100)
        if val > out.get(slug, {}).get("p:board-posttrainbench-v1-2", -1):
            out[slug] = {"p:board-posttrainbench-v1-2": val}
    return out, missed


def kernelbench_results(page, rows):
    """KernelBench CUDA normalized roofline/speed score directly from kernelbench.com."""
    payload = page_data(page)
    m = re.search(r'"bench":"cuda".*?"rows":(\[.*?\])\s*\}', payload)
    if not m:
        return {}, set()
    arr = json.loads(m.group(1))
    best_prob = {}
    for r in arr:
        for c in r.get("chips") or ():
            if isinstance(c.get("score"), (int, float)):
                best_prob[c["short"]] = max(c["score"], best_prob.get(c["short"], 0))
    if not best_prob:
        return {}, set()
    aa_by_fam, aa_by_model = {}, {}
    for r in rows:
        aa_by_fam.setdefault(plain_name_id(r["family"]), []).append(r)
        aa_by_model.setdefault(r["model"], []).append(r)
    aliases = {
        "gemini4neonxhigh": ("gemini-4-neon", "xhigh"),
        "gemini4carbonhigh": ("gemini-4-carbon", "high"),
        "deepseekflash": ("deepseek-v4-1-flash", ""),
        "globalamazonergo10": ("amazon-ergo", ""),
        "gpt6astrapro": ("gpt-6-astra", "xhigh"),
        "kinetic0715": ("kimi-k3", ""),
    }
    out, missed = {}, set()
    for r in arr:
        chips = r.get("chips") or ()
        shares = [(c["score"] / best_prob[c["short"]]) if isinstance(c.get("score"), (int, float)) else 0.0 for c in chips]
        if not shares:
            continue
        score = rounded(sum(shares) / len(shares))
        raw_slug = (r.get("slug") or "").lower()
        eff = (r.get("effort") or "").lower()
        norm_s = plain_name_id(raw_slug)
        if norm_s in aliases:
            aa_m, eff_override = aliases[norm_s]
            aa_rs = aa_by_model.get(aa_m)
            eff = eff_override or eff
        else:
            norm_n = plain_name_id(re.sub(r"(?i)^(opus|sonnet|haiku|fable)\b", r"Claude \1", r.get("name") or ""))
            aa_rs = aa_by_fam.get(norm_n) or aa_by_model.get(raw_slug.replace(".", "-"))
        if not aa_rs:
            missed.add(r.get("name") or raw_slug)
            continue
        slug = next((row["slug"] for row in aa_rs if eff and (row.get("tier") or "").lower() == eff), aa_rs[0]["slug"])
        if score > out.get(slug, {}).get("p:board-kernelbench-cuda", -1):
            out[slug] = {"p:board-kernelbench-cuda": score}
    return out, missed


def rli_results(page, rows):
    """Remote Labor Index automation rates from Scale SEAL (labs.scale.com/leaderboard/rli)."""
    payload = page_data(page)
    aa_by_fam = {}
    for r in rows:
        aa_by_fam.setdefault(plain_name_id(r["family"]), []).append(r)
    out, missed = {}, set()
    for m in re.finditer(r'\{"model":"([^"]+)","version":"[^"]*","rank":\d+,"score":([0-9.]+)', payload):
        raw_name, score = m.group(1).strip(), float(m.group(2))
        clean = re.sub(r"\s*\([^)]*\)\s*", " ", raw_name).strip()
        eff = ""
        for t in ("xhigh", "max", "high", "medium", "low"):
            if re.search(rf"(?i)\b{t}$", clean):
                eff = t
                clean = re.sub(rf"(?i)\s+{t}$", "", clean).strip()
                break
        aa_rs = aa_by_fam.get(plain_name_id(clean))
        if not aa_rs:
            missed.add(raw_name)
            continue
        slug = next((r["slug"] for r in aa_rs if eff and (r.get("tier") or "").lower() == eff), aa_rs[0]["slug"])
        val = rounded(score / 100)
        if val > out.get(slug, {}).get("p:board-rli", -1):
            out[slug] = {"p:board-rli": val}
    return out, missed


def update_boards():
    """Official first-party boards (ARC-AGI-3, OSWorld 2, PostTrainBench v1.2, KernelBench CUDA,
    Remote Labor Index) plus verified lab-reported overrides from extra-scores.json."""
    rows, models = load_js(OUT)["rows"], load_js(EPOCH_OUT)["models"]
    priors_rows = load_js(PRIORS_OUT).get("rows", {})
    row_slugs = {r["slug"] for r in rows}
    arc, arc_missed = match_efforts(arc_results(download(ARC_URL).decode("utf-8")), rows)
    osw_ep, osw_aa, osw_missed = osworld_json_results(json.loads(download(OSWORLD_JSON_URL)), rows, models)
    ptb, ptb_missed = posttrainbench_results(download(POSTTRAINBENCH_URL).decode("utf-8"), rows)
    kb, kb_missed = kernelbench_results(download(KERNELBENCH_URL).decode("utf-8"), rows)
    rli, rli_missed = rli_results(download(RLI_URL).decode("utf-8"), rows)

    merged_rows = {}
    for source_map in (arc, osw_aa, ptb, kb, rli):
        for slug, vals in source_map.items():
            merged_rows.setdefault(slug, {}).update(vals)

    # Verified lab-reported scores from extra-scores.json (never overwrite an official leaderboard score)
    if EXTRA_SCORES_FILE.exists():
        for entry in json.loads(EXTRA_SCORES_FILE.read_text("utf-8")).get("scores", ()):
            slug, col, val = entry["slug"], entry["col"], entry["val"]
            if slug not in row_slugs:
                continue
            if col in merged_rows.get(slug, {}) or col in priors_rows.get(slug, {}):
                continue
            merged_rows.setdefault(slug, {})[col] = rounded(val)

    cols = [{"k": key, "g": group, "l": label, "f": fmt, "low": fmt == "$", "url": url, "sub": sub, **more}
            for key, group, label, fmt, url, sub, more in (
                ("p:board-arc-agi-3", "Reasoning", "ARC-AGI-3", "%", ARC_URL, False, {}),
                ("p:board-arc-agi-3.$", "Reasoning", "ARC-AGI-3: run cost", "$", ARC_URL, False, {}),
                ("p:board-arc-agi-3-adapter", "Reasoning", "ARC-AGI-3 provider adapter", "%", ARC_URL, True, {}),
                ("p:board-arc-agi-3-adapter.$", "Reasoning", "ARC-AGI-3 provider adapter: run cost", "$", ARC_URL, True, {}),
                ("p:board-osworld-2", "Agentic", "OSWorld 2", "%", OSWORLD_URL, False, {"epoch": True}),
                ("p:board-osworld-2-partial", "Agentic", "OSWorld 2.1 (partial credit)", "%", OSWORLD_URL, False, {}),
                ("p:board-posttrainbench-v1-2", "Agentic", "PostTrainBench v1.2", "%", "https://posttrainbench.com/?version=v1.2", False, {}),
                ("p:board-kernelbench-cuda", "Coding", "KernelBench CUDA", "%", "https://kernelbench.com/#cuda", False, {}),
                ("p:board-rli", "Professional", "Remote Labor Index", "%", RLI_URL, False, {}),
            )]
    fresh = {"cols": cols, "rows": dict(sorted(merged_rows.items())), "epoch": dict(sorted(osw_ep.items()))}
    old = load_js(BOARDS_OUT)
    for part, key, least in (("rows", "p:board-arc-agi-3", 15), ("epoch", "p:board-osworld-2", 6),
                             ("rows", "p:board-posttrainbench-v1-2", 12), ("rows", "p:board-kernelbench-cuda", 10),
                             ("rows", "p:board-rli", 10)):
        count, before = (sum(key in v for v in d.get(part, {}).values()) for d in (fresh, old))
        if count < max(least, before * 0.7):
            raise ValueError(f"only {count} {key} scores (previously {before})")
    for name, missed in (("ARC-AGI-3", arc_missed), ("OSWorld 2", osw_missed),
                         ("PostTrainBench v1.2", ptb_missed), ("KernelBench CUDA", kb_missed),
                         ("Remote Labor Index", rli_missed)):
        if missed:
            print(f"{name}: {len(missed)} results match no model here: {', '.join(sorted(missed))}")
    if {k: v for k, v in old.items() if k != "date"} == fresh:
        print("boards unchanged")
        return
    body = json.dumps({"date": f"{datetime.now(timezone.utc):%Y-%m-%d}", **fresh}, ensure_ascii=False, separators=(",", ":"))
    BOARDS_OUT.write_text(f"const BOARDS = {body};\n", encoding="utf-8", newline="\n")
    print(f"wrote boards: {len(arc)} ARC-AGI-3, {len(osw_ep)} OSWorld 2 ep / {len(osw_aa)} AA, {len(ptb)} PostTrainBench v1.2, {len(kb)} KernelBench CUDA, {len(rli)} RLI")


def update_aa():
    home = fetch()
    models, releases = array(home, "initialModels"), array(home, "releases")
    custom_file = ROOT / "custom-models.json"
    custom = custom_file.read_text("utf-8") if custom_file.exists() else "{}"
    inputs = [models, releases, custom, Path(__file__).read_text("utf-8")]
    source = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    previous = OUT.read_text("utf-8") if OUT.exists() else ""
    if source in previous and "--force" not in sys.argv:
        print("unchanged")
        return

    found = crawl(models, releases)
    for entry in json.loads(custom).get("models", []):  # your entries override AA's, field by field
        slug = entry.get("slug") or re.sub(r"[^a-z0-9]+", "-", entry["name"].lower()).strip("-")
        found[slug] = {**found.get(slug, {}), **entry, "slug": slug}

    # Best first: the page keeps the first match when showing one row per model.
    ranked = sorted(
        found.values(),
        key=lambda m: (
            m.get("intelligenceIndex") if m.get("intelligenceIndex") is not None else float("-inf"),
            (m.get("effort") or {}).get("level") or 0,
        ),
        reverse=True,
    )
    columns = [
        (group, *line.split(None, 3))
        for group, block in COLUMNS.items() for line in block.strip().splitlines()
    ]
    rows = []
    for m in ranked:
        release, suffix = m.get("release") or {}, m.get("suffix") or ""
        row = {
            "slug": m["slug"],
            "model": release.get("slug") or m["slug"],  # variants of one model share it
            "family": release.get("name") or m["name"],
            "name": m["name"],
            "creator": (m.get("creator") or {}).get("name") or "Unknown",
            "open": bool(m.get("isOpenWeights")),
            "reasoning": bool(m.get("isReasoning")),
        }
        if m.get("deprecated"):
            row["old"] = 1  # retired by AA; the page can leave these out
        effort = m.get("effort") or {}
        if effort.get("level") is not None:
            row["effort"] = effort["level"]
        if tier := effort.get("label") or (suffix.lower() if suffix.endswith("easoning") else ""):
            row["tier"] = tier
        for _, key, fmt, path, _ in columns:
            if (found_value := value(m, path, fmt[0])) is not None:
                row[key] = found_value
        rows.append(row)

    # Never replace good data with a broken scrape.
    before = previous.count('\n{"slug":')
    if len(rows) < max(100, before * 0.9):
        sys.exit(f"refusing to write: only {len(rows)} rows (previously {before})")

    cols = [
        {"k": key, "g": group, "l": label.strip(), "f": fmt[0], "low": fmt.endswith("-")}
        for group, key, fmt, _, label in columns
        if any(key in row for row in rows)
    ]
    colors = {(m.get("creator") or {}).get("name"): m["creator"]["color"]
              for m in found.values() if (m.get("creator") or {}).get("color")}
    body = ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows)
    tail = f'"rows":[\n{body}\n]}};\n'
    # "updated" is when the rows last changed. `source` is saved even if they did not,
    # so the next run does not crawl again.
    stamp = re.match(r'const DATA = \{"updated": "([^"]+)"', previous)
    updated = stamp[1] if stamp and previous.endswith(tail) else f"{datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC"
    head = json.dumps({"updated": updated, "source": source, "cols": cols,
                       "colors": dict(sorted(colors.items()))})
    OUT.write_text(f"const DATA = {head[:-1]},{tail}", encoding="utf-8", newline="\n")
    print(f"wrote {len(rows)} rows, {len(cols)} columns")


OR_AUTHORS = {
    "openai": "OpenAI", "anthropic": "Anthropic", "google": "Google", "x-ai": "SpaceXAI",
    "meta-llama": "Meta", "meta": "Meta", "deepseek": "DeepSeek", "mistralai": "Mistral",
    "moonshotai": "Kimi", "qwen": "Alibaba", "z-ai": "Z AI", "minimax": "MiniMax",
    "nvidia": "NVIDIA", "amazon": "Amazon", "cohere": "Cohere", "microsoft": "Microsoft",
    "upstage": "Upstage", "inclusionai": "InclusionAI", "tencent": "Tencent", "xiaomi": "Xiaomi",
    "baidu": "Baidu", "bytedance-seed": "ByteDance Seed", "perplexity": "Perplexity",
    "ai21": "AI21 Labs", "allenai": "Allen Institute for AI", "ibm-granite": "IBM",
    "nousresearch": "Nous Research", "stepfun": "StepFun", "stepfun-ai": "StepFun",
    "lgai-exaone": "LG AI Research", "sarvamai": "Sarvam", "kt": "Korea Telecom",
}
OR_DROP = frozenset({
    "instruct", "reasoning", "non", "preview", "experimental", "chat", "it", "base",
    "low", "medium", "high", "xhigh", "max", "minimal", "none", "effort", "thinking",
    "adaptive", "free", "beta", "exacto", "nitro", "batch", "latest", "online",
})


def speed_tokens(text):
    """Normalized model-identity multiset for matching AA slugs to OpenRouter slugs."""
    s = re.sub(r"\(.*?\)", " ", (text or "").lower())
    s = re.sub(r"(\d)\.(\d)", r"\1 \2", s)
    s = re.sub(r"(claude|gpt)[\s-]*35\b", r"\1 3 5", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    return tuple(sorted(t for t in s.split() if t not in OR_DROP and not re.fullmatch(r"20\d{6}|\d{4}", t)))


def match_openrouter(rows, or_models):
    """Map AA row slugs to OpenRouter canonical permaslugs via creator + normalized token set."""
    by_key = {}
    for m in or_models:
        mid = m.get("id") or ""
        if not mid or mid.startswith("~") or ":batch" in mid:
            continue
        if "text" not in ((m.get("architecture") or {}).get("output_modalities") or ("text",)):
            continue
        creator = OR_AUTHORS.get(mid.split("/", 1)[0])
        permaslug = m.get("canonical_slug") or mid
        slug_part = mid.split("/", 1)[-1].split(":")[0]
        name_part = (m.get("name") or "").split(":", 1)[-1]
        for cand in (slug_part, name_part):
            ts = speed_tokens(cand)
            if not ts:
                continue
            for key in ((creator, ts), (None, ts)):
                prev = by_key.get(key)
                if not prev or (":free" in prev[0] and ":free" not in mid) or len(mid) < len(prev[0]):
                    by_key[key] = (mid, permaslug)
    matched = {}
    for r in rows:
        found = None
        for scope in (r["creator"], None):
            for cand in (r["slug"], r["model"], r["family"]):
                if hit := by_key.get((scope, speed_tokens(cand))):
                    found = hit[1]
                    break
            if found:
                break
        if found:
            matched[r["slug"]] = found
    return matched


def or_window_stats(permaslug):
    """Trailing 24h rolling OpenRouter throughput (tok/s) and latency (s) across active endpoints."""
    q = urllib.parse.urlencode({"perfWorkload": "text_generation", "permaslug": permaslug,
                                "timeRange": "3d", "variant": "standard"})

    def series(metric):
        try:
            pts = json.loads(download(f"{OR_STATS_URL}/{metric}?{q}")).get("data") or []
        except (OSError, ValueError):
            return []
        recent = pts[-24:]  # trailing 24 hourly buckets = 24h rolling average
        by_ep = {}
        for pt in recent:
            for ep, val in (pt.get("y") or {}).items():
                if isinstance(val, (int, float)) and val > 0:
                    by_ep.setdefault(ep, []).append(val)
        if not by_ep:  # low-traffic model: widen to the full 3d window
            for pt in pts:
                for ep, val in (pt.get("y") or {}).items():
                    if isinstance(val, (int, float)) and val > 0:
                        by_ep.setdefault(ep, []).append(val)
        return [statistics.median(vs) for vs in by_ep.values() if vs]

    tps, lat = series("throughput-comparison"), series("latency-comparison")
    out = {}
    if tps:
        out["or"] = round(statistics.median(tps), 1)
        out["orMax"] = round(max(tps), 1)
        out["orN"] = len(tps)
    if lat:
        out["orLat"] = round(statistics.median(lat) / 1000, 2)
    return out


def aa_providers_speeds():
    """Fastest hosted API endpoint and official speed tiers (Fast/Ultrafast/Flex) per AA release."""
    page = download(AA_PROVIDERS_URL).decode("utf-8")
    prows = array(page_data(page), "initialRows")
    by_rel = {}
    for r in prows:
        rel = ((r.get("model") or {}).get("release") or {}).get("slug")
        sp = (r.get("performance") or {}).get("outputSpeed")
        if not rel or not isinstance(sp, (int, float)) or sp <= 0:
            continue
        host = (r.get("host") or {}).get("name") or ""
        label = r.get("label") or ""
        info = by_rel.setdefault(rel, {"fast": 0.0, "host": "", "tiers": {}})
        if sp > info["fast"]:
            info["fast"], info["host"] = round(sp, 1), host
        if m := re.search(r"\((fast|ultrafast|flex)\)\s*$", label, re.I):
            tier = m[1].lower()
            info["tiers"][tier] = max(round(sp, 1), info["tiers"].get(tier, 0.0))
    return by_rel


HARNESS_NAMES = {
    "claudeAgent": "Claude Code", "codex": "Codex", "antigravity": "Antigravity",
    "cursor": "Cursor", "opencode": "OpenCode", "devin": "Devin", "grok": "Grok", "pi": "Pi",
}
NATIVE_HARNESS = {"Anthropic": "Claude Code", "OpenAI": "Codex", "Google": "Antigravity", "SpaceXAI": "Grok"}


def slopalytics_speeds():
    """Real trailing-14d subscription-harness effective tok/s and s/turn from Slopalytics / T3 Code."""
    try:
        data = json.loads(download(SLOPALYTICS_URL))
    except (OSError, ValueError):
        return {}
    metrics = data.get("metrics") or []
    days = sorted({m.get("day") for m in metrics if m.get("day")})[-14:]
    if not days:
        return {}
    day_set = set(days)
    agg = {}
    for m in metrics:
        if m.get("day") not in day_set:
            continue
        mod, har = m.get("model") or "", m.get("harness") or ""
        if not mod or mod in ("Other models", "Unreported model", "Mixed models") or har not in HARNESS_NAMES:
            continue
        a = agg.setdefault((mod, HARNESS_NAMES[har]), [0, 0, 0, 0])
        a[0] += m.get("terminal") or 0
        a[1] += m.get("output") or 0
        a[2] += m.get("durationMs") or 0
        a[3] += m.get("timedTurns") or 0
    by_tok = {}
    for (mod, har), (turns, out, dur_ms, timed) in agg.items():
        if turns < 30 or out <= 0 or dur_ms <= 0:
            continue
        eff = round(out / (dur_ms / 1000), 1)
        if eff < 1.0:
            continue
        sec = round((dur_ms / 1000) / max(1, timed), 1)
        norm_mod = f"claude {mod}" if re.match(r"^(opus|sonnet|haiku|fable)\b", mod, re.I) else mod
        by_tok.setdefault(speed_tokens(norm_mod), []).append((har, turns, eff, sec))
    return by_tok


def priors_speed_tiers():
    """Official Fast/Ultrafast/Flex speed multipliers and plan usage-burn rates from mypriors."""
    try:
        st = priors_snapshot().get("speedTiers") or {}
    except (OSError, ValueError):
        return {}, {}
    by_tok = {}
    for rate in st.get("rates") or []:
        mid, tier = rate.get("modelId") or "", (rate.get("tier") or "").lower()
        if not mid or not tier:
            continue
        by_tok.setdefault(speed_tokens(mid), {})[tier] = {
            "priceMult": rate.get("priceMultiple"),
            "speedMult": rate.get("speedMultiple"),
            "src": rate.get("speedSource") or "",
        }
    plan_rates = {}
    for pr in st.get("planRates") or []:
        lab = LAB_NAMES.get(pr.get("labId"), pr.get("labId") or "").lower()
        if lab == "openai":
            creator = "OpenAI"
        elif lab == "anthropic":
            creator = "Anthropic"
        else:
            creator = pr.get("labId") or ""
        tier = (pr.get("tier") or "").lower()
        if creator and tier:
            plan_rates.setdefault(creator, {})[tier] = {
                "mult": pr.get("usageMultiple"),
                "plan": pr.get("plan") or "",
            }
    return by_tok, plan_rates


def speeds_age_hours(old):
    stamp = old.get("updated") or ""
    try:
        dt = datetime.strptime(stamp, "%Y-%m-%d %H:%M UTC").replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - dt).total_seconds() / 3600
    except ValueError:
        return 999.0


def update_speeds():
    """Build speeds.js: 24h OpenRouter + AA Providers + Slopalytics real sub speeds + mypriors speedTiers."""
    rows = load_js(OUT)["rows"]
    old = load_js(SPEEDS_OUT)
    old_rows = old.get("rows") or {}
    full = "--force" in sys.argv or "--speeds" in sys.argv or speeds_age_hours(old) >= 5.5

    or_models = json.loads(download(OR_MODELS_URL)).get("data") or []
    matched = match_openrouter(rows, or_models)
    unique_or = sorted(set(matched.values()))
    if not full:  # fast path on 5-minute AA/Epoch release triggers: only fetch brand-new models
        known = {v.get("orId") for v in old_rows.values() if v.get("or") is not None}
        unique_or = [ps for ps in unique_or if ps not in known]

    or_stats = {}
    if unique_or:
        with ThreadPoolExecutor(12) as pool:
            for ps, st in zip(unique_or, pool.map(or_window_stats, unique_or)):
                if st:
                    or_stats[ps] = st

    aa_prov = aa_providers_speeds()
    slop = slopalytics_speeds()
    mp_tiers, plan_rates = priors_speed_tiers()
    fam_sp = {}
    for r in rows:
        if isinstance(r.get("speed"), (int, float)):
            fam_sp.setdefault(r["model"], []).append(r["speed"])

    fresh_rows = {}
    for r in rows:
        slug = r["slug"]
        prev = old_rows.get(slug) or {}
        entry = {}
        ps = matched.get(slug)
        if ps:
            entry["orId"] = ps
            st = or_stats.get(ps)
            if st:
                entry.update(st)
            elif prev.get("orId") == ps:
                for k in ("or", "orMax", "orLat", "orN"):
                    if k in prev:
                        entry[k] = prev[k]
        elif prev.get("or") is not None:  # preserve historical speed if model retired from OpenRouter
            for k in ("or", "orMax", "orLat", "orId"):
                if k in prev:
                    entry[k] = prev[k]
        if prov := aa_prov.get(r["model"]):
            if prov["fast"] > 0:
                entry["fast"] = prov["fast"]
                entry["host"] = prov["host"]
            if prov["tiers"]:
                entry["tiers"] = {t: {"tps": v} for t, v in prov["tiers"].items()}
        # Merge mypriors speedTiers (adds Claude Opus Fast, GPT Fast/Flex multipliers, and plan burn rates)
        base_sp = r.get("speed") if isinstance(r.get("speed"), (int, float)) else entry.get("or")
        tok = speed_tokens(r["model"])
        mp_t = mp_tiers.get(tok) or mp_tiers.get(speed_tokens(r["family"]))
        if mp_t:
            tiers = entry.setdefault("tiers", {})
            c_rates = plan_rates.get(r["creator"]) or {}
            for tier, info in mp_t.items():
                cur = tiers.setdefault(tier, {})
                if "tps" not in cur and info.get("speedMult") and base_sp:
                    cur["tps"] = round(base_sp * info["speedMult"], 1)
                if info.get("priceMult"):
                    cur["apiMult"] = info["priceMult"]
                if pr := c_rates.get(tier):
                    if pr.get("mult"):
                        cur["planMult"] = pr["mult"]
                    if pr.get("plan"):
                        cur["plan"] = pr["plan"]
                if "tps" not in cur:
                    tiers.pop(tier, None)
            if not tiers:
                entry.pop("tiers", None)
        # Merge Slopalytics real subscription-harness effective tok/s & s/turn
        sl_list = slop.get(tok) or slop.get(speed_tokens(r["family"]))
        if sl_list:
            native = NATIVE_HARNESS.get(r["creator"])
            ordered = sorted(sl_list, key=lambda x: (x[0] != native, -x[1]))
            har, turns, eff, sec = ordered[0]
            entry["subTps"] = eff
            entry["subTurn"] = sec
            entry["subHar"] = har
            entry["subN"] = turns
            if len(ordered) > 1:
                entry["harnesses"] = {h: e for h, _, e, _ in ordered[:4]}
        if r.get("speed") is None and "or" not in entry and (sibs := fam_sp.get(r["model"])):
            entry["sib"] = round(statistics.median(sibs), 1)
        if entry:
            fresh_rows[slug] = entry

    if len(fresh_rows) < max(80, len(old_rows) * 0.7):
        raise ValueError(f"only {len(fresh_rows)} speed rows (previously {len(old_rows)})")
    if old_rows == fresh_rows and not full:
        print("speeds unchanged")
        return
    updated = f"{datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC"
    body = json.dumps({"updated": updated, "rows": dict(sorted(fresh_rows.items()))},
                      ensure_ascii=False, separators=(",", ":"))
    SPEEDS_OUT.write_text(f"const SPEEDS = {body};\n", encoding="utf-8", newline="\n")
    with_or = sum("or" in v for v in fresh_rows.values())
    with_fast = sum("fast" in v for v in fresh_rows.values())
    with_sub = sum("subTps" in v for v in fresh_rows.values())
    with_tiers = sum("tiers" in v for v in fresh_rows.values())
    print(f"wrote speeds for {len(fresh_rows)} rows ({with_or} OpenRouter 24h, {with_fast} AA providers, {with_sub} Slopalytics sub, {with_tiers} speed-tiers, fetched {len(unique_or)} OR models)")


def head_etag(url):
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "Mozilla/5.0 (compatible; aa-viewer)"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.headers.get("ETag") or r.headers.get("Last-Modified") or ""
    except OSError:
        return ""


def write_manifest():
    """Write manifest.json with upstream ETags so the 5-minute watcher detects AA/Epoch releases in <1ms."""
    with ThreadPoolExecutor(len(WATCH_URLS)) as pool:
        etags = dict(zip(WATCH_URLS, pool.map(head_etag, WATCH_URLS.values())))
    data, priors, epoch, boards, speeds = (load_js(p) for p in (OUT, PRIORS_OUT, EPOCH_OUT, BOARDS_OUT, SPEEDS_OUT))
    manifest = {
        "updated": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}",
        "data": data.get("updated") or "",
        "priors": priors.get("date") or "",
        "epoch": epoch.get("date") or "",
        "boards": boards.get("date") or "",
        "speeds": speeds.get("updated") or "",
        "etags": {k: v for k, v in etags.items() if v},
    }
    MANIFEST_OUT.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote manifest ({len(manifest['etags'])} ETags)")


def main():
    if "--speeds" in sys.argv:
        update_speeds()
        write_manifest()
        return
    if "--manifest" in sys.argv:
        write_manifest()
        return
    update_aa()
    # the other sources must never block an AA update; the last good file of each stays
    for name, update in (("mypriors", update_priors), ("Epoch AI", update_epoch),
                         ("ARC and OSWorld", update_boards), ("speeds", update_speeds),
                         ("manifest", write_manifest)):
        try:
            update()
        except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, ZeroDivisionError) as error:
            print(f"::warning::{name} data not refreshed: {error!r}")  # shows on the Actions run


if __name__ == "__main__":
    main()
