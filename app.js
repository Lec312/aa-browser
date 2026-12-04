// State, filtering, charts, model comparison, the benchmark grid, table, filters, metric picker and saved views.
const { updated, rows } = DATA;
const extra = typeof PRIORS === 'undefined' ? { date: '', cols: [], labs: [], plans: [], plan: {}, rows: {} } : PRIORS;
const epoch = typeof EPOCH === 'undefined' ? { date: '', inputs: [], models: [] } : EPOCH;
// ARC-AGI-3 per AA row and OSWorld 2 per Epoch model, from their publishers' own leaderboards
const boards = typeof BOARDS === 'undefined' ? { date: '', cols: [], rows: {}, epoch: {} } : BOARDS;
// 24h rolling OpenRouter speeds + AA Providers fastest host & speed tiers
let speeds = typeof SPEEDS === 'undefined' ? { updated: '', rows: {} } : SPEEDS;
const $ = id => document.getElementById(id);
const esc = Chart.esc;
// A write to the page is made only when it changes something: the same text or attribute written again still
// makes the browser restyle (and perhaps lay out again) everything around it. Each helper compares with the page itself,
// so nothing can go stale however else an element is written.
const setText = (el, v) => { v = String(v); if (el.textContent !== v) el.textContent = v; };
const setAttr = (el, k, v) => { v = String(v); if (el.getAttribute(k) !== v) el.setAttribute(k, v); };
const setHidden = (el, v) => { v = !!v; if (el.hidden !== v) el.hidden = v; };
const setTitle = (el, v) => { if (el.title !== v) el.title = v; };
const setData = (el, k, v) => { if (el.dataset[k] !== v) el.dataset[k] = v; };
const setVar = (el, k, v) => { v = String(v); if (el.style.getPropertyValue(k) !== v) el.style.setProperty(k, v); };
const setOn = (el, name, on) => { on = !!on; if (el.classList.contains(name) !== on) el.classList.toggle(name, on); };

// Every metric. Subscription and Local ones are worked out here because they follow the plans and hardware you pick.
const SUBSCRIPTION = [
  ['sub_cost', '$', true, 'Sub $/task'], ['sub_x', 'x', false, 'API value per $'], ['sub_tasks', 'i', false, 'Plan tasks/month'],
  ['sub_fee', '$', true, 'Plan $/month'], ['sub_run', '$', true, 'Sub index run cost'],
  ['sub_tps', 'i', false, 'Sub eff. tok/s'], ['sub_turn', 's', true, 'Sub s/turn'], ['sub_ratio', '%', false, 'Sub / API speed'],
].map(([k, f, low, l]) => ({ k, f, low, l, g: 'Subscription', free: k === 'sub_cost' || k === 'sub_run',
  url: k === 'sub_tps' || k === 'sub_turn' || k === 'sub_ratio' ? 'https://slopalytics.com' : undefined }));
const LOCAL_COLS = [
  ['local_cost', '$', true, 'Local $/task'], ['local_price', '$', true, 'Local $/M'],
  ['local_tps', 'i', false, 'Local tok/s'], ['local_time', 's', true, 'Local s/task'], ['local_q', 't', false, 'Local precision'],
].map(([k, f, low, l]) => ({ k, f, low, l, g: 'Local', free: k === 'local_cost' || k === 'local_price' }));
// Epoch AI's figures, one score per model: the index (ECI), its domain versions, training compute, and the
// benchmark results the index is fitted to. `scale: 'eci'` marks scores on one scale, which stays linear.
const eci = (k, l, more) => ({ k, l, f: 'n', g: 'ECI', scale: 'eci', url: 'https://epoch.ai/eci', ...more });
const EPOCH_COLS = !epoch.models.length ? [] : [
  eci('eci', 'ECI'), eci('eci_ci', 'ECI 90% interval', { f: 't', scale: '' }), eci('eci_sw', 'Software ECI'),
  eci('eci_math', 'Math ECI'), eci('eci_cyber', 'Cyber ECI'),
  { k: 'flops', l: 'Training compute (FLOP)', f: 'F', low: true, g: 'ECI', url: 'https://epoch.ai/data/ai-models' },
  { k: 'access', l: 'Access', f: 't', g: 'ECI' }, { k: 'country', l: 'Country', f: 't', g: 'ECI' },
  ...epoch.inputs.map(i => ({ k: i.k, l: `${i.l} · ${i.cyber ? 'cyber' : 'ECI'} input`, f: '%', g: 'ECI inputs', fam: i.k, edi: i.edi,
    url: 'https://epoch.ai/data/eci-documentation/data' })),
].map(c => ({ ...c, epoch: true }));
const SPEED_COLS = [
  { k: 'speed_max', g: 'Price & latency', l: 'Fastest API tok/s', f: 'i', low: false, url: 'https://artificialanalysis.ai/leaderboards/providers' },
];
const COL = new Map([
  { k: 'creator', g: 'Overview', l: 'Creator', f: 't' }, { k: 'plan', g: 'Subscription', l: 'Plan', f: 't' },
  ...DATA.cols, ...SPEED_COLS, ...SUBSCRIPTION, ...LOCAL_COLS, ...extra.cols, ...boards.cols, ...EPOCH_COLS,
].map(c => [c.k, { ...c }]));
// A benchmark's own run cost is in API dollars. Its price on a plan is the same run at the model's share of the API price,
// so each has a twin (`k.$s`) worked out with the plans; the twin is what is charted when Subscription is the cost chosen.
const OWN_SUB = [];  // [own cost key, its price on a plan]
if (extra.plans.length) for (const c of [...COL.values()]) if (c.k.endsWith('.$')) {
  const twin = c.k + 's';
  COL.set(twin, { ...c, k: twin, l: c.l.replace(/cost$/, 'sub cost'), priced: true });
  OWN_SUB.push([c.k, twin]);
}
const label = k => COL.get(k).l;
const plottable = k => COL.has(k) && COL.get(k).f !== 't';

for (const r of rows) Object.assign(r, extra.rows[r.slug], boards.rows[r.slug]);
const bySlug = new Map(rows.map(r => [r.slug, r]));

// One row per model Epoch scores, strongest first. Where it is also an AA model, it is that model (hiding
// or pinning it holds on every chart) with AA's figures for its best variant beside Epoch's.
const ecis = epoch.models.map(m => {
  const theirs = { released: m.date, eci: m.eci, eci_ci: m.lo === undefined ? undefined : `${m.lo.toFixed(1)}–${m.hi.toFixed(1)}`,
    eci_sw: m.sw, eci_math: m.math, eci_cyber: m.cyber, flops: m.flops, access: m.access, country: m.country, ...m.s,
    ...boards.epoch[m.id] };
  for (const k in theirs) if (theirs[k] === undefined || theirs[k] === '') delete theirs[k];
  const aa = bySlug.get(m.aa), size = m.params === undefined ? {} : { params: m.params / 1e9 };
  if (!aa) return { slug: 'epoch:' + m.id, model: 'epoch:' + m.id, family: m.n, name: m.n, creator: m.org,
    open: m.access.startsWith('Open weights'), ...size, ...theirs, only: true, page: m.slug };
  const row = { ...size, ...aa, ...theirs, name: aa.family, costed: aa.name, page: m.slug };
  for (const k of ['tier', 'effort', 'reasoning']) delete row[k];  // Epoch scores a model once, at its best
  // AA's own table can show the scores too
  for (const k of ['eci', 'eci_ci', 'eci_sw', 'eci_math', 'eci_cyber', 'flops']) if (k in theirs) aa[k] = theirs[k];
  return row;
});
for (const r of ecis) if (!bySlug.has(r.slug)) bySlug.set(r.slug, r);

const models = Map.groupBy(rows, r => r.model);  // each model's effort variants, best model first
for (const r of ecis) if (!models.has(r.model)) models.set(r.model, [r]);  // then those only Epoch has
const labOf = model => models.get(model)[0].creator;
const labModels = Map.groupBy(models.keys(), labOf);  // each lab's models, best first

// Where a lab is based, for the Geo buttons: US, EU (Europe: the EU, the UK and Switzerland), CN, KR, or Other (Canada, Israel, India, the Gulf and the rest)
const GEO = [['US', 'the United States'], ['EU', 'Europe (the EU, the UK and Switzerland)'], ['CN', 'China'], ['KR', 'South Korea'], ['Other', 'anywhere else']];
const LAB_GEO = Object.fromEntries(Object.entries({
  US: 'OpenAI|Google|Anthropic|SpaceXAI|Meta|NVIDIA|Amazon|IBM|Liquid AI|Allen Institute for AI|Nous Research|Thinking Machines|Perplexity|Microsoft|Microsoft Research|Inception|ServiceNow|Reka AI|Reflection|Databricks|Prime Intellect|Snowflake|Arcee AI|Deep Cogito|Hugging Face|MosaicML|Salesforce|Cerebras Systems',
  CN: 'Alibaba|DeepSeek|Z AI|InclusionAI|Kimi|Xiaomi|MiniMax|StepFun|China Mobile|Tencent|OpenBMB|Baidu|Nanbeige|AI9Stars|ByteDance|ByteDance Seed|LongCat|KwaiKAT|Joy Future Academy|Nex AGI|OpenChat|Baichuan|01.AI',
  EU: 'Mistral|Multiverse Computing|Swiss AI Initiative|Stability AI',
  KR: 'Upstage|LG AI Research|Korea Telecom|Motif Technologies|Trillion Labs|SK Telecom|Naver',
}).flatMap(([geo, labs]) => labs.split('|').map(lab => [lab, geo])));
const COUNTRY_GEO = { 'United States of America': 'US', China: 'CN', 'South Korea': 'KR', France: 'EU', Germany: 'EU', 'United Kingdom': 'EU', Switzerland: 'EU', Spain: 'EU', Italy: 'EU', Netherlands: 'EU', Sweden: 'EU', Finland: 'EU' };
const geoOf = r => LAB_GEO[r.creator] ?? COUNTRY_GEO[r.country] ?? 'Other';  // a lab by name, else the country Epoch gives its model

// A chart or a table sorted by one of Epoch's figures lists Epoch's models; every other lists AA's.
const onEpoch = (...keys) => keys.some(k => COL.get(k)?.epoch);
const poolOf = (...keys) => onEpoch(...keys) ? ecis : rows;

// ---- benchmark categories and families ----
// Every other group is a benchmark category. Versions of one benchmark share a family, and a whole
// family is filed under the category most of it is in, so all of it is found in one place.
const BASIC = ['Subscription', 'Local', 'Overview', 'ECI', 'Price & latency'];
// A benchmark is filed by its topic, not by the site or the index it came from, and a category is a whole kind of work:
// coding is one category whether the benchmark has the model work in a terminal, a repository, a contest or a web page.
const CATEGORIES = ['Indexes', 'Coding', 'Agents', 'Math', 'Science', 'Reasoning', 'Knowledge', 'Long context', 'Professional work',
  'Vision & audio', 'Games', 'Creative', 'Behavior & preference', 'Security', 'Serving & cost'];
const TOPICS = [  // [category, its benchmarks as patterns on the lowercase name]; the first category to match files a benchmark
  ['Security', /cyber index|cwe-bench|cybergym|deepsec|cyberbench|honeybench|cybench|\bctf|nl2bash|cti-realm|exploit|scone-bench|xbow|sec-bench|cve-bench|cyscenario|aisi/],
  ['Coding', /frontiercode|frontierswe|swe[- ]?(bench|atlas)|terminal-?bench|cursorbench|code migration|bug hunt|nl2repo|programbench|mirrorcode|\bgso\b|aider|livecodebench|\bioi\b|ale-bench|scicode|kernelbench|weirdml|frontiercs|arena webdev|vibe code|duellab|threejseval|code2video|vulcanbench|kingbench|sudo l7|weightbench|\bitbench|sre bench|arena text · coding|arena text · industry: software/],
  ['Agents', /^osworld|^tau|automationbench|enterpriseops|enterprisebench|company agent bench|the agent company|handbook\.md|vending-bench|frontiermemory|metr time horizons|deepresearchbench|posttrainbench|frontierrsi|rsi-infra|openworldengineer|bigym|cad arena|cadeval|agent arena/],
  ['Math', /\baime\b|math-500|math level 5|gsm8k|matharena|frontiermath|riemann|proofbench|arxivmath|brokenarxiv|arxivlean/],
  ['Science', /critpt|frontier ?physics|gpqa|biomysterybench|^vials|mysterymechanism|surface evolver/],
  ['Long context', /^m?lcr$|fiction\.livebench|cl-bench/],
  ['Reasoning', /arc-agi|mystery game|llm2014|simplebench|lisanbench|\blivebench|ppbench|dtbench|lmca/],
  ['Knowledge', /\bhle\b|humanity's last exam|omniscience|hallucination rate|mmlu|simpleqa|triviaqa|openbookqa|^bbh|arc ai2|winogrande|hellaswag|^piqa|^anli|lambada|bullshitbench|krillionbench|^ugi( natint)?$/],
  ['Professional work', /^gdp|briefcase|apex|agents' last exam|mka climb|remote labor|corpo|rwe-bench|analyst agent|finance agent|deepfinance|excel modeling|ramp accounting|taxeval|tax agent|dayjob|financial coaching|harvey|legal research|legalbench|public benefits|medscribe|medcode|healthbench|prinzbench/],
  ['Vision & audio', /mmmu|roboflow|chartography|humanity's (sixth sense|first exam)|^sage$|shadowbench|penalty bench|blueprint-bench|furniture assembly|vpct|geobench|hearing bench|arena vision/],
  ['Games', /chess|mazebench|ebr-bench|earthborne|spireclimb|balrog/],
  ['Creative', /creative story|eq-bench|ugi writing|slop index|3d elo|minebench|voxelbench|wojak|spectrobench|clutterbench|frontier design|gamefeel/],
  ['Behavior & preference', /ifbench|yesman|agi-pilled|ugi willingness|personalitybench|human intelligence index|^arena text/],
];
const MOVED = { Agentic: 'Agents', Composite: 'Indexes', Safety: 'Security', Professional: 'Professional work', Vision: 'Vision & audio',
  Behavior: 'Behavior & preference', Preference: 'Behavior & preference', 'ECI inputs': 'Reasoning' };  // where a benchmark none of the patterns knows goes, by the group it came in
const FAMILIES = [  // names too unlike each other for the rule below
  ['Terminal-Bench', /terminal-?bench/], ['SWE', /swe[- ]?(bench|atlas|lancer)|frontierswe/], ['FrontierCode', /frontiercode/],
  ['FrontierMath', /frontiermath/], ['ARC-AGI', /arc-agi/], ['HLE', /\bhle\b|humanity's last exam/], ['GPQA', /gpqa/], ['MMLU', /mmlu/],
  ['OSWorld', /osworld/], ['AIME', /\baime\b/], ['GDP', /^gdp/], ['CritPt', /critpt/], ['Omniscience', /omniscience|hallucination rate/],
  ['HealthBench', /healthbench/], ['Chess', /chess/], ['GameFeel', /gamefeel/], ['EQ-Bench', /eq-bench/],
  ['PersonalityBench', /personalitybench/], ['Tau', /^tau ?(2|banking)/], ['DAYJOB', /^dayjob/], ['T3 Code', /^t3 code/],
];
// otherwise a family is the name without versions, dates and brackets
const unversioned = name => name.replace(/\s*\(.*?\)|:.*$|(\s+|\b)v?\d+([.\-/]\d+)*\b|\s+main\b/gi, '').trim();
const familyOf = c => FAMILIES.find(([, pattern]) => pattern.test(c.l.toLowerCase()))?.[0]
  ?? (unversioned(c.l).toLowerCase().replace(/[^\p{L}]/gu, '') || c.l);
const ownRun = /\.(\$s?|t)$/;  // the cost (in API dollars, or on a plan) or time measured on a benchmark's own runs
const scores = [...COL.values()].filter(c => !BASIC.includes(c.g) && !ownRun.test(c.k));
for (const c of scores) c.fam ??= familyOf(c);
const familyName = new Map();
for (const [id, list] of Map.groupBy(scores, c => c.fam)) {
  const main = list.filter(c => !c.sub);
  const home = [...Map.groupBy(main.length ? main : list, c => c.g)].sort((a, b) => b[1].length - a[1].length)[0][0];
  for (const c of list) c.tab = home;
  familyName.set(id, FAMILIES.some(([name]) => name === id) ? id
    : unversioned(list.map(c => c.l).sort((a, b) => a.length - b.length)[0]) || id);
}
const topicOf = c => c.l.endsWith(' · cyber input') ? 'Security' : TOPICS.find(([, own]) => own.test(c.l.replace(/ · (ECI|cyber) input$/, '').toLowerCase()))?.[0];
for (const c of scores) c.tab = topicOf(c) ?? MOVED[c.tab] ?? c.tab;
for (const c of COL.values()) if (ownRun.test(c.k)) c.tab = COL.get(c.k.replace(ownRun, ''))?.tab;
const section = c => c.tab ?? c.g;
const rank = g => [...BASIC, ...CATEGORIES].indexOf(g) + 1 || 99;
const tally = pool => {  // how many rows hold each metric, from one pass over what the rows hold
  const n = new Map();
  for (const r of pool) for (const k in r) if (r[k] !== undefined) n.set(k, (n.get(k) ?? 0) + 1);
  return n;
};
const tallies = new Map([rows, ecis].map(pool => [pool, tally(pool)]));
const coverage = new Map(scores.map(c => [c.k, tallies.get(poolOf(c.k)).get(c.k) ?? 0]));
function byFamily(list) {  // families side by side, the best covered first
  const reach = new Map();
  for (const c of list) reach.set(c.fam, Math.max(reach.get(c.fam) ?? 0, coverage.get(c.k)));
  return [...list].sort((a, b) => reach.get(b.fam) - reach.get(a.fam) || a.fam.localeCompare(b.fam)
    || coverage.get(b.k) - coverage.get(a.k) || a.l.localeCompare(b.l));
}
// The indexes are not benchmarks (they have columns of their own), but they are what Indexes is about, so its grid starts with them.
const INDEXES = ['ii', 'eci', 'eci_sw', 'eci_math', 'eci_cyber'].filter(k => COL.has(k));
for (const k of INDEXES) { const c = COL.get(k); c.fam ??= k; familyName.set(c.fam, c.l); coverage.set(k, tallies.get(poolOf(k)).get(k) ?? 0); }
// Consolidate scattered mirrors & superseded versions (e.g. 14 Terminal-Bench tiles -> Terminal-Bench 4.1 + Science)
// so category tabs stay crisp by default; every archived copy stays one click away behind "all versions" or search.
const PROMOTE_MAIN = new Set(['p:frontiermath-tiers-1-3-v2', 'p:ramp-swebench-v2-bash']);
const DEMOTE_SUB = new Set([
  'p:swe-atlas-qna-v1-1', 'p:swe-atlas-refactoring-v1-1', 'p:swe-atlas-tw-v1-1',
  'p:vals-rsi-index-v1.1-compression', 'p:vals-rsi-index-v1.1-harness-engineering',
  'p:vals-rsi-index-v1.1-lm-training', 'p:vals-rsi-index-v1.1-post-training',
  'p:aa-deepsec-bench-refusal-rate', 'p:aa-cwe-bench-refusal-rate', 'p:aa-cybergym-e2e-refusal-rate',
]);
const SUPERSEDED = new Set([
  // Terminal-Bench: keep tb41 (AA, 179+ models, 24/24 frontier) + tb_sci
  'p:terminalbench-4.1', 'tb40', 'p:vals-terminal-bench-4', 'p:terminalbench-4',
  'tb21', 'p:vals-terminal-bench-2-1', 'p:terminalbench-2.1', 'tb_hard',
  'ep:Terminal Bench', 'p:vals-terminal-bench-2', 'p:terminalbench-2',
  'p:bh-long-horizon-terminal-bench-1.0', 'p:vals-terminal-bench-science',
  // FrontierCode: keep fc20
  'p:frontiercode-2.0-main', 'fc', 'ep:FrontierCode', 'p:frontiercode-1.1-main', 'p:frontiercode-1.1-extended',
  // SWE family: keep canonical latest per distinct suite
  'ep:FrontierSWE', 'p:frontierswe-v1', 'p:bh-swe-bench-pro-public',
  'p:swe-atlas-qna', 'p:bh-swe-atlas-test-writing', 'p:bh-swe-atlas-refactoring',
  'p:bh-swe-bench-verified', 'p:epoch-swe-bench-verified',
  // Coding mirrors & superseded versions
  'p:bh-cursorbench-4.0', 'p:vals-code-migration', 'p:deepswe-1', 'p:noahbench-v1',
  'p:vals-vcb-1-100', 'p:weirdml-v2', 'ep:WeirdML', 'ep:WeirdML v3',
  'ep:MirrorCode', 'p:vals-lcb', 'ep:Aider polyglot', 'ep:GSO-Bench',
  'p:kernelbench-com-cuda',
  // Agents mirrors & superseded versions
  'p:board-osworld-2', 'p:osworld-2', 'ep:OSWorld 2.0', 'p:osworld-verified', 'ep:OSWorld',
  'p:automationbench', 'ep:PostTrainBench', 'p:posttrainbench-v1.1', 'p:bg-posttrainbench-v1',
  'p:bh-toolathlon-pre-verified', 'ep:METR Time Horizons',
  // Math mirrors & superseded versions
  'ep:FrontierMath-Tier-4-v2-Private', 'ep:FrontierMath-Tiers-1-3-v2-Private',
  'ep:FrontierMath-2025-02-28-Private', 'ep:FrontierMath-Tier-4-2025-07-01-Private',
  'ep:OTIS Mock AIME 2024-2025', 'p:vals-aime', 'p:vals-math500', 'ep:MATH level 5', 'ep:GSM8K',
  'ep:ProofBench', 'p:bh-matharena-apex-2025', 'p:bh-matharena-apex-shortlist-2025',
  'p:bh-matharena-arxivmath-2026-06', 'p:bh-matharena-arxivmath-2026-08',
  'p:bh-matharena-brokenarxiv-2026-06', 'p:bh-matharena-brokenarxiv-2026-08',
  'p:bh-matharena-hmmt-2025-11',
  // Science mirrors & superseded versions
  'p:frontierphysics', 'p:bg-frontierphysics', 'critpt',
  'gpqa', 'ep:GPQA diamond', 'p:vals-gpqa',
  // Reasoning mirrors & superseded versions
  'ep:ARC-AGI', 'ep:ARC-AGI-2', 'p:arc-agi-1',
  'ep:Mystery Game Puzzles', 'ep:SimpleBench',
  // Knowledge mirrors & superseded versions
  'hle', 'p:hle-text-only', 'ep:SimpleQA Verified', 'p:simpleqa-verified',
  'p:vals-mmlu-pro', 'p:aa-global-mmlu-lite', 'ep:MMLU',
  'p:bg-winogrande', 'p:bg-triviaqa', 'p:bg-arc-ai2', 'p:bg-hellaswag', 'p:bg-openbookqa',
  // Professional work mirrors & superseded versions
  'p:bh-surge-gdp-pdf-100-tasks', 'p:bg-gdpx', 'ep:GDPval',
  'apex', 'p:bg-mercor-apex', 'p:vals-harvey-legal-agent',
  'p:vals-excel-modeling', 'p:vals-finance-agent-v2', 'p:vals-public-benefits-bench-v1',
  'ep:Remote Labor Index', 'p:bg-remote-labor-index',
  // Long context, Vision, Games, Creative, Security, Serving mirrors & superseded versions
  'lcr', 'p:babyvision', 'p:chartography', 'p:bg-clockbench', 'p:vals-mmmu', 'p:bh-mmmu',
  'ep:Furniture Assembly', 'p:zerobench-main', 'ep:Chess Puzzles', 'ep:EBR-bench', 'ep:SpireClimb',
  'p:gamefeel-re-v1.5.2', 'p:gamefeel-re-v1.5.1', 'p:gamefeel-re',
  'p:gamefeel-v1.5.2', 'p:gamefeel-v1.5.1', 'p:gamefeel-v1.5', 'p:gamefeel', 'p:bg-eqbench',
  'ep:Cybench', 'epc:CyberGym', 'ep:ExploitBench', 'p:bg-honeybench', 'p:t3-minutes-per-turn',
]);
for (const c of scores) {
  if (PROMOTE_MAIN.has(c.k)) c.sub = false;
  else if (DEMOTE_SUB.has(c.k)) c.sub = true;
}
const SPECIAL = ['top', 'timeline'];  // tabs of the row that hold chosen charts rather than one category's benchmarks
const tabs = [...new Set(scores.map(c => c.tab))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
// What to know about a benchmark, on hover: who runs it and what Epoch AI's Benchmark Reviews found (checked on 2026-11-30).
// It shows wherever the benchmark is charted, in its category and in Top Benchmarks.
const NOTES = new Map(Object.entries({
  ii: 'Nine evaluations in one score, most of its weight on private test sets.',
  eci: 'Epoch AI\'s Capabilities Index: one score fitted to many benchmarks, so models that took different ones can be compared.',
  hle_d: 'The cleaned 1,000-question Humanity\'s Last Exam, run by AA. Epoch audit: the original HLE is flawed; Diamond is not yet audited.',
  'p:frontiermath-tier-4-v2': 'The hardest tier, run by Epoch AI. The leaders are at its ceiling: see FrontierMath Erdős.',
  critpt_hard: 'Research physics: the private 40-problem hard subset, run by AA. Epoch audit: v1 is flawed; v2 is not yet audited.',
  'p:board-arc-agi-3': 'ARC Prize\'s verified scores on its standard harness, which it ranks by. Epoch audit: flawed.',
  fc20: 'Cognition\'s private coding tasks, graded on whether a maintainer would merge the change. Run by AA.',
  tb41: 'Run by AA. Epoch audit: 4.0.0 is flawed; 4.1 reworks its graders and is not yet audited.',
  tb_sci: 'Scientific research workflows in a terminal, run by AA.',
  'p:board-osworld-2': 'Long computer-use tasks (binary completion), from the official OSWorld 2.x board.',
  'p:board-osworld-2-partial': 'Long computer-use tasks (OSWorld 2.1 partial credit): official xlang board plus verified lab-reported system card scores.',
  'p:frontiermath-erdos': 'Open Erdős problems, to be proved in Lean; run by Epoch AI. Far from its ceiling.',
  omni: 'Recall without tools, with made-up answers counted against. Epoch audit: verified.',
  'p:frontierswe-v2': 'Software projects with a 20-hour budget each; from frontierswe.com (plus verified lab-reported scores).',
  'p:ramp-swebench-v2-bash': '500 private production backend PRs from Ramp\'s codebase, evaluated in a standardized bash harness.',
  'p:board-rli': 'The share of real, paid remote-work projects an AI fully completes (Center for AI Safety, Scale SEAL).',
  'p:board-posttrainbench-v1-2': 'Agents doing AI research: post-training a base model on their own (PostTrainBench v1.2).',
  'p:board-kernelbench-cuda': 'Audit-first GPU CUDA kernel optimization on real inference engine workloads (kernelbench.com).',
  'p:mazebench': 'Learning an unfamiliar 3D puzzle game by playing it. Epoch audit of v1.1: verified.',
  'p:weirdml-v3': 'Writing code for unfamiliar machine-learning problems (WeirdML v3). Epoch audit of v2: verified.',
}));
// Top Benchmarks: the measures of coding, best known first, and the two indexes that frame them. Each is a key and a name.
const MEASURES = [
  ['ii', 'AA Intelligence Index v5'], ['eci', 'ECI'],
  ['fc20', 'FrontierCode 2.0'], ['tb41', 'Terminal-Bench 4.1'], ['p:bh-scale-swe-bench-pro-v2-full', 'SWE-Bench Pro V2'],
  ['p:swe-atlas-v1-1', 'SWE Atlas v1.1'], ['p:frontierswe-v2', 'FrontierSWE v2'], ['p:cursorbench', 'CursorBench v4.1'],
  ['p:ramp-swebench-v2-bash', 'Ramp SWE-Bench v2'], ['p:bughunt', 'Bug Hunt Bench'], ['p:arena-webdev', 'Arena WebDev'],
  ['p:vals-vibe-code-v1-1', 'Vibe Code Bench v1.1'], ['scicode', 'SciCode'], ['p:vals-code-migration-v1.1', 'Code Migration v1.1'],
  ['p:epoch-mirrorcode', 'MirrorCode'], ['p:vals-programbench-v1', 'ProgramBench v1'], ['p:board-kernelbench-cuda', 'KernelBench CUDA'],
  ['p:weirdml-v3', 'WeirdML v3'], ['p:vals-ioi-v2', 'IOI'],
];
// Mark superseded mirrors, pre-mid-2026 retired benchmarks (< 2 recent non-retired models), and small single-lab cyber inputs as legacy.
const KEEP_ACTIVE = new Set([...INDEXES, ...MEASURES.map(([k]) => k), ...boards.cols.map(c => c.k)]);
const recentAA = rows.filter(r => !r.retired && (r.released || '') >= '2026-07');
const recentEP = ecis.filter(r => !r.retired && (r.released || '') >= '2026-07');
for (const c of scores) {
  if (SUPERSEDED.has(c.k)) { c.legacy = true; continue; }
  if (KEEP_ACTIVE.has(c.k)) continue;
  const pool = poolOf(c.k) === ecis ? recentEP : recentAA;
  let recent = 0;
  for (const r of pool) if (r[c.k] !== undefined && ++recent >= 2) break;
  if (recent < 2 || (c.k.startsWith('epc:') && (coverage.get(c.k) ?? 0) < 12)) c.legacy = true;
}
// A chart of the grid is [across, up, what to call it, its name, what to know about it]; with no `across` it is
// charted against what you pick (Sub $ at first). A row with no `up` is a heading.
const known = list => list.filter(([x, y]) => !y || COL.has(y) && (!x || COL.has(x)));
const TOP = known(MEASURES.map(([k, name]) => ['', k, undefined, name, NOTES.get(k)]));
// Timeline: the same measures over release date, so what each new model moved can be seen, and ECI's own views.
const over = ([y, name, about]) => ['released', y, 'over time', name, about];
const TIMELINE = known([
  ...MEASURES.slice(0, 2).map(([k, name]) => over([k, name, NOTES.get(k)])), ...['eci_sw', 'eci_math', 'eci_cyber'].map(y => over([y])),
  ...MEASURES.slice(2).map(([k, name]) => over([k, name, NOTES.get(k)])),
  ['', '', 'ECI'], ['flops', 'eci', 'vs training compute'], ['eci', 'eci_sw', 'vs ECI'], ['eci', 'eci_math', 'vs ECI'], ['eci', 'eci_cyber', 'vs ECI'],
]);
const listed = [...[...COL.values()].filter(c => BASIC.includes(c.g)),  // the order the metric picker uses: active benchmarks before legacy
  ...byFamily(scores.filter(c => !c.legacy)).flatMap(c => [c, COL.get(c.k + '.$'), COL.get(c.k + '.t')].filter(Boolean)),
  ...byFamily(scores.filter(c => c.legacy)).flatMap(c => [c, COL.get(c.k + '.$'), COL.get(c.k + '.t')].filter(Boolean))];
const publisher = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const sources = new Map();
const source = c => sources.get(c.k) ?? sources.set(c.k, c.k.startsWith('p:') || c.epoch ? publisher(c.url) : c.tab || INDEXES.includes(c.k) ? 'AA' : '').get(c.k);
const wordsOf = text => text.toLowerCase().split(/\s+/).filter(Boolean);
const found = (c, words) => {
  const text = `${c.l} ${section(c)} ${familyName.get(c.fam) ?? ''} ${source(c)}`.toLowerCase();
  return words.every(w => text.includes(w));
};

const DEFAULT = {
  view: 'graphs', q: '', open: '', reasoning: '1', efforts: false, priced: false, mine: false, pinnedOnly: false,
  latest: true,  // keep only the newest version of each model line (e.g. Fable 5.2 hides 5.1, while GPT-6 Luna stays if no newer Luna exists)
  retired: true,  // the models Artificial Analysis has retired, which keep their scores; off leaves them out
  apiOnly: false,  // only the models priced at API rates (no plan of their lab near the price chosen); `priced` is the opposite, Sub only; neither is both
  labs: [], labsOnly: false, hidden: [],  // `labs` are the hidden ones, or with labsOnly the only ones shown
  ranges: {}, plans: {}, pins: [], tier: 200,  // `tier`: the monthly price a plan is picked near on every lab (20, 100 or 200: $200 is the default), or 0 (Top) for each lab's dearest up to $200
  x: 'sub_cost', y: 'ii', xscale: 'lin', yscale: 'lin', zoom: null, frontier: true, labels: true, lines: true, trim: true,  // scale: lin, log or toe
  bars: false,  // the large chart as bars, sorted by the vertical metric, instead of dots
  vert: false,  // the bars stand up, left to right, instead of lying in a list (only with bars)
  priceBars: 'x',  // standing bars: a second set over them in the same column: 'x' follows the horizontal metric, or a fixed 'sub_cost', 'cost' or 'speed'; '' for none
  bars3: 'time',  // and a third set over that (one that is not already shown): 'time', 'cost', 'sub_cost' or 'speed'; '' for none
  topN: 0,  // standing bars: only the best this many (a pinned model stays), or 0 for every model
  geo: [],  // only the labs based in these places (US, EU, CN, KR, Other), or every lab when none is picked
  tx: ['sub_cost', 'cost', 'time', 'speed', 'price_in', 'price_out', 'out_tokens', 'ctx', 'openness', 'params'], ty: ['ii'],
  cols: ['ii', 'eci', 'sub_cost', 'cost', 'sub_x', 'plan', 'time', 'speed', 'price_in', 'price_out', 'ctx', 'hle_d', 'tb41', 'gdpval'],
  sort: 'ii', dir: -1,
  compare: {},  // model -> colour slot, which it keeps while others come and go
  tab: 'top', find: '', fam: '', bx: 'sub_cost', ebx: 'released', own: false, splits: false, allBench: false,  // the grid under the large chart
  expanded: false, split: 0.6,  // whether the grid is raised, and the share of the screen a raised layer takes
};
if (!extra.plans.length) Object.assign(DEFAULT, { x: 'cost', bx: 'cost' });
// State is whatever differs from DEFAULT. It lives in the URL (to share) and in this browser (to come back to).
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};
// Compared models take these colours, in an order chosen to stay apart for colour-blind readers too.
const SERIES = [['#2a78d6', '#3987e5'], ['#eb6834', '#d95926'], ['#1baf7a', '#199e70'], ['#eda100', '#c98500'],
  ['#e87ba4', '#d55181'], ['#008300', '#0ca30c'], ['#6250d6', '#9085e9'], ['#e34948', '#e66767']];
const kind = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
const SCALES = ['lin', 'log', 'toe'];
const TIERS = [0, 20, 100, 200];  // what the Sub plans tab can price every lab's plan near, in $ a month (0: each lab's own dearest)
const basisOf = () => S.priced ? 'sub' : S.apiOnly ? 'api' : 'both';  // which prices are shown: Sub only, both, or API only
const nextTier = () => TIERS[(TIERS.indexOf(S.tier) + 1) % TIERS.length];
const tierSays = tier => tier ? `Every lab on its plan nearest $${tier} a month` : 'Every lab on its own top plan (up to $200)';
function clean(saved) {  // links and storage are untrusted: keep only values shaped like the defaults
  const s = structuredClone(DEFAULT);
  for (const k in DEFAULT)
    if (saved && Object.hasOwn(saved, k) && (k === 'zoom' || kind(saved[k]) === kind(DEFAULT[k]))) s[k] = saved[k];
  // links and saved views from before the toe scale had a log switch each way (`xlog`, `ylog`), on or off
  for (const a of ['x', 'y']) if (saved?.[a + 'scale'] === undefined && saved?.[a + 'log'] === true) s[a + 'scale'] = 'log';
  for (const a of ['x', 'y']) if (!SCALES.includes(s[a + 'scale'])) s[a + 'scale'] = 'lin';
  // links and saved views from before labs could be hidden listed the ones to show, as `creators`
  if (Array.isArray(saved?.creators) && saved.creators.length && !saved.labs) Object.assign(s, { labs: saved.creators, labsOnly: true });
  const known = [...new Set(s.labs)].filter(lab => labModels.has(lab));
  if (s.labs.length && !known.length) s.labsOnly = false;
  s.labs = known;
  s.hidden = [...new Set(s.hidden)].filter(model => models.has(model));
  s.cols = s.cols.filter(k => COL.has(k));
  s.tx = s.tx.filter(plottable);
  s.ty = s.ty.filter(plottable);
  for (const k of ['x', 'y']) if (!plottable(s[k])) s[k] = DEFAULT[k];
  if (!COL.has(s.sort)) s.sort = DEFAULT.sort;
  s.ranges = Object.fromEntries(Object.entries(s.ranges).filter(([k, v]) => plottable(k) && Array.isArray(v)));
  const taken = new Set();
  s.compare = Object.fromEntries(Object.entries(s.compare).filter(([model, slot]) =>
    models.has(model) && Number.isInteger(slot) && slot >= 0 && slot < SERIES.length && !taken.has(slot) && !!taken.add(slot)));
  if (!['graphs', 'table', 'compare'].includes(s.view)) s.view = DEFAULT.view;
  if (!['', 'x', 'sub_cost', 'cost', 'speed'].includes(s.priceBars)) s.priceBars = DEFAULT.priceBars;
  if (!['', 'time', 'cost', 'sub_cost', 'speed'].includes(s.bars3)) s.bars3 = DEFAULT.bars3;
  if (![0, 10, 25, 50].includes(s.topN)) s.topN = DEFAULT.topN;
  s.geo = GEO.map(g => g[0]).filter(g => s.geo.includes(g));
  if (s.bars) s.vert = true;  // links and saved views from when bars could also lie in a list: they stand up now
  s.tab = MOVED[s.tab] ?? s.tab;  // a link or saved view made under an older name for the category
  if (![...SPECIAL, 'pairs', ...tabs].includes(s.tab)) s.tab = DEFAULT.tab;
  if (!plottable(s.ebx)) s.ebx = DEFAULT.ebx;
  if (!['', '0', '1'].includes(s.reasoning)) s.reasoning = DEFAULT.reasoning;
  if (!TIERS.includes(s.tier)) s.tier = DEFAULT.tier;
  if (s.priced && s.apiOnly) s.apiOnly = false;  // Sub only and API only together would show nothing
  if (!plottable(s.bx)) s.bx = DEFAULT.bx;
  s.split = Math.min(0.78, Math.max(0.28, s.split || DEFAULT.split));
  if (!familyName.has(s.fam)) s.fam = '';
  const pair = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
  if (!(pair(s.zoom?.x) && pair(s.zoom?.y))) s.zoom = null;
  s.expanded = false;  // always the one row on arrival: a remembered, saved or shared view never raises the grid
  return s;
}
function fromLink() {
  try { return location.hash.length > 1 ? JSON.parse(decodeURIComponent(location.hash.slice(1))) : null; } catch { return null; }
}
const DEFAULT_JSON = Object.fromEntries(Object.entries(DEFAULT).map(([k, v]) => [k, JSON.stringify(v)]));
const changes = () => Object.fromEntries(Object.entries(S).filter(([k, v]) => JSON.stringify(v) !== DEFAULT_JSON[k]));
// The remembered view is numbered. When a default changes that browsing carries people away from, a view
// remembered from before takes the new one, once. A link is what its sender saw, so it is left as it is.
// Under each number, what a view remembered from before it gives up.
const NEW_DEFAULTS = { 3: ['x', 'y', 'bx', 'zoom', 'tab'], 4: ['xlog', 'ylog'], 5: ['x', 'y'], 6: ['x', 'y'], 7: ['x', 'y', 'tab'], 8: ['x', 'y', 'tab'], 9: ['trim'], 10: ['tier'], 11: ['priced', 'apiOnly', 'tier', 'trim', 'xscale', 'yscale'], 12: ['lines'], 13: ['latest'], 14: ['allBench'] };
const VIEW = 14;
function remembered() {
  const last = store.get('aa-last');
  if (last) for (const [since, keys] of Object.entries(NEW_DEFAULTS))
    if (!(last.v >= since)) for (const k of keys) delete last[k];
  return last;
}
let S = clean(fromLink() ?? remembered());

// The address and the remembered view follow the state a moment after it changes, not inside the change: a burst of
// changes (a key held down, a wheel turning) is one history entry and one write, and none of it is on the way to the
// next frame. Anything that reads the history, or leaves the page, first has it brought up to date (flushSave).
let saved = null, saving = 0, savingStep = false;
function save(step) {  // a step is a change worth going back over, with the browser's Back button too
  savingStep ||= !!step;
  if (step) UX.dismiss();  // an Undo steps back one change, so its message goes as soon as there is a newer one
  if (!saving) saving = setTimeout(flushSave, 120);
}
function flushSave() {
  if (!saving) return;
  clearTimeout(saving);
  saving = 0;
  const step = savingStep;
  savingStep = false;
  const all = changes(), now = JSON.stringify(all), depth = history.state?.depth ?? 0;
  const url = Object.keys(all).length ? '#' + encodeURIComponent(now) : location.pathname + location.search;
  if (step && saved !== null && saved !== now) {
    history.pushState({ depth: depth + 1 }, '', url);
  } else if (saved !== now) history.replaceState({ depth }, '', url);
  saved = now;
  const { q, find, zoom, expanded, ...keep } = all;
  store.set('aa-last', { ...keep, v: VIEW });
}
addEventListener('pagehide', flushSave);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });

// Subscription figures compare like with like: unless you pick another in its menu, a lab is priced on its own
// plan, the dearest up to $200 a month that sells the model. What counts as a lab's own current plan follows
// mypriors (src/data/plan-defaults.ts): no resellers or free tiers; no legacy, existing-subscriber, team,
// student or China-only rows; of rates by time of day, the off-peak one; MiniMax's global plan over its China one.
const OWN_PLAN = {
  anthropic: /^Claude\b/, openai: /^ChatGPT\b/, google: /^Google AI\b/, xai: /^(SuperGrok|X (Plus|Premium|Super|Ultra))\b/,
  cursor: /^Cursor\b/, moonshot: /^Kimi\b/, zhipu: /^GLM\b/, minimax: /^MiniMax\b/, xiaomi: /^MiMo\b/, tencent: /^Tencent\b/,
  alibaba: /^(Alibaba\b|Qwen\b)/, mistral: /^Mistral\b/,
};
const NOT_CURRENT = /legacy|existing subscribers|\((peak|mixed)\)$|\bTeams?\b|\(Student\)|会员|阿里云/;
const MOST_A_MONTH = 200;
const TIER_REACH = Math.log(1.65);  // a plan is "near" a price when its fee is within this ratio of it, up or down (so $12 to $33 for $20)
const offersOf = p => ({ [p.plan]: p.is, ...p.options });  // name -> [share, monthly fee, caveat]
// A lab's own current plans that a model is sold on, as [name, fee]
function ownPlans(p) {
  const offers = offersOf(p);
  return Object.entries(offers).filter(([name, [share, fee]]) => OWN_PLAN[p.lab]?.test(name) && !NOT_CURRENT.test(name)
    && !(p.lab === 'minimax' && Object.hasOwn(offers, name + ' (Global)')) && share > 0 && fee > 0).map(([name, [, fee]]) => [name, fee]);
}
// The plan a model is priced on when nobody picked one for it: with a tier, the lab's own plan nearest that price (none if no plan
// is near it); without, the dearest of its own plans up to $200 a month.
function ownPlan(p, tier = 0) {
  const own = ownPlans(p);
  if (tier) return own.map(([name, fee]) => [name, Math.abs(Math.log(fee / tier))]).filter(([, off]) => off <= TIER_REACH).sort((a, b) => a[1] - b[1])[0]?.[0];
  return own.filter(([, fee]) => fee <= MOST_A_MONTH).sort((a, b) => b[1] - a[1])[0]?.[0];
}
// A model whose lab sells no plan of its own (see OWN_PLAN) can only be had at the API rate, which is then what it costs
// on any basis, so it is priced at share 1 and noted as such. Without this a model with an API cost would drop out of
// every chart against Subscription, and a benchmark covered mostly by such models out of the grid.
const API_RATES = 'priced at API rates';
const AT_API_RATE = 'No plan of its own from this lab: ' + API_RATES;
const NO_PLAN_NEAR = tier => `No plan near $${tier} a month from this lab: ${API_RATES}`;  // its lab sells plans, but none at that price
const atApiRate = r => r.planNote.endsWith(API_RATES);
// Who sells a plan, and where (its pricing page, shown on hover): by the plan's name. `owner` is the lab whose models the plan
// is for, when the seller is that lab; any other lab's models on it are bought through a reseller. mypriors names the plans
// and prices them but not the shop, so this is kept here; a plan that matches none just goes without a seller.
const SELLERS = [  // [name pattern, seller, page, owner]
  [/^Claude\b/, 'Anthropic', 'https://claude.com/pricing', 'anthropic'],
  [/^ChatGPT\b/, 'OpenAI', 'https://chatgpt.com/pricing', 'openai'],
  [/^Google AI\b/, 'Google', 'https://one.google.com/about/google-ai-plans/', 'google'],
  [/^(SuperGrok|X (Plus|Premium|Super|Ultra))\b/, 'xAI', 'https://grok.com/plans', 'xai'],
  [/^Cursor\b/, 'Cursor', '', 'cursor'],
  [/^Kimi\b/, 'Moonshot AI', 'https://www.kimi.com/membership/pricing', 'moonshot'],
  [/^GLM\b/, 'Zhipu AI', 'https://bigmodel.cn/glm-coding', 'zhipu'],
  [/^MiniMax\b/, 'MiniMax', 'https://platform.minimax.io/subscribe/token-plan', 'minimax'],
  [/^MiMo\b/, 'Xiaomi', 'https://platform.xiaomimimo.com/', 'xiaomi'],
  [/^Tencent\b/, 'Tencent Cloud', 'https://intl.cloud.tencent.com/document/product/1300/81315', 'tencent'],
  [/^Qwen\b/, 'Alibaba Cloud (Qwen Cloud)', 'https://www.qwencloud.com/pricing/token-plan', 'alibaba'],
  [/^Alibaba Cloud\b/, 'Alibaba Cloud', 'https://www.alibabacloud.com/help/en/model-studio/coding-plan', 'alibaba'],
  [/^阿里云/, 'Alibaba Cloud Bailian', 'https://help.aliyun.com/en/model-studio/token-plan-personal-overview', 'alibaba'],
  [/^Mistral\b/, 'Mistral AI', 'https://mistral.ai/pricing', 'mistral'],
  [/^Command Code\b/, 'Command Code', 'https://commandcode.ai/pricing', null],
  [/^OpenCode\b/, 'OpenCode', 'https://opencode.ai/go', null],
  [/^Ollama\b/, 'Ollama', 'https://ollama.com/pricing', null],
  [/^Devin\b/, 'Cognition (Devin)', 'https://devin.ai/pricing', null],
  [/^Droid\b/, 'Factory (Droid)', 'https://factory.ai/pricing', null],
  [/^DeepRelay\b/, 'DeepRelay', '', null],
];
const sellerOf = plan => SELLERS.find(([pattern]) => pattern.test(plan));

// ---- local hardware pricing (Filters → Local) ----
// Presets store [id, label, GB the GPU may use, spec-sheet memory BW GB/s, marginal active decode wall W, unified memory, group].
// Bandwidth is the spec sheet's, bus width / 8 x data rate: RTX 5090 512 bits / 8 x 28 Gbps = 1792 GB/s, RX 9070 XT 256 / 8 x 20 = 640.
// Marginal decode wall W is (typical sub-TDP active GPU draw - idle) / ~0.90 PSU efficiency, never raw TDP: about 0.8 x board power.
// Unified memory (a Mac, Strix Halo, GB10, a CPU alone) counts what the model may use, 80 to 90% of it, and has no RAM left to spill into.
const GPU_PRESETS = [
  ['rtx5090',     'RTX 5090 (32 GB)',               32, 1792, 475, false, 'NVIDIA GeForce'],
  ['rtx5090_400', 'RTX 5090 · 400W cap (32 GB)',    32, 1792, 385, false, 'NVIDIA GeForce'],
  ['rtx5080',     'RTX 5080 (16 GB)',               16,  960, 280, false, 'NVIDIA GeForce'],
  ['rtx5070ti',   'RTX 5070 Ti (16 GB)',            16,  896, 240, false, 'NVIDIA GeForce'],
  ['rtx5070',     'RTX 5070 (12 GB)',               12,  672, 200, false, 'NVIDIA GeForce'],
  ['rtx5060ti',   'RTX 5060 Ti (16 GB)',            16,  448, 145, false, 'NVIDIA GeForce'],
  ['rtx4090',     'RTX 4090 (24 GB)',               24, 1008, 340, false, 'NVIDIA GeForce'],
  ['rtx4080',     'RTX 4080 / Super (16 GB)',       16,  736, 250, false, 'NVIDIA GeForce'],
  ['rtx4070tis',  'RTX 4070 Ti Super (16 GB)',      16,  672, 230, false, 'NVIDIA GeForce'],
  ['rtx4070',     'RTX 4070 / Super / Ti (12 GB)',  12,  504, 180, false, 'NVIDIA GeForce'],
  ['rtx4060ti',   'RTX 4060 Ti (16 GB)',            16,  288, 130, false, 'NVIDIA GeForce'],
  ['rtx3090',     'RTX 3090 / Ti (24 GB)',          24,  936, 310, false, 'NVIDIA GeForce'],
  ['rtx3080',     'RTX 3080 (10 GB)',               10,  760, 260, false, 'NVIDIA GeForce'],
  ['rtx3060',     'RTX 3060 (12 GB)',               12,  360, 145, false, 'NVIDIA GeForce'],
  ['pro6000',     'RTX PRO 6000 (96 GB)',           96, 1792, 460, false, 'NVIDIA workstation & data center'],
  ['pro5000',     'RTX PRO 5000 (48 GB)',           48, 1344, 240, false, 'NVIDIA workstation & data center'],
  ['a6000',       'RTX 6000 Ada (48 GB)',           48,  960, 250, false, 'NVIDIA workstation & data center'],
  ['a6000amp',    'RTX A6000 (48 GB)',              48,  768, 250, false, 'NVIDIA workstation & data center'],
  ['l40s',        'L40S (48 GB)',                   48,  864, 290, false, 'NVIDIA workstation & data center'],
  ['a100',        'A100 SXM (80 GB)',               80, 2039, 330, false, 'NVIDIA workstation & data center'],
  ['h100',        'H100 SXM (80 GB)',               80, 3352, 560, false, 'NVIDIA workstation & data center'],
  ['h200',        'H200 (141 GB)',                 141, 4800, 560, false, 'NVIDIA workstation & data center'],
  ['rx7900xtx',   'RX 7900 XTX (24 GB)',            24,  960, 300, false, 'AMD'],
  ['rx7900xt',    'RX 7900 XT (20 GB)',             20,  800, 260, false, 'AMD'],
  ['rx9070xt',    'RX 9070 XT / 9070 (16 GB)',      16,  640, 240, false, 'AMD'],
  ['r9700',       'Radeon AI PRO R9700 (32 GB)',    32,  640, 250, false, 'AMD'],
  ['w7900',       'Radeon PRO W7900 (48 GB)',       48,  864, 240, false, 'AMD'],
  ['arcb580',     'Arc B580 (12 GB)',               12,  456, 150, false, 'Intel'],
  ['arcb60',      'Arc Pro B60 (24 GB)',            24,  456, 160, false, 'Intel'],
  ['arca770',     'Arc A770 (16 GB)',               16,  560, 180, false, 'Intel'],
  ['m4max128',    'Mac M4 Max (128 GB)',           108,  546,  75, true, 'Apple'],
  ['m4max64',     'Mac M4 Max (64 GB)',             52,  546,  70, true, 'Apple'],
  ['m4pro64',     'Mac M4 Pro (64 GB)',             52,  273,  40, true, 'Apple'],
  ['m3ultra512',  'Mac M3 Ultra (512 GB)',         460,  819, 140, true, 'Apple'],
  ['m3ultra256',  'Mac M3 Ultra (256 GB)',         220,  819, 130, true, 'Apple'],
  ['m3max128',    'Mac M3 Max (128 GB)',           108,  400,  70, true, 'Apple'],
  ['m2ultra192',  'Mac M2 Ultra (192 GB)',         160,  800, 120, true, 'Apple'],
  ['m1ultra128',  'Mac M1 Ultra (128 GB)',         108,  800, 110, true, 'Apple'],
  ['m1max64',     'Mac M1 / M2 Max (64 GB)',        52,  400,  55, true, 'Apple'],
  ['strix128',    'Ryzen AI Max+ 395 (128 GB)',     96,  256,  95, true, 'Other unified memory'],
  ['dgxspark',    'DGX Spark / GB10 (128 GB)',     112,  273, 100, true, 'Other unified memory'],
  ['cpu_ddr5',    'CPU only · 2-channel DDR5 (64 GB)',    52,  90,  65, true, 'CPU only'],
  ['cpu_epyc',    'CPU only · 12-channel DDR5 (384 GB)', 340, 460, 220, true, 'CPU only'],
  ['custom',      'Custom rig',                     24, 1000, 350, false, 'Custom'],
];
const GPU_BY_ID = new Map(GPU_PRESETS.map(p => [p[0], p]));
const presetOptions = () => [...Map.groupBy(GPU_PRESETS, p => p[6])].map(([group, list]) =>
  `<optgroup label="${esc(group)}">${list.map(([id, lbl]) => `<option value="${esc(id)}">${esc(lbl)}</option>`).join('')}</optgroup>`).join('');
// 17¢ is the US average residential rate (EIA, 2026). 32 GB of system RAM is what most machines have; a big MoE spills its experts into it.
// meas: every model the user timed, as { model, q, bits, tps }; q is 'auto' (whatever Precision picks for it), 'native', 'bits' or a FORMATS name.
const LOCAL_DEFAULT = { on: false, preset: 'rtx5090', name: 'RTX 5090 (32 GB)', count: 1, vram: 32, bw: 1792, watts: 475, cents: 17, prec: 'fit:Q4', bits: 2.5, spec: 1, ram: 32, ram_bw: 80, ctx: 32768, fitOnly: false, meas: [] };
const LOCAL_PROMPT = `I want to price running open-weight LLMs on my own hardware for BenchHub (lec312.github.io/benchhub).

IMPORTANT — DO NOT BE LAZY:
If you have shell/file/tool access on this machine (or already know my rig from our conversation), INSPECT AND MEASURE EVERYTHING YOU CAN FIRST instead of asking me. Only ask me for values you genuinely cannot discover locally (such as my electricity rate if unknown, or my minimum quantization floor) — 0 questions if you already know everything, otherwise at most 2 short questions. Then reply with ONE LINE OF JSON and nothing else.

What to inspect/measure automatically when you have local access (or ask only if you have no local access):
- GPU & power: run nvidia-smi --query-gpu=name,memory.total,power.limit,power.draw --format=csv (or rocm-smi --showpower / sudo powermetrics --samplers gpu_power). Check router/server configs or logs for active power cap. watts = (generating - idle) / 0.9 summed over GPUs (marginal active decode wall draw, NOT raw power limit).
- System RAM: inspect installed GB and DDR speed (Win32_PhysicalMemory, /proc/meminfo, sysctl hw.memsize).
- Local LLM server, model(s), quantization & ACTUAL measured tok/s: check running inference processes, configs, and logs (Basalt, llama.cpp / llama-server, LM Studio, Ollama, vLLM, SGLang, etc.) for EVERY model I actually run, its exact quantization or bits/weight, speculative decoding (MTP, EAGLE, DSpark, draft model), and real logged or freshly timed output (decode) tok/s on a short prompt. Time every model you can: each one sharpens the estimate for all the others.
- Electricity rate: total bill divided by kWh (delivery & taxes included, USD). Use 0.17 if unknown and mention only if asking.

Reply with one line of JSON and nothing else:
{"name":"short rig label","count":number of GPUs,"vram":GB per GPU (unified memory such as a Mac: what the GPU may use, about 75% of RAM),"bw":memory bandwidth per GPU in GB/s from the spec sheet (peak figure, not measured),"watts":marginal active decode wall watts as above,"kwh":US dollars per kWh,"ram":system RAM in GB (0 on unified memory),"ram_bw":system RAM bandwidth in GB/s (dual-channel DDR5 is about 80),"ctx":context length in tokens I run with,"speed":speed-up from speculative decoding (used only when measured is empty; 1 when off, 1.3 to 1.8 typical),"floor":lowest quantization I accept ("Q8","Q6","Q5","Q4","Q3","Q2","Q1", or custom bits/weight like 2.5),"measured":[{"model":"exact model name as Artificial Analysis lists it","quant":"e.g. Q4_K_M, NVFP4, MXFP4, FP8, or bits/weight number","tps":actual measured output tokens per second}, one entry per model timed] or []}`;
// Bits per weight. GGUF from llama.cpp's quantize table (Q8_0 8.5, Q6_K 6.56, Q5_K_M ~5.7, Q4_K_M ~4.85, Q3_K_M 3.91, Q2_K ~3.2, IQ1_M 1.75);
// NVFP4 is 4 + 8/16 (an FP8 scale per 16), MXFP4 4 + 8/32 (an E8M0 scale per 32); 4-bit AWQ/GPTQ with group-128 scales about 4.25.
const FORMATS = { BF16: 16, FP8: 8, Q8: 8.5, Q6: 6.56, Q5: 5.7, Q4: 4.85, NVFP4: 4.5, MXFP4: 4.25, AWQ: 4.25, Q3: 3.91, Q2: 3.2, Q1: 1.75 };
const LADDER = ['Q8', 'Q6', 'Q5', 'Q4', 'Q3', 'Q2', 'Q1'];  // best fit, highest first: Q8 is within noise of full precision; 'bits' is any number the user types
// The formats a timed model can be marked as, with their names in the menu.
const MEAS_Q = [['auto', 'Auto'], ['native', 'Native'], ['BF16', 'BF16'], ['FP8', 'FP8'], ['Q8', 'Q8_0'], ['Q6', 'Q6_K'], ['Q5', 'Q5_K_M'], ['Q4', 'Q4_K_M'],
  ['NVFP4', 'NVFP4'], ['MXFP4', 'MXFP4'], ['AWQ', 'AWQ / GPTQ 4-bit'], ['Q3', 'Q3_K_M'], ['Q2', 'Q2_K'], ['Q1', 'IQ1_M'], ['bits', 'bits']];
// What a model ships as when it is not BF16, in its checkpoint's bits per weight: no quantization is priced above it.
const NATIVE = [[/^gpt-oss-120b/, 'MXFP4', 4.46], [/^gpt-oss-20b/, 'MXFP4', 5.25], [/^deepseek[- ](v3|r1)/, 'FP8', 8],
  [/^kimi k2(\.[5-9]| thinking)/, 'INT4', 4.6], [/^kimi k2/, 'FP8', 8], [/^minimax[- ]m2/, 'FP8', 8]];
const baseName = name => name.toLowerCase().replace(/\s*\(.*$/, '');  // "gpt-oss-20b (High)" is the weights "gpt-oss-20b"
const nativeOf = r => { const n = baseName(r.name), hit = NATIVE.find(([pattern]) => pattern.test(n)); return hit ? [hit[1], hit[2]] : ['BF16', 16]; };
const FORMAT_NAMES = [[/nvfp4/, 'NVFP4'], [/mxfp4/, 'MXFP4'], [/fp8|int8|w8a8/, 'FP8'], [/bf16|fp16|\bf16/, 'BF16'], [/awq|gptq|int4|w4a16/, 'AWQ'],
  [/q8/, 'Q8'], [/q6/, 'Q6'], [/q5/, 'Q5'], [/q4/, 'Q4'], [/q3/, 'Q3'], [/q2/, 'Q2'], [/q1/, 'Q1']];
const fmtOf = s => FORMAT_NAMES.find(([pattern]) => pattern.test(String(s ?? '').toLowerCase()))?.[1];  // "IQ4_XS", "Q4_K_M" are Q4
// A timing's format from whatever a person or an LLM wrote: 4.85, "6.07 bpw", "Q4_K_M", "native".
function measQuant(v) {
  if (v === null || v === undefined || v === '') return { q: 'auto' };
  if (Number.isFinite(+v) && +v > 0) return { q: 'bits', bits: +v };
  const s = String(v).toLowerCase().trim(), b = s.match(/(\d+(?:\.\d+)?)\s*(?:bits?|bpw)\b/);
  if (s === 'native' || s === 'auto') return { q: s };
  if (b) return { q: 'bits', bits: +b[1] };
  return { q: fmtOf(s) ?? 'auto' };
}
// KV cache per token of context, GB: 2 (K and V) x layers x KV heads x head size x 2 bytes is 74 to 330 KB on today's open models,
// about 40 KB x sqrt(active billions). A model must fit with its context (32k unless Tuning says) beside it; a decode step reads about 4k of it.
const kvPerToken = active => 40e-6 * Math.sqrt(active), KV_FIT = 32768, KV_READ = 4096;
const BW_EFF = 0.75;  // decode reaches about 3/4 of the spec sheet's memory bandwidth
const gangOf = n => 1 + 0.75 * (n - 1);  // tensor-parallel: each added GPU brings about 3/4 of one more card's bandwidth
// Every open model with a known size, with the spellings a timing may name it by: Artificial Analysis's current ones first, then its
// retired ones, then those only Epoch AI lists (some are AA's under another name, so a name matches AA's first).
const squash = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9.]+/g, '');
const LOCAL_GROUPS = ['Current', 'Retired', 'Only on Epoch AI'];
let localPool = null;
function localModels() {
  if (localPool) return localPool;
  const onAA = new Set(rows.map(r => r.model));
  localPool = [...models].filter(([, list]) => list[0].open && list[0].params > 0)
    .map(([model, list]) => ({ model, r: list[0], group: !onAA.has(model) ? 2 : list[0].old ? 1 : 0,
      keys: [...new Set([list[0].family, ...list.flatMap(v => [v.name, baseName(v.name)])].map(squash))] }))
    .sort((a, b) => a.group - b.group || a.r.family.localeCompare(b.r.family));
  return localPool;
}
// A model's key from a name as written: "Qwen4 35B A3B", "qwen4-35b-a3b", "Qwen/Qwen4-35B-A3B-Instruct-Q4_K_M.gguf". '' if none.
function findLocalModel(name) {
  const raw = String(name ?? '').trim(), pool = localModels();
  if (pool.some(m => m.model === raw)) return raw;
  const want = squash(raw.split('/').pop().replace(/[-_. ](gguf|awq|gptq|exl[23]|mlx|fp8|fp16|bf16|nvfp4|mxfp4|int[48]|w4a16|w8a8|i?q\d(_[a-z0-9]+)*|\d+(\.\d+)?bpw|\d+-?bit)\b.*$/i, ''));
  if (!want) return '';
  const longest = list => list.sort((a, b) => b[1] - a[1])[0]?.[0];
  return (pool.find(m => m.keys.includes(want))
    ?? pool.filter(m => m.keys.some(k => k.startsWith(want))).sort((a, b) => a.group - b.group || a.keys[0].length - b.keys[0].length)[0]
    ?? longest(pool.map(m => [m, Math.max(0, ...m.keys.filter(k => want.startsWith(k)).map(k => k.length))]).filter(([, n]) => n >= 4)))?.model ?? '';
}
// The saved rig, brought up to date: the page once kept one timed model (calModel, calQuant, calTps, calBits) and speeds typed per model in the
// comparison (customTps); both become timings.
function normLocal(saved) {
  const o = saved && typeof saved === 'object' ? saved : {};
  const l = { ...LOCAL_DEFAULT, ...structuredClone(o) };
  if (!Array.isArray(o.meas)) {
    l.meas = [];
    const model = +o.calTps > 0 ? findLocalModel(o.calModel) : '';
    if (model) l.meas.push({ model, q: o.calQuant === 'bits' ? 'bits' : FORMATS[o.calQuant] ? o.calQuant : 'Q4', bits: +(o.calBits > 0 ? o.calBits : o.bits) || 4, tps: +o.calTps });
    for (const [m, tps] of Object.entries(o.customTps && typeof o.customTps === 'object' ? o.customTps : {})) {
      const key = +tps > 0 ? findLocalModel(m) : '';
      if (key) l.meas = [...l.meas.filter(e => e.model !== key), { model: key, q: 'auto', bits: 4, tps: +tps }];
    }
  }
  l.meas = l.meas.filter(e => e && typeof e === 'object').map(e => ({ model: String(e.model || ''), q: MEAS_Q.some(([v]) => v === e.q) ? e.q : 'auto',
    bits: +e.bits > 0 ? +e.bits : 4, tps: +e.tps > 0 ? +e.tps : 0 }));
  for (const k of ['calModel', 'calQuant', 'calTps', 'calBits', 'customTps']) delete l[k];
  return l;
}
let L = normLocal(store.get('aa-rig'));  // a new key: 'aa-local' held the old precision names and no RAM
const saveLocal = () => store.set('aa-rig', L);
function setMeas(model, tps) {  // a speed typed beside a model in the comparison
  if (!(tps > 0)) { L.meas = L.meas.filter(e => e.model !== model); return; }
  const e = L.meas.find(e => e.model === model);
  if (e) e.tps = tps; else L.meas.push({ model, q: 'auto', bits: +L.bits || 4, tps });
}
function applyPreset(id, count = L.count) {
  const wasUnified = !!GPU_BY_ID.get(L.preset)?.[5], p = GPU_BY_ID.get(id) ?? GPU_BY_ID.get('custom');
  L.preset = p[0];
  if (p[0] === 'custom') return;
  L.count = p[5] ? 1 : Math.max(1, +count || 1);
  // unified memory has no RAM to spill into; the RAM a card had comes back with the next card, even by way of Custom
  if (p[5]) { L.ramKept ??= L.ram; L.ram = 0; }
  else if (L.ramKept !== undefined || wasUnified) { L.ram = L.ramKept || L.ram || LOCAL_DEFAULT.ram; delete L.ramKept; }
  L.name = (L.count > 1 ? `${L.count}× ` : '') + p[1];
  L.vram = Math.round(p[2] * L.count);
  L.bw = Math.round(p[3] * gangOf(L.count));
  L.watts = Math.round(p[4] * L.count);
}
// A preset named in a shorthand such as "5090, 400W, 15c", "2x 4090", "m3 ultra 512gb": the longest name it holds, then the one whose size it gives.
function presetIn(low) {
  const keyOf = lbl => lbl.toLowerCase().split(' (')[0].split(' / ')[0].split(' · ')[0].replace(/^(rtx|mac|rx|radeon|arc|geforce) /, '');
  const sized = lbl => { const gb = lbl.match(/\((\d+) GB\)/)?.[1]; return gb && new RegExp(`\\b${gb}\\s*gb\\b`).test(low) ? 100 : 0; };
  const hits = GPU_PRESETS.filter(([id, lbl]) => id !== 'custom' && (low.includes(id.replace('_', ' ')) || low.includes(keyOf(lbl))))
    .map(p => [p, keyOf(p[1]).length + sized(p[1])]);
  return hits.sort((a, b) => b[1] - a[1])[0]?.[0];
}
let pasteMisses = [];  // names in the last paste that match no open model
function parseLocalPaste(raw) {
  const text = raw.trim();
  pasteMisses = [];
  if (!text) return false;
  const jm = text.match(/\{[\s\S]*\}/);
  if (jm) {
    try {
      const o = JSON.parse(jm[0]), num = v => v === null || v === '' || !Number.isFinite(+v) || +v < 0 ? undefined : +v;
      const n = Math.max(1, Math.round(num(o.count) || 1)), kwh = num(o.kwh), speed = num(o.speed ?? o.spec);
      if (o.name) L.name = String(o.name).slice(0, 60);
      L.count = n;
      if (num(o.vram)) L.vram = Math.round(num(o.vram) * n);  // the prompt asks per GPU
      if (num(o.bw)) L.bw = Math.round(num(o.bw) * gangOf(n));
      if (num(o.watts) !== undefined) L.watts = num(o.watts);
      if (kwh !== undefined) L.cents = kwh <= 2 ? +(kwh * 100).toFixed(2) : kwh;
      else if (num(o.cents) !== undefined) L.cents = num(o.cents);
      L.spec = speed ?? 1;
      if (num(o.ram) !== undefined) L.ram = num(o.ram);
      if (num(o.ram_bw)) L.ram_bw = num(o.ram_bw);
      if (num(o.ctx ?? o.context) !== undefined) L.ctx = Math.round(num(o.ctx ?? o.context));
      const fix = o.precision ?? o.format;
      if (fix === 'native') L.prec = 'is:native';
      else if (num(fix)) Object.assign(L, { prec: 'is:bits', bits: num(fix) });
      else if (FORMATS[fmtOf(fix)]) L.prec = 'is:' + fmtOf(fix);
      else if (num(o.floor)) Object.assign(L, { prec: 'fit:bits', bits: num(o.floor) });
      else if (LADDER.includes(fmtOf(o.floor))) L.prec = 'fit:' + fmtOf(o.floor);
      // measured: one timing or a list of them; models (the older prompt): { name: tok/s } or { name: { tps, quant } }
      const timed = Array.isArray(o.measured) ? [...o.measured] : o.measured && typeof o.measured === 'object' ? [o.measured] : [];
      const perModel = o.models ?? o.custom_tps;
      if (perModel && typeof perModel === 'object' && !Array.isArray(perModel))
        for (const [k, v] of Object.entries(perModel)) timed.push(v && typeof v === 'object' ? { model: k, ...v } : { model: k, tps: v });
      L.meas = [];  // a new rig's paste replaces the old timings
      for (const t of timed) {
        const tps = num(t?.tps ?? t?.speed), named = t?.model ?? t?.name, model = tps > 0 ? findLocalModel(named) : '';
        if (!model) { if (tps > 0 && named) pasteMisses.push(String(named).slice(0, 60)); continue; }
        const { q, bits } = measQuant(t.quant ?? t.q ?? t.format ?? t.bits);
        L.meas = [...L.meas.filter(e => e.model !== model), { model, q, bits: bits ?? (+L.bits || 4), tps }];
      }
      L.preset = 'custom'; L.on = true;
      return true;
    } catch {}
  }
  // Shorthand like "5090, 400W, 15c" or "2x 4090 18c"
  const low = text.toLowerCase();
  const cnt = +(low.match(/\b([1-8])\s*[x×]\b/)?.[1] || low.match(/\b[x×]\s*([1-8])\b/)?.[1] || 1);
  const match = presetIn(low);
  if (match) { applyPreset(match[0], cnt); Object.assign(L, { meas: [], spec: 1 }); }
  const wm = low.match(/(\d+(?:\.\d+)?)\s*w\b/);
  const cm = low.match(/(\d+(?:\.\d+)?)\s*(?:c|¢|cents?)\b/) || low.match(/\$\s*(0?\.\d+)/);
  if (wm) { L.watts = +wm[1]; if (!match) L.preset = 'custom'; }
  if (cm) L.cents = cm[0].startsWith('$') ? +(+cm[1] * 100).toFixed(2) : +cm[1];
  if (match || wm || cm) { L.on = true; return true; }
  return false;
}
// How one model runs on the rig, from first principles: the format it gets, where its weights sit, and the three parts of a decode step:
// reading the active weights and some KV cache from VRAM, reading the spilled share from system RAM, and a fixed cost per token
// (kernel launches, sampling, the MoE router). m: the user's timing of this model, which fixes its format and says it runs here.
function physLocal(r, m) {
  const params = r.params, isMoe = r.active > 0 && r.active < params, active = isMoe ? r.active : params, nat = nativeOf(r);
  const vram = Math.max(1, +L.vram || 24), bwEff = Math.max(10, +L.bw || 1000) * BW_EFF, kv = kvPerToken(active || 1);
  const ctx = L.ctx !== '' && Number.isFinite(+L.ctx) && +L.ctx >= 0 ? +L.ctx : KV_FIT;
  const usable = Math.max(0, vram - Math.min(2, vram * 0.12) - 1 - ctx * kv);  // OS and display, runtime buffers, the context
  const ramGb = GPU_BY_ID.get(L.preset)?.[5] ? 0 : Math.max(0, +L.ram || 0), spare = ramGb - Math.min(8, ramGb / 4);  // what the OS leaves
  const [mode, want] = (m && m.q !== 'auto' ? 'is:' + m.q : L.prec).split(':');
  const bits = Math.max(0.01, +(m?.q === 'bits' ? m.bits : L.bits) || 2.5), typed = [`${bits} bits`, bits];  // any precision the user types, 0.1 bits or 32
  const names = mode !== 'fit' ? [want === 'native' ? nat[0] : want] : want === 'bits' ? LADDER.filter(f => FORMATS[f] > bits).concat('bits') : LADDER.slice(0, LADDER.indexOf(want) + 1);
  const formats = names.map(f => f === 'bits' ? (bits > nat[1] ? nat : typed) : f === nat[0] || !FORMATS[f] || FORMATS[f] > nat[1] ? nat : [f, FORMATS[f]]);
  let chosen = formats.find(([, bpw]) => params * bpw / 8 <= usable), ramFrac = 0;
  if (!chosen) {  // spill the leanest allowed format into system RAM
    const lean = formats[formats.length - 1], wGb = params * lean[1] / 8, spill = 1 - usable / wGb;
    if (spare > 0 && wGb <= usable + spare) { chosen = lean; ramFrac = spill; }
    else if (m) { chosen = lean; ramFrac = spare > 0 ? Math.min(0.95, spill) : 0; }  // it does not fit by these sums, but the user runs it
    else return null;
  }
  const [q, bpw] = chosen, wGb = params * bpw / 8, activeGb = active * bpw / 8;
  return {
    q, bpw, nat, wGb, ramFrac,
    tVram: (activeGb * (1 - ramFrac) + KV_READ * kv) / bwEff,
    tRam: ramFrac > 0 ? (activeGb * ramFrac) / Math.max(10, +L.ram_bw || 80) : 0,
    tOvh: isMoe ? 0.0022 : 0.0015,  // kernel launch / MoE router latency floor
  };
}
// The rig's own speed, fitted to every model the user timed. A step takes a x (memory time) + b x (fixed time): a below 1 is memory
// moving faster than 3/4 of the spec sheet (or speculative decoding), b the engine's fixed cost against the default. With no timing,
// a = b = 1 / Speed x. Each timing is one equation, a·x + b·y = 1, with x and y the step's two parts over its measured time; two or
// more timings of different sizes are solved by least squares on that relative error, so a slow model counts as much as a fast one.
// One timing, or several of one size, cannot tell the parts apart: a slower rig is taken as slower throughout (a = b), a faster one
// first as a leaner fixed cost (b), and only past none as faster memory (a). The models timed keep their own figures exactly.
let CAL = { a: 1, b: 1, n: 0, note: '', title: '', pred: new Map() }, measBy = new Map();
function fitLocal() {
  const spec = +L.spec > 0 ? +L.spec : 1;
  CAL = { a: 1 / spec, b: 1 / spec, n: 0, note: '', title: '', pred: new Map() };
  measBy = new Map();
  const pts = [];
  for (const m of L.meas) {
    const r = m.tps > 0 && !measBy.has(m.model) && localModels().find(x => x.model === m.model)?.r;
    if (!r) continue;
    measBy.set(m.model, m);
    const p = physLocal(r, m);
    pts.push({ model: m.model, tps: m.tps, x: (p.tVram + p.tRam) * m.tps, y: p.tOvh * m.tps });
  }
  if (!pts.length) return;
  const sum = f => pts.reduce((s, p) => s + f(p), 0);
  const xx = sum(p => p.x * p.x), yy = sum(p => p.y * p.y), xy = sum(p => p.x * p.y), x1 = sum(p => p.x), y1 = sum(p => p.y);
  const det = xx * yy - xy * xy;
  let a = NaN, b = NaN;
  if (pts.length > 1 && det > 1e-4 * xx * yy) {
    a = (x1 * yy - y1 * xy) / det; b = (y1 * xx - x1 * xy) / det;
    if (b < 0) { b = 0; a = x1 / xx; }  // no fixed cost left: memory alone
  }
  if (!(a > 0 && b >= 0)) {
    const k = sum(p => p.x + p.y) / sum(p => (p.x + p.y) ** 2);  // one factor on the whole step
    if (k >= 1) a = b = k;
    else { a = 1; b = (y1 - xy) / yy; if (b < 0) { b = 0; a = x1 / xx; } }
  }
  const sheet = Math.max(10, +L.bw || 1000), gbps = sheet * BW_EFF / a, ms = b * 2.2;
  CAL = { a, b, n: pts.length, pred: new Map(pts.map(p => [p.model, p.tps / (a * p.x + b * p.y)])),
    note: `${pts.length} timed · ≈${Math.round(gbps)} GB/s, ${ms.toFixed(1)} ms/token`,
    title: `Fitted to ${pts.length === 1 ? 'the model' : `the ${pts.length} models`} you timed: memory moves at about ${Math.round(gbps)} GB/s`
      + ` (${Math.round(gbps / sheet * 100)}% of the ${Math.round(sheet)} GB/s spec sheet; past 100% is speculative decoding),`
      + ` and each token costs ${ms.toFixed(1)} ms besides (an MoE; a dense model ${(b * 1.5).toFixed(1)} ms). Every model you did not time is estimated from these;`
      + (pts.length === 1 ? ' one timing cannot tell the two apart, so time a second model of a different size to pin both down.' : ' the ones you timed keep your figures.') };
}
function estimateLocal(r) {
  if (!r.open || !(r.params > 0)) return null;
  const m = measBy.get(r.model), p = physLocal(r, m);
  if (!p) return null;
  const { q, bpw, nat, wGb, ramFrac } = p;
  const tVram = CAL.a * p.tVram, tRam = CAL.a * p.tRam, tOvh = CAL.b * p.tOvh, tFit = tVram + tRam + tOvh;
  const fitTps = 1 / tFit, tps = m ? m.tps : fitTps;  // a measured speed already holds any speculative decoding
  // A decoding GPU draws near its limit even when memory is not the bottleneck (an RTX 5090 decoding Inkling 2 Mini at 400 W drew
  // 383 to 391 W), so its draw falls only while it waits on system RAM, and the CPU streaming the spilled weights adds about 60 W.
  const watts = Math.max(0, (+L.watts || 0) * (tVram + tOvh) / tFit + 60 * tRam / tFit);
  const kwh = Math.max(0, (+L.cents || 0) / 100);
  const priceOut = (watts * kwh) / (3.6 * tps);  // $/M output tokens: W x $/kWh / (3.6 x tok/s)
  const cost = r.out_tokens > 0 ? priceOut * (r.out_tokens / 1e6) : undefined;
  const time = r.out_tokens > 0 && tps > 0 ? r.out_tokens / tps : undefined;
  const offl = ramFrac > 0 ? ` · ${Math.round(ramFrac * 100)}% in RAM` : '';
  const gang = L.count > 1 ? ` · ${L.count} GPUs tensor-parallel` : '';
  const lossy = bpw < 4 && q !== nat[0] ? ` · AA scored it at ${nat[0]}: expect a lower score` : '';  // below 4 bits quality falls off
  const tpsTag = m ? `${Math.round(tps)} tok/s (measured)` : `~${Math.round(tps)} tok/s${CAL.n ? ' (fitted to your timings)' : ''}`;
  const note = `Local · ${q}${offl} · ${tpsTag} · ${Math.round(watts)}W @ ${+L.cents}¢/kWh${wGb > 0 ? ` · ${wGb.toFixed(1)} GB` : ''}${gang}${lossy}`;
  return { q, tps, fitTps, watts, priceOut, cost, time, wGb, ramFrac, measured: !!m, note };
}
const isCostCol = k => k === 'cost' || k === 'run_cost' || k === 'price_out' || k === 'sub_cost' || k === 'sub_run' || k === 'local_cost' || k === 'local_price' || /\.(\$s?)$/.test(k);

// Daily-averaged multi-source API speeds (OpenRouter 24h + AA Providers + Slopalytics real sub + tiers) and optional live hourly overlay.
let liveSpeedOn = false, speedTier = 'std';  // 'std' | 'fast' | 'ultrafast'
const liveOr = new Map();  // OpenRouter permaslug -> { or, orMax, orLat, at }
function applySpeeds() {
  for (const r of [...rows, ...ecis]) {
    if (!r._sp0) r._sp0 = {
      speed: r.speed, ttft: r.ttft, time: r.time,
      orTps: r['p:openrouter-tps'], orLat: r['p:openrouter-latency'],
    };
    const b = r._sp0, sp = speeds.rows[r.slug], lv = liveSpeedOn && sp?.orId ? liveOr.get(sp.orId) : null;
    const orTps = lv?.or ?? sp?.or ?? b.orTps, orLat = lv?.orLat ?? sp?.orLat ?? b.orLat;
    if (orTps !== undefined) r['p:openrouter-tps'] = orTps; else delete r['p:openrouter-tps'];
    if (orLat !== undefined) r['p:openrouter-latency'] = orLat; else delete r['p:openrouter-latency'];

    delete r.speedNote; delete r.ttftNote; delete r.timeNote; delete r.fastHost;
    delete r.speedTiers; delete r.activeTier; delete r.subSpeedNote;

    let baseSp;
    if (lv?.or) {
      baseSp = lv.or;
      r.speedNote = 'OpenRouter live (last hour)';
    } else if (b.speed !== undefined) {
      baseSp = b.speed;
    } else if (sp?.or !== undefined) {
      baseSp = sp.or;
      r.speedNote = 'OpenRouter 24h avg';
    } else if (sp?.sib !== undefined) {
      baseSp = sp.sib;
      r.speedNote = 'Same-weights variant';
    }

    const tierInfo = speedTier !== 'std' ? sp?.tiers?.[speedTier] : null;
    if (tierInfo?.tps > 0) {
      r.speed = tierInfo.tps;
      r.activeTier = { name: speedTier, ...tierInfo };
      r.speedNote = `${speedTier === 'ultrafast' ? 'Ultrafast' : 'Fast'} tier`;
    } else if (baseSp !== undefined) {
      r.speed = baseSp;
    } else {
      delete r.speed;
    }

    if (lv?.orLat !== undefined) {
      r.ttft = lv.orLat;
      r.ttftNote = 'OpenRouter live (last hour)';
    } else if (b.ttft !== undefined) {
      r.ttft = b.ttft;
    } else if (sp?.orLat !== undefined) {
      r.ttft = sp.orLat;
      r.ttftNote = 'OpenRouter 24h avg';
    } else {
      delete r.ttft;
    }

    const tierMax = sp?.tiers ? Math.max(...Object.values(sp.tiers).map(t => t?.tps || 0), 0) : 0;
    const orMax = lv?.orMax ?? sp?.orMax ?? 0, aaFast = sp?.fast ?? 0, curSp = r.speed ?? 0;
    const best = Math.max(aaFast, orMax, tierMax, curSp);
    if (best > 0) {
      r.speed_max = best;
      if (tierMax > aaFast && tierMax > orMax && tierMax > curSp) r.fastHost = `${r.creator} Fast`;
      else if (aaFast > 0 && aaFast >= orMax && aaFast >= curSp) r.fastHost = sp.host;
      else if (orMax > curSp) r.fastHost = 'OpenRouter fastest';
    } else {
      delete r.speed_max;
    }
    if (sp?.tiers) r.speedTiers = sp.tiers;

    // Real-world subscription harness effective speed (Slopalytics / T3 Code 14d telemetry)
    if (sp?.subTps > 0) {
      r.sub_tps = sp.subTps;
      if (sp.subTurn > 0) r.sub_turn = sp.subTurn; else delete r.sub_turn;
      if (baseSp > 0) r.sub_ratio = sp.subTps / baseSp; else delete r.sub_ratio;
      const turns = sp.subN >= 1000 ? `${Math.round(sp.subN / 1000)}k` : String(sp.subN);
      const alts = sp.harnesses ? Object.entries(sp.harnesses).filter(([h]) => h !== sp.subHar).map(([h, v]) => `${h} ${Math.round(v)}`).join(' · ') : '';
      r.subSpeedNote = `${sp.subHar}: ${sp.subTps} eff. tok/s (${turns} turns, 14d)${alts ? ' · ' + alts : ''}`;
    } else {
      delete r.sub_tps; delete r.sub_turn; delete r.sub_ratio;
    }

    if (b.time !== undefined && !lv?.or && !tierInfo) {
      r.time = b.time;
    } else if (r.out_tokens > 0 && r.speed > 0) {
      r.time = (r.ttft || 0) + r.out_tokens / r.speed;
      r.timeNote = tierInfo ? `Estimated at ${r.speedNote}` : lv?.or ? 'Estimated from live OpenRouter speed' : 'Estimated from output tokens ÷ speed';
    } else if (b.time !== undefined) {
      r.time = b.time;
    } else {
      delete r.time;
    }
  }
}

let localFitCount = 0, localPriced = 0;
function applyPlans() {
  dataVersion++;
  searchText.clear();
  presence.clear();
  cellCache = new WeakMap();
  applySpeeds();
  localFitCount = localPriced = 0;
  fitLocal();
  for (const r of [...rows, ...ecis]) {
    if (!r._api) {
      r._api = { cost: r.cost, run_cost: r.run_cost, price_out: r.price_out };
      for (const [own] of OWN_SUB) if (r[own] !== undefined) r._api[own] = r[own];
    } else {
      for (const k of ['cost', 'run_cost', 'price_out']) if (r._api[k] !== undefined) r[k] = r._api[k]; else delete r[k];
      for (const [own] of OWN_SUB) if (r._api[own] !== undefined) r[own] = r._api[own]; else delete r[own];
    }
    const tier = r.activeTier, apiMult = tier?.apiMult || 1;
    if (apiMult !== 1) {
      for (const k of ['cost', 'run_cost', 'price_out']) if (r[k] !== undefined) r[k] *= apiMult;
      for (const [own] of OWN_SUB) if (r[own] !== undefined) r[own] *= apiMult;
    }
    const p = extra.plans[extra.plan[r.slug]];
    let name = p && (Object.hasOwn(offersOf(p), S.plans[p.lab]) ? S.plans[p.lab] : ownPlan(p, S.tier));
    let [share, fee, note] = name ? offersOf(p)[name] : [1, undefined, p && S.tier && ownPlans(p).length ? NO_PLAN_NEAR(S.tier) : AT_API_RATE];
    let subMult = 1;
    if (tier) {
      if (tier.plan && p && Object.hasOwn(offersOf(p), tier.plan)) {
        name = tier.plan;
        [share, fee, note] = offersOf(p)[name];
      }
      if (tier.planMult && name && (!tier.plan || name === tier.plan)) {
        subMult = tier.planMult / apiMult;  // planMult multiplies standard plan burn (base API * share * planMult)
        note = [note, `${tier.name === 'ultrafast' ? 'Ultrafast' : 'Fast'}: ${tier.planMult}× plan usage`].filter(Boolean).join(' · ');
      } else {
        name = undefined; share = 1; fee = undefined;
        note = `${tier.name === 'ultrafast' ? 'Ultrafast' : 'Fast'} tier billed at ${apiMult}× API rate (outside plan)`;
      }
    }
    const effShare = share * subMult;
    const derived = { sub_cost: r.cost * effShare, sub_run: r.run_cost * effShare, sub_x: name ? 1 / (share * (tier?.planMult || 1)) : undefined, sub_fee: fee, sub_tasks: fee / (r.cost * effShare) };
    for (const [k, v] of Object.entries(derived)) if (Number.isFinite(v)) r[k] = v; else delete r[k];
    for (const [own, twin] of OWN_SUB) { const v = r[own] * effShare; if (Number.isFinite(v)) r[twin] = v; else delete r[twin]; }
    if (name) r.plan = name; else delete r.plan;
    r.planNote = note || '';
    const loc = estimateLocal(r);
    r.localFit = !!loc;
    r.localUsed = false;
    if (loc) {
      if (rows.includes(r)) { localFitCount++; if (loc.cost !== undefined) localPriced++; }
      r.local_tps = loc.tps; r.local_price = loc.priceOut; r.local_q = loc.q; r.localNote = loc.note;
      r.localMeasured = loc.measured; r.localGb = loc.wGb; r.localRamFrac = loc.ramFrac; r.localFitTps = loc.fitTps;
      if (loc.cost !== undefined) r.local_cost = loc.cost; else delete r.local_cost;
      if (loc.time !== undefined) r.local_time = loc.time; else delete r.local_time;
      if (L.on) {
        r.localUsed = true;
        r.price_out = loc.priceOut;
        if (loc.cost !== undefined) {
          const ratio = r._api.cost > 0 ? loc.cost / r._api.cost : null;
          r.cost = r.sub_cost = loc.cost;
          if (ratio != null && Number.isFinite(r._api.run_cost)) r.run_cost = r.sub_run = r._api.run_cost * ratio;
          for (const [own, twin] of OWN_SUB) if (ratio != null && Number.isFinite(r._api[own])) r[own] = r[twin] = r._api[own] * ratio;
        }
        r.plan = 'Local';
        r.planNote = loc.note;
      }
    } else {
      delete r.local_tps; delete r.local_price; delete r.local_cost; delete r.local_time; delete r.local_q; delete r.localNote;
      r.localMeasured = false; r.localGb = 0; r.localRamFrac = 0; delete r.localFitTps;
    }
  }
}

const int = v => {
  v = Math.round(v);
  if (!(Math.abs(v) < 1e15)) return v.toLocaleString('en-US');
  const digits = String(Math.abs(v));
  let out = '';
  for (let i = digits.length; i > 0; i -= 3) out = digits.slice(Math.max(0, i - 3), i) + (out && ',') + out;
  return (v < 0 ? '-' : '') + out;
};
const FMT = {
  n: v => Math.abs(v) >= 1000 ? int(v) : v && Math.abs(v) < 1 ? v.toPrecision(2) : v.toFixed(1),
  i: int,
  '%': v => (v * 100).toFixed(1) + '%',
  $: v => (v < 0 ? '-$' : '$') + (!v ? 0 : Math.abs(v) < 0.995 ? Math.abs(v).toPrecision(2) : Math.abs(v) < 100 ? Math.abs(v).toFixed(2) : int(Math.abs(v))),
  s: v => (v < 10 ? v.toFixed(1) : int(v)) + 's',
  k: v => v >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : Math.round(v / 1e3) + 'K',
  b: v => v >= 1e3 ? +(v / 1e3).toFixed(1) + 'T' : +v.toFixed(1) + 'B',
  F: v => v.toExponential(1).replace('e+', 'e'),
  x: v => (v >= 9.95 ? Math.round(v) : v.toFixed(1)) + 'x',
  d: v => v,
  t: v => v,
};
const isPlan = k => COL.get(k).g === 'Subscription' || COL.get(k).priced;
function show(r, k) {  // ≈ marks a plan share, local estimate, or backfilled speed/time
  if (r[k] === undefined) return '–';
  const c = COL.get(k), text = r[k] === 0 && c.free ? 'free' : FMT[c.f](r[k]);
  const localEst = c.g === 'Local' && !(k === 'local_tps' && r.localMeasured);
  const approx = c.f !== 't' && ((r.planNote && isPlan(k)) || localEst || (r.localUsed && isCostCol(k))
    || (k === 'speed' && r.speedNote) || (k === 'ttft' && r.ttftNote) || (k === 'time' && r.timeNote));
  return approx ? '≈' + text : text;
}
function speedCaveat(r, k) {
  const parts = [];
  if (k === 'speed' && r.speedNote) parts.push(`Speed: ${r.speedNote}`);
  if (k === 'ttft' && r.ttftNote) parts.push(`First token: ${r.ttftNote}`);
  if (k === 'time' && r.timeNote) parts.push(r.timeNote);
  if ((k === 'sub_tps' || k === 'sub_turn' || k === 'sub_ratio' || k === 'speed') && r.subSpeedNote) {
    parts.push(`Sub: ${r.subSpeedNote}`);
  }
  if ((k === 'speed_max' || k === 'speed') && r.fastHost && r.speed_max > (r.speed || 0) * 1.05) {
    parts.push(`Fastest API: ${r.fastHost} (${Math.round(r.speed_max)} tok/s)`);
  }
  if ((k === 'speed' || k === 'speed_max' || k === 'sub_tps' || isPlan(k)) && r.speedTiers) {
    const t = Object.entries(r.speedTiers).map(([n, v]) => {
      const m = [v.apiMult ? `${v.apiMult}× API` : '', v.planMult ? `${v.planMult}× ${v.plan || 'plan'}` : ''].filter(Boolean).join(', ');
      return `${n[0].toUpperCase() + n.slice(1)} ${Math.round(v.tps)} tok/s${m ? ` (${m})` : ''}`;
    }).join(' · ');
    if (t) parts.push(`Tiers: ${t}`);
  }
  return parts.join(' · ');
}
const caveat = (r, k) => r[k] === undefined ? '' : speedCaveat(r, k) || (isPlan(k) ? r.planNote : r['?']?.includes(k) ? 'The publisher did not state the reasoning effort' : '');

// A colour nudged until it stands out from the light or the dark background (text 4.5, marks 3).
function nudge(hex, toward, background, least = 4.5) {
  let rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const luminance = () => rgb.map(c => c / 255).map(c => c <= 0.04 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = () => (Math.max(luminance(), background) + 0.05) / (Math.min(luminance(), background) + 0.05);
  for (let i = 0; i < 20 && contrast() < least; i++) rgb = rgb.map(c => Math.round(c + (toward - c) * 0.12));
  return rgb;
}
const rgbHex = rgb => rgb.reduce((h, v) => h + v.toString(16).padStart(2, '0'), '#');
const readable = (hex, toward, background, least) => `rgb(${nudge(hex, toward, background, least)})`;

// ---- marks: how models are told apart ----
// Colour is the lab, exactly as Artificial Analysis colours it (DATA.colors): OpenAI is not green, Google is.
// Shape, solid or hollow, and line pattern are the model. A colour too close to the page in one theme is
// nudged until it shows (OpenAI's near-black turns light gray on dark); a lab AA gives no colour is gray.
// Labs whose colours sit too close to tell apart in either theme (CIE Lab distance under CLASH_DELTA) get
// models with different shapes and fills for as long as the sixteen looks last.
const FALLBACK = '#8a8a93', CLASH_DELTA = 22, LIGHT_PAGE = 1, DARK_PAGE = 0.006;
const cielab = rgb => {
  const [r, g, b] = rgb.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883];
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
};
const creators = [...new Set(rows.map(r => r.creator))];
const tones = new Map(creators.map(c => {
  const hex = /^#[0-9a-f]{6}$/i.test(DATA.colors?.[c]) ? DATA.colors[c] : FALLBACK;
  return [c, [nudge(hex, 0, LIGHT_PAGE, 3), nudge(hex, 255, DARK_PAGE, 3)]];  // [light page, dark page]
}));
const hueOf = creator => tones.has(creator) ? creator : creators[0];
const apart = (a, b) => [0, 1].every(theme => {
  const [p, q] = [cielab(tones.get(a)[theme]), cielab(tones.get(b)[theme])];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) >= CLASH_DELTA;
});
const LOOKS = [false, true].flatMap(hollow => Chart.SHAPES.map((shape, i) =>
  ({ shape, hollow, dash: Chart.DASHES[(i + (hollow ? 4 : 0)) % Chart.DASHES.length] })));
const looks = new Map();
// best models choose first, so those most often on screen get the plainest marks and are the last to share one
const clashing = new Map(creators.map(c => [c, creators.filter(o => o === c || !apart(c, o))]));
const taken = new Map(creators.map(c => [c, LOOKS.map(() => 0)]));  // lab -> models using each look
for (const [model, [r]] of models) {
  const hue = hueOf(r.creator), uses = LOOKS.map(() => 0);
  for (const other of clashing.get(hue)) taken.get(other).forEach((n, i) => uses[i] += n);
  const look = uses.indexOf(Math.min(...uses));
  taken.get(hue)[look]++;
  looks.set(model, { hue, look, ...LOOKS[look] });
}
const rgbOf = rgb => `rgb(${rgb})`;
const markCache = new Map();  // model -> its mark, built once the colours below exist
const paint = new Map(creators.map(c => {
  const [light, dark] = tones.get(c), [lightInk, darkInk] = [nudge(rgbHex(light), 0, LIGHT_PAGE), nudge(rgbHex(dark), 255, DARK_PAGE)];
  return [c, { color: `light-dark(${rgbOf(light)}, ${rgbOf(dark)})`, ink: `light-dark(${rgbOf(lightInk)}, ${rgbOf(darkInk)})`,
    pair: [rgbOf(light), rgbOf(dark)], inkPair: [rgbOf(lightInk), rgbOf(darkInk)] }];  // pairs: [light page, dark page], for canvas
}));
const colorOf = creator => paint.get(hueOf(creator)).color;
for (const [model, look] of looks) markCache.set(model, { ...look, ...paint.get(look.hue) });
const dot = color => `<i style="background:${color}"></i>`;
const swatch = creator => dot(colorOf(creator));
const comparing = () => Object.keys(S.compare).length > 0;
const seriesColor = slot => `light-dark(${SERIES[slot][0]}, ${SERIES[slot][1]})`;
const seriesInk = slot => `light-dark(${readable(SERIES[slot][0], 0, 1)}, ${readable(SERIES[slot][1], 255, 0.006)})`;
const seriesInkPair = slot => [readable(SERIES[slot][0], 0, 1), readable(SERIES[slot][1], 255, 0.006)];
function markOf(r) {  // a compared model takes its slot's colour, shape and line pattern, all different
  if (Object.hasOwn(S.compare, r.model)) {
    const slot = S.compare[r.model];
    return { color: seriesColor(slot), ink: seriesInk(slot), pair: SERIES[slot], inkPair: seriesInkPair(slot), shape: Chart.SHAPES[slot], hollow: false, dash: Chart.DASHES[slot] };
  }
  return markCache.get(r.model);
}
const markIcon = (r, line) => Chart.glyph(markOf(r), line);

// Ranges are typed the way cells read: 40 means 40%; 128k, 1m and 2t work; dates are 2026 or 2026-10.
function bound(text, f) {
  const t = String(text ?? '').trim().toLowerCase();
  if (f === 'd') return /^\d{4}/.test(t) ? t : null;
  const x = parseFloat(t.replace(/[$,]/g, '')), unit = t.at(-1);
  if (Number.isNaN(x)) return null;
  if (f === '%') return x / 100;
  if (f === 'k') return x * (unit === 'm' ? 1e6 : unit === 'k' ? 1e3 : 1);
  if (f === 'b') return x * (unit === 't' ? 1e3 : 1);
  return x;
}
const within = (v, { side, x }) => v !== undefined && (
  typeof x === 'string' ? (side ? v.slice(0, x.length) <= x : v >= x) : side ? v <= x + 1e-9 : v >= x - 1e-9);

const labShown = lab => S.labsOnly === S.labs.includes(lab);
const modelShown = model => labShown(labOf(model)) && !S.hidden.includes(model);
// A render asks for the models that match several times (each pool, with and without the hidden ones). The answer
// depends only on these parts of the state and on the plans applied to the rows, so it is worked out once for them.
const lineageCache = new Map();
function lineageOf(r) {
  const hit = lineageCache.get(r.model);
  if (hit) return hit;
  const fam = r.family || r.name || '';
  const preview = /\b(preview|experimental|exp|beta)\b/i.test(fam);
  const s = fam
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:20\d{2}[-/]\d{2}(?:[-/]\d{2})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*20\d{2})\b/gi, ' ')
    .replace(/(?:^|[\s-])(?:0[1-9]|1[0-2])[0-3]\d\b/g, ' ')
    .replace(/\b(?:preview|experimental|exp|latest|chat|instruct|reasoning|non-reasoning|it)\b/gi, ' ');
  const ver = [];
  const line = s
    .replace(/\b([a-z]+?(?=\d))?(\d+(?:\.\d+)*)(?!(?:\.\d+)?[bmtkd]\b|[a-z0-9])/gi, (m, pre = '', num) => {
      const parts = num.split('.').map(Number);
      if (parts[0] >= 100) return m;
      ver.push(...parts);
      return pre ? pre + ' ' : ' ';
    })
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const info = { key: `${r.creator}|${line}`, ver, rel: r.released || '', preview, old: !!r.old };
  lineageCache.set(r.model, info);
  return info;
}
function cmpVer(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}
// Which of two versions of a line is the newer, above zero when a is. The release date decides when both have one: a number can mislead
// ("Grok 4.20" is a name, from before 4.3 to 4.7), and a lab's numbering is not always in order. Without dates, the version number, then a final
// release over a preview and a current model over a retired one.
function newerOf(a, b) {
  if (a.rel && b.rel && a.rel !== b.rel) return a.rel > b.rel ? 1 : -1;
  const vc = cmpVer(a.ver, b.ver);
  return vc || (b.preview - a.preview) || (b.old - a.old);
}
function latestOnly(list) {
  const best = new Map();
  for (const r of list) {
    const info = lineageOf(r), cur = best.get(info.key);
    if (!cur || newerOf(info, cur) > 0) best.set(info.key, info);
  }
  return list.filter(r => {
    if (S.pins.includes(r.slug) || Object.hasOwn(S.compare, r.model)) return true;
    const info = lineageOf(r), top = best.get(info.key);
    return !top || info === top || newerOf(info, top) >= 0;
  });
}

let dataVersion = 0;  // bumped each time applyPlans rewrites the rows
const matched = new Map();  // pool -> { key, [slotKey]: the answer }
function matches(anyModel = false, pool = rows, keepOlder = false) {  // `anyModel` ignores which models and labs are hidden
  const key = JSON.stringify([dataVersion, S.q, S.open, S.reasoning, S.geo, S.latest, S.retired, S.priced, S.apiOnly, S.mine, S.plans, S.tier, S.pinnedOnly, S.pins, S.ranges, S.labs, S.labsOnly, S.hidden]);
  let slot = matched.get(pool);
  if (slot?.key !== key) matched.set(pool, slot = { key });
  const sk = `${anyModel ? 1 : 0}:${keepOlder ? 1 : 0}`;
  return (slot[sk] ??= findMatches(anyModel, pool, keepOlder)).slice();  // a copy, since callers sort and filter theirs
}
const searchText = new Map();  // row -> its name, creator and plan, lowercased, for the search box
function findMatches(anyModel, pool, keepOlder = false) {
  // "claude max, gpt" = (claude AND max) OR gpt
  const any = S.q.toLowerCase().split(',').map(part => part.split(/\s+/).filter(Boolean)).filter(words => words.length);
  const bounds = Object.entries(S.ranges).flatMap(([k, pair]) =>
    [0, 1].map(side => ({ k, side, x: pair[side] ? bound(pair[side], COL.get(k).f) : null }))).filter(b => b.x !== null);
  const mine = new Set(Object.values(S.plans));
  const found = pool.filter(r => {
    const text = any.length ? searchText.get(r) ?? searchText.set(r, `${r.name} ${r.creator} ${r.plan ?? ''}`.toLowerCase()).get(r) : '';
    return (!any.length || any.some(words => words.every(w => text.includes(w))))
      && (!S.open || r.open === (S.open === '1'))
      && (!S.geo.length || S.geo.includes(geoOf(r)))
      && (!S.reasoning || r.reasoning === undefined || r.reasoning === (S.reasoning === '1'))  // Epoch does not say
      && (S.retired || !r.old)
      && (anyModel || modelShown(r.model))
      && (!S.priced || r.plan !== undefined)
      && (!S.apiOnly || atApiRate(r))
      && (!S.mine || (S.tier ? r.plan !== undefined : !mine.size || mine.has(r.plan)))  // with a tier, the plans picked are the ones at that price
      && (!L.on || !L.fitOnly || r.localFit)
      && (!S.pinnedOnly || !S.pins.length || S.pins.includes(r.slug))
      && bounds.every(b => within(r[b.k], b));
  });
  return S.latest && !keepOlder && !anyModel ? latestOnly(found) : found;
}
function oneEach(list) {  // data.js is best-first, so this keeps each model's best variant, plus pinned ones
  const seen = new Set();
  return list.filter(r => (!seen.has(r.model) && !!seen.add(r.model)) || S.pins.includes(r.slug));
}
// what the large chart, or the open table, draws from
const current = () => sheetMode() === 'table' ? poolOf(S.sort) : poolOf(S.x, S.y);
function visible(everyEffort, pool = current()) {  // comparing shows every effort of the chosen models, within the filters
  if (comparing()) return matches(true, pool).filter(r => Object.hasOwn(S.compare, r.model));
  return S.efforts || everyEffort ? matches(false, pool) : oneEach(matches(false, pool));
}
const sorted = list => list.sort((a, b) => {
  const x = a[S.sort], y = b[S.sort];
  if (x === undefined || y === undefined) return (x === undefined) - (y === undefined);  // blanks last
  return (x < y ? -1 : x > y ? 1 : 0) * S.dir;
});

// ---- charts ----
const drawn = new WeakMap();  // chart element -> its last drawing, for hover, clicks and zoom; goes with the element
// one setting each way (lin, log or toe), for every chart; dates stay linear
const modeOf = (axis, k) => COL.get(k).f === 'd' && S[axis + 'scale'] !== 'log' ? 'lin' : S[axis + 'scale'];  // a date takes lin or log (the time before the newest), not toe
// a metric's value in a row as a number: dates become times, each date text parsed once
const times = new Map();
const timeOf = text => times.get(text) ?? times.set(text, Date.parse(text)).get(text);
const readers = new Map();
const reader = k => readers.get(k) ?? readers.set(k, COL.get(k).f === 'd' ? r => r[k] === undefined ? undefined : timeOf(r[k]) : r => r[k]).get(k);
const number = (r, k) => reader(k)(r);

// Each part of a render reads only some of the state, so it is worked again only when that has changed. Its signature
// is the part of S it can depend on, written out; S is changed in place in places, so a signature is the safe way to know.
const read = keys => JSON.stringify(keys.map(k => S[k]));
const FILTERS = ['q', 'open', 'reasoning', 'geo', 'latest', 'retired', 'priced', 'apiOnly', 'mine', 'plans', 'tier', 'pinnedOnly', 'pins', 'ranges', 'labs', 'labsOnly', 'hidden'];
const STAGE = [...FILTERS, 'compare', 'efforts', 'lines', 'view'];  // what decides the rows each chart is drawn from
const SHOWN = ['xscale', 'yscale', 'trim', 'frontier', 'labels', 'lines'];  // with the zoom, the rest of what the large chart reads
const LOCAL_SPEED_TWIN = { speed: 'local_tps', sub_tps: 'local_tps', speed_max: 'local_tps', time: 'local_time' };  // speed/time axes overlay Local alongside API/Sub when Local is on (cost axes swap directly)

// Sizes are kept as the page last reported them. Asking the page for one after anything has been written makes the
// browser lay all of it out on the spot, so drawing never asks: a ResizeObserver says when one has really changed.
const dims = { w: 0, h: 0, top: 0, bottom: 0, head: 0, shelfW: 0, shelfH: 0, legend: 0 };
const stageBox = document.querySelector('.featured');
function takeDims() {  // 0 if no size moved, 2 if the large chart's own did, 1 for any other
  const next = { w: stageBox.clientWidth, h: stageBox.clientHeight, top: $('hudtop').offsetHeight, bottom: $('hudbottom').offsetHeight,
    head: $('gridbar').offsetHeight, shelfW: $('shelf').clientWidth, shelfH: $('shelf').clientHeight, legend: $('legend').clientWidth };
  const moved = Object.keys(next).some(k => next[k] !== dims[k]), sized = next.w !== dims.w || next.h !== dims.h;
  Object.assign(dims, next);
  return moved ? sized ? 2 : 1 : 0;
}

// A small chart is drawn again only when what it shows may have changed. Its key is the state that can change
// it: all of S but what only the large chart, the table or the grid's own layout read, and the chart's size.
const NOT_IN_SMALL = new Set(['view', 'x', 'y', 'zoom', 'labels', 'bars', 'vert', 'priceBars', 'bars3', 'topN', 'cols', 'sort', 'dir', 'tab', 'find', 'fam', 'bx', 'ebx', 'own',
  'splits', 'allBench', 'tx', 'ty', 'expanded', 'split']);
const SMALL = Object.keys(DEFAULT).filter(k => !NOT_IN_SMALL.has(k));
const smallKey = size => JSON.stringify([dataVersion, size, $('app').dataset.sheet, SMALL.map(k => S[k])]);

// the drawing of one chart: its scene, and what hovering and clicking need to know about it
function chartOf(x, y, big, { size, zoom = big ? S.zoom : null, key }) {
  const { every: latestEvery, allEvery, base } = stage.get(poolOf(x, y)), [w, h] = size, strip = !big && $('app').dataset.sheet === 'strip';
  const timeline = COL.get(x).f === 'd' && !comparing();
  const every = timeline ? allEvery : latestEvery;
  const [atX, atY] = [reader(x), reader(y)];
  let points = [];
  for (const r of every) { const px = atX(r), py = atY(r); if (Number.isFinite(px) && Number.isFinite(py)) points.push({ r, x: px, y: py }); }
  // Over time there are no effort lines: each model shows only its best variant (by the vertical metric), whatever the efforts setting says.
  if (timeline) {
    const sign = COL.get(y).low ? -1 : 1, best = new Map();
    for (const p of points) { const q = best.get(p.r.model); if (!q || p.y * sign > q.y * sign) best.set(p.r.model, p); }
    const keep = new Set(best.values());
    points = points.filter(p => keep.has(p) || S.pins.includes(p.r.slug));
  }
  let localTwins = null;
  if (big && L.on && (LOCAL_SPEED_TWIN[x] || LOCAL_SPEED_TWIN[y])) {
    const lxKey = LOCAL_SPEED_TWIN[x], lyKey = LOCAL_SPEED_TWIN[y];
    const atLX = lxKey ? reader(lxKey) : null, atLY = lyKey ? reader(lyKey) : null;
    localTwins = new Map();
    for (const p of points) {
      if (!p.r.localFit) continue;
      const lx = atLX ? atLX(p.r) : p.x, ly = atLY ? atLY(p.r) : p.y;
      if (Number.isFinite(lx) && Number.isFinite(ly) && (lx !== p.x || ly !== p.y)) {
        const kShow = lxKey || lyKey;
        localTwins.set(p.r.slug, { slug: p.r.slug + '@local', lx, ly, label: (comparing() ? `${shortFamily(p.r)} · ` : '') + `Local ${show(p.r, kShow)}` });
      }
    }
  }
  const drawing = Chart.draw({
    points, keep: r => base.has(r), w, h, big, x: COL.get(x), y: COL.get(y),
    margin: big ? { l: 50, r: 14, t: dims.top + 12, b: dims.bottom + 18 }
      : strip ? { l: 30, r: 5, t: 19, b: 14 } : { l: 42, r: 10, t: 22, b: 15 },
    mode: { x: modeOf('x', x), y: modeOf('y', y) }, zoom,
    show: timeline ? { ...S, lines: false } : S, pins: new Set(S.pins), mark: markOf, compare: comparing(),
    api: isPlan(x) || isPlan(y) ? atApiRate : null,  // on a chart of plan prices, the dots that are the API's are ringed
    localTwins,
  });
  return { ...drawing, x, y, every, compared: comparing(), key };
}
function plot(host, x, y, big, { size = [host.clientWidth, host.clientHeight], zoom, key } = {}) {
  const drawing = chartOf(x, y, big, { size, zoom, key });
  Paint.mount(host, drawing, big ? `${COL.get(y).l} against ${COL.get(x).l}: ${drawing.shown ?? 0} models` : '');
  drawn.set(host, drawing);
  return drawing;
}

// The large chart's last dozen drawings, by everything they were drawn from: stepping back to a chart, or turning the
// names off and on, finds its drawing again instead of working it out.
const looked = new Map();
const bigKey = (x, y, zoom) => [stageSig, x, y, JSON.stringify(zoom), read(SHOWN), dims.w, dims.h, dims.top, dims.bottom].join('|');
function bigChart(x, y, peeking) {
  const host = $('plot'), prior = drawn.get(host), key = bigKey(x, y, peeking ? null : S.zoom);
  if (prior?.key === key) return prior;  // nothing it is drawn from has changed
  let drawing = looked.get(key);
  looked.delete(key);
  const before = UX.places(prior);  // where each dot is now, for the new drawing to move them from
  if (!drawing) drawing = chartOf(x, y, true, { size: [dims.w, dims.h], zoom: peeking ? null : S.zoom, key });
  looked.set(key, drawing);
  if (looked.size > 128) looked.delete(looked.keys().next().value);
  Paint.mount(host, drawing, `${COL.get(y).l} against ${COL.get(x).l}: ${drawing.shown ?? 0} models`);
  drawn.set(host, drawing);
  UX.glide(host, before);
  if (!peeking && !scrubbing) warm();
  return drawing;
}
// The charts nearby are drawn while the page is idle, so that scrubbing or stepping finds them ready.
let warming = 0;
const idly = window.requestIdleCallback ? window.requestIdleCallback.bind(window) : run => setTimeout(() => run({ timeRemaining: () => 8 }), 40);
function warm() {
  if (warming) return;
  warming = idly(deadline => {
    warming = 0;
    const at = stepAt();
    if (at < 0 || S.bars || walk.length < 2) return;
    for (const by of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
      if (deadline.timeRemaining() < 1) return warm();
      const t = walk[(at + by + walk.length) % walk.length], key = bigKey(t.x, t.y, null);
      if (!looked.has(key) && !(t.x === S.x && t.y === S.y)) looked.set(key, chartOf(t.x, t.y, true, { size: [dims.w, dims.h], zoom: null, key }));
    }
  }, { timeout: 1000 });
}

let stage = null, charted = null;  // the rows each pool's charts are drawn from, and the large chart's models, as of the last render
let stageSig = '', stageInfo = new Map();
// one dot per model, plus each chart's Pareto effort levels; comparing, every effort of the chosen models
function prepareStage() {
  const sig = dataVersion + ':' + read(STAGE);
  if (sig === stageSig) return;
  stageSig = sig;
  stageInfo = new Map();
  const lines = sheetMode() !== 'table' && S.lines;
  stage = new Map([rows, ecis].map(pool => {
    const list = visible(lines, pool);
    return [pool, { every: comparing() ? visible(true, pool) : matches(false, pool), allEvery: comparing() ? visible(true, pool) : matches(false, pool, true), base: new Set(list), list }];
  }));
}
const fade = (stops, to) => stops ? `linear-gradient(${to}, ${stops})` : 'none';  // a ramp's colour stops as a gradient
function drawLarge(x = S.x, y = S.y) {
  const peeking = x !== S.x || y !== S.y, axis = { x, y }, bars = S.bars;
  for (const a of ['x', 'y']) {
    const c = COL.get(axis[a]), [btn, src] = [$(a + 'btn'), $(a + 'src')];
    setText(btn, c.l);
    setData(btn, 'lead', bars ? (a === 'y' ? 'Bars' : 'Beside') : a.toUpperCase());
    setTitle(btn, bars ? (a === 'y' ? `${c.l} · what the bars show` : `${c.l} · the figure beside each bar`)
      : `${c.l} · change the ${a === 'x' ? 'horizontal' : 'vertical'} metric`);
    setHidden(src, !c.url);
    if (c.url) { const text = `${c.l} · source ↗`; if (src.getAttribute('href') !== c.url) src.href = c.url; setText(src, text); } else if (src.hasAttribute('href')) src.removeAttribute('href');
  }
  setHidden($('srcgrp'), $('ysrc').hidden && $('xsrc').hidden);
  const host = bars ? $('bars') : $('plot');
  setHidden($('plot'), bars);
  setHidden($('bars'), !bars);
  if (!bars || !S.vert) { setHidden($('rail'), true); setHidden($('barcap'), true); }
  $('plot').parentElement.toggleAttribute('data-bars', bars);
  if (bars) drawBars(x, y); else bigChart(x, y, peeking);
  const drawing = drawn.get(host);
  for (const a of ['x', 'y']) {  // the switch shows the setting; struck through where this chart cannot follow it
    const on = S[a + 'scale'], box = $('scale' + a), date = COL.get(axis[a]).f === 'd';
    const stuck = on !== 'lin' && (bars ? a === 'x' || on === 'toe' || !drawing.log : !!drawing.area && drawing['s' + a].mode !== on);
    for (const el of box.children) {
      setAttr(el, 'aria-pressed', el.dataset.id === on);
      setVar(el, '--ramp', fade(drawing.ramps?.[a][el.dataset.id], 'to right'));  // a 2 px strip: how this scale spreads this axis (flat: it does not)
    }
    // the same strip for the scale the chart really has, as a frame right on the plot's own edges: the horizontal axis's along the top
    // and the bottom, the vertical one's down the left and the right, joined at the corners, so what stretch is applied is always on screen
    const live = drawing.ramps && drawing['s' + a] ? drawing.ramps[a][drawing['s' + a].mode] : null;
    for (const strip of document.querySelectorAll(`.stretch.${a}`)) {
      setHidden(strip, !live);
      setVar(strip, '--ramp', fade(live, a === 'x' ? 'to right' : 'to top'));
    }
    if (a === 'x' && drawing.area) for (const [k, v] of Object.entries({ l: drawing.area.l, t: drawing.area.t, w: drawing.area.w, h: drawing.area.h })) setVar(stageBox, '--p' + k, v + 'px');
    setOn(box, 'stuck', stuck);
    setTitle(box, !stuck ? `${a === 'x' ? 'Horizontal' : 'Vertical'} scale, on every chart`
      : bars && a === 'x' ? 'Bars show this metric as a figure, so it has no scale'
      : bars && on === 'toe' ? 'A bar starts at zero and its length is the figure, so bars stay linear (or log)'
      : date ? 'A date axis takes LOG (the time before the newest) but has no toe: it stays linear'
      : on === 'toe' ? 'This chart cannot take a toe: it stays linear'
      : 'This chart has values below zero, so it stays linear');
  }
  const far = drawing.far;  // the dots at the edge, far beyond the rest
  setHidden($('trimnote'), !far.length);
  setHidden($('apinote'), !drawing.apis && !S.priced);  // with API prices off (Sub only) it stays, struck through, to bring them back
  setAttr($('apinote'), 'aria-pressed', S.priced);
  setText($('trimnote'), `${far.length} far outlier${far.length === 1 ? '' : 's'} at the edge`);
  setTitle($('trimnote'), far.length ? drawing.farTitle ??= far.slice(0, 15).map(r => `${r.name}: ${show(r, y)} · ${show(r, x)}`).join('\n')
    + (far.length > 15 ? `\n+${far.length - 15} more` : '') : '');
  setVar($('notes'), 'bottom', dims.bottom + (bars ? 2 : 20) + 'px');  // just inside the plot, over its lower right; under the bars
  setAttr(host, 'aria-label', bars ? `${label(y)}, ${drawing.shown} bars.` : `${label(x)} against ${label(y)}, ${drawing.shown ?? 0} points.`);
  setOn($('plot').parentElement, 'peek', peeking);
  if (comparing()) {  // a compared model with nothing on this chart is faded in the legend, which says why
    const plotted = new Set(drawing.marks.map(m => m.r.model));
    for (const chip of $('legend').querySelectorAll('[data-chip]')) {
      const missing = !plotted.has(chip.dataset.chip);
      setOn(chip, 'absent', missing);
      setTitle(chip, !missing ? '' : charted.has(chip.dataset.chip) ? 'No result on this chart' : 'Hidden by the filters');
    }
  }
}

// Bar mode: a bar per model (and per pinned or frontier effort level), best first. The bar is the vertical
// metric; the horizontal one is the figure beside it. It is a list, so it scrolls, rows at a time.
const barScroll = new Map();  // where each metric's list was scrolled to, kept as it is scrolled, so that nothing asks the page
let barsOf = '', wasVert = false, barHeadEl = null, barSizerEl = null, barLayout = { step: 60, pad: 8, count: 0 };
$('bars').addEventListener('scroll', () => {
  if (!barsOf) return;
  const box = $('bars'), at = wasVert ? box.scrollLeft : box.scrollTop;
  barScroll.set(barsOf, at);
  Paint.scrollBars(box, at);
}, { passive: true });
$('bars').addEventListener('pointerleave', () => Paint.hoverBar($('bars'), null));
function settleBars() {  // once the list is in the page: back to where this metric's list was scrolled to
  const box = $('bars'), at = barScroll.get(barsOf) ?? 0;
  box.scrollLeft = wasVert ? at : 0;
  box.scrollTop = wasVert ? 0 : at;
  Paint.scrollBars(box, at);
  fadeAll();
}
// The name a bar goes by: the model without its brand word, which the colour and the legend already say ("Fable 5.2", "6.2 Sol",
// not "Claude Fable 5.2", "GPT-6.2 Sol"), and its effort without brackets or small print ("Xhigh", not "(Xhigh, Default Fallback)").
// A lab's brand word is the one most of its models start with. A name keeps it when dropping it would leave no name, only numbers
// and sizes ("Grok 4.7", "Qwen4 Max", "Inkling 2 Small"), or make two models read alike. The full name is still the tooltip's.
const barNames = new Map();  // slug -> [the model, its effort]
const shortOf = new Map();  // family -> the family without its lab's brand word
const PLAIN = new Set('max pro small medium large mini lite flash air plus next preview open full base turbo ultra nano micro instruct chat thinking reasoning'.split(' '));  // words that size a model, not name it: with only these left, the brand stays
// what is left of a family reads as a name when it begins with a name word ("Fable 5.2") or is a version and one name word ("6.2 Sol"),
// and not when it is figures, sizes and tails ("3 7B Think", "3.0-flash-Fin")
const readsAsName = rest => { const a = /^([A-Z][a-z]{2,})(?![a-z])/.exec(rest) ?? /^[\d.]+ ([A-Z][a-z]{2,})$/.exec(rest); return !!a && !PLAIN.has(a[1].toLowerCase()); };
function shortFamily(r) {
  if (!shortOf.size) {
    const word = f => /^[A-Za-z]{2,}/.exec(f)?.[0] ?? '', cut = new Map(), byShort = new Map();
    for (const [lab, list] of labModels) {
      const tally = Map.groupBy(list, m => word(models.get(m)[0].family)), [top, hits] = [...tally].filter(([w]) => w).sort((a, b) => b[1].length - a[1].length)[0] ?? [];
      if (top && hits.length >= 3 && hits.length >= list.length * 0.6) cut.set(lab, top);
    }
    for (const list of models.values()) {
      const { family: f, creator: lab } = list[0], w = cut.get(lab), rest = w && f.startsWith(w) ? f.slice(w.length).replace(/^[-\s]+/, '') : f, short = readsAsName(rest) ? rest : f;
      shortOf.set(f, short);
      (byShort.get(short) ?? byShort.set(short, new Set()).get(short)).add(f);
    }
    for (const fams of byShort.values()) if (fams.size > 1) for (const f of fams) shortOf.set(f, f);  // two models would read alike
  }
  return shortOf.get(r.family) ?? r.family;
}
function barName(r) {
  let got = barNames.get(r.slug);
  if (!got) {
    const qual = s => /\(([^)]*)\)\s*$/.exec(s.name)?.[1] ?? '', tier = s => qual(s).split(',')[0].trim();
    const alike = (models.get(r.model) ?? []).some(s => s !== r && tier(s) === tier(r));  // another variant has the same effort: keep the small print
    barNames.set(r.slug, got = [shortFamily(r), alike ? qual(r).replace(/,\s*/g, ' ') : tier(r)]);
  }
  return got;
}
// The name under a bar as Artificial Analysis words it: the whole model name and its effort in brackets and lower case ("Claude Fable
// 5.2 (max)"), in the shortest run of lines none wider than 7.2 ems, the effort kept with the last word of the name when the two fit
// together, and the lines made as even as it allows.
const nameRuler = document.createElement('canvas').getContext('2d'), wrapped = new Map(), nameNames = new Map();
const LEVELS = new Set('max xhigh high medium low minimal none'.split(' '));
function aaName(r) {
  let got = nameNames.get(r.slug);
  if (got === undefined) {
    const effort = barName(r)[1];
    nameNames.set(r.slug, got = effort ? `${r.family} (${LEVELS.has(effort.toLowerCase()) ? effort.toLowerCase() : effort})` : r.family);
  }
  return got;
}
function wrapName(full) {
  let got = wrapped.get(full);
  if (got) return got;
  const A = Paint.AA, L = A.wrapW;
  nameRuler.font = `${A.nameFs}px ${A.fam}`;
  const w = t => nameRuler.measureText(t).width;
  const m = /^(.*?)\s*(\([^)]*\))$/.exec(full), words = (m ? m[1] : full).split(/\s+/).filter(Boolean);
  const glued = m && words.length ? [...words.slice(0, -1), `${words[words.length - 1]} ${m[2]}`] : full.split(/\s+/).filter(Boolean);
  const tokens = glued.flatMap(t => w(t) > L ? t.split(' ') : [t]);  // the effort goes with the last word unless the two are too wide for a line
  // a line is no wider than L, unless it is one word that is
  const fits = (from, to) => to - from === 1 || w(tokens.slice(from, to).join(' ')) <= L;
  got = w(full) <= L ? [full] : null;
  for (let n = 2; !got && n <= Math.min(3, tokens.length); n++) {  // the fewest lines (three at most) that fit; of those, the one whose widest line is narrowest
    let best = null;
    const cut = (start, left, acc) => {
      if (left === 1) {
        if (!fits(start, tokens.length)) return;
        const lines = [...acc, tokens.slice(start).join(' ')], ws = lines.map(w), mx = Math.max(...ws);
        if (!best || mx < best.mx - 1 || (Math.abs(mx - best.mx) <= 1 && ws[0] < best.first)) best = { lines, mx, first: ws[0] };
        return;
      }
      for (let end = start + 1; end <= tokens.length - (left - 1); end++) if (fits(start, end)) cut(end, left - 1, [...acc, tokens.slice(start, end).join(' ')]);
    };
    cut(0, n, []);
    if (best) got = best.lines;
  }
  if (!got) {  // more than three lines' worth: two full lines, then what is left on a third, cut short
    const lines = [];
    let i = 0;
    for (let ln = 0; ln < 2 && i < tokens.length; ln++) {
      let line = tokens[i++];
      while (i < tokens.length && w(`${line} ${tokens[i]}`) <= L) line += ` ${tokens[i++]}`;
      lines.push(line);
    }
    if (i < tokens.length) lines.push(tokens.slice(i).join(' '));
    got = lines;
  }
  got = got.map(line => {  // a line wider than a line is cut short, with an ellipsis
    if (w(line) <= L * 1.05) return line;
    let end = line.length;
    while (end > 1 && w(line.slice(0, end) + '…') > L * 1.05) end--;
    return line.slice(0, end) + '…';
  });
  wrapped.set(full, got);
  return got;
}
// how far under the baseline a line of a name reaches (turned about the anchor, lines running down and left), and the whole name
function lineReach(text, j) {
  const A = Paint.AA, th = A.nameAng * Math.PI / 180;
  nameRuler.font = `${A.nameFs}px ${A.fam}`;
  return A.nameAy + nameRuler.measureText(text).width * Math.sin(th) + (j * A.nameLh + A.nameFs * 0.22) * Math.cos(th);
}
const nameReach = lines => Math.max(Paint.AA.logoTop + Paint.AA.logo, ...lines.map((t, j) => lineReach(t, j)));
// a name that reaches farther than `room` loses letters from its farthest line, with an ellipsis, until it does not
function fitName(lines, room) {
  lines = lines.slice();
  for (let guard = 0; guard < 120 && nameReach(lines) > room; guard++) {
    let far = 0;
    lines.forEach((t, j) => { if (lineReach(t, j) > lineReach(lines[far], far)) far = j; });
    const bare = lines[far].replace(/…$/, '');
    lines[far] = bare.length > 1 ? bare.slice(0, -1).trimEnd() + '…' : bare;
  }
  return lines;
}
// The rail under standing bars (not the browser's scrollbar): the whole list as a skyline, best first, and the window of it on
// screen. Drag the window; click the skyline and the bars glide there.
const rail = $('rail'), railThumb = $('railthumb');
let railFrame = 0;
function paintRail(items) {
  const cv = $('railmap'), w = Math.max(1, Math.round(dims.w - 24)), h = 22, dpr = devicePixelRatio || 1, step = w / (items.length || 1);
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const n = matchMedia('(prefers-color-scheme: dark)').matches ? 1 : 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i], tall = 2 + it.p * (h - 5);
    g.fillStyle = it.c[n];
    g.fillRect(i * step, h - tall - 1, Math.max(1, step - 0.6), tall);
  }
  placeRail();
}
function placeRail() {  // the window follows the scroll
  cancelAnimationFrame(railFrame);
  railFrame = requestAnimationFrame(() => {
    const box = $('bars'), on = S.bars && S.vert && box.scrollWidth > box.clientWidth + 2;
    setHidden(rail, !on);
    if (!on) return;
    const w = rail.clientWidth;
    railThumb.style.width = Math.max(20, w * box.clientWidth / box.scrollWidth) + 'px';
    railThumb.style.translate = box.scrollLeft / box.scrollWidth * w + 'px';
  });
}
$('bars').addEventListener('scroll', placeRail, { passive: true });
rail.addEventListener('pointerdown', e => {
  const box = $('bars'), at = rail.getBoundingClientRect(), thumb = railThumb.getBoundingClientRect(), onThumb = e.target === railThumb;
  const toLeft = x => (x - at.left) / at.width * box.scrollWidth;
  if (!onThumb) { box.scrollTo({ left: toLeft(e.clientX) - box.clientWidth / 2, behavior: UX.smooth() ? 'smooth' : 'instant' }); return; }
  const grab = e.clientX - thumb.left;
  e.preventDefault();
  rail.setPointerCapture(e.pointerId);
  rail.classList.add('drag');
  const move = ev => { box.scrollLeft = toLeft(ev.clientX - grab + at.left); };
  rail.addEventListener('pointermove', move);
  rail.addEventListener('lostpointercapture', () => { rail.removeEventListener('pointermove', move); rail.classList.remove('drag'); }, { once: true });
});
const DECK_SHARE = 0.44;  // of the screen's height the bars take when the grid of benchmarks is raised under them (the rest of the bars' names take most of it)
// ---- Standing bars as panels over the same columns: the vertical metric at the bottom (with each model's logo and name under it), the
// horizontal metric over it, and a third set over that, each as tall as Artificial Analysis draws a bar chart (Paint.AA.plot px for
// its axis) when the room allows and, when it does not, as many as fit at 35% of that or better.
const topKey = () => S.priceBars === 'x' ? S.x : S.priceBars;  // the metric the second set shows: the horizontal one ('x'), or a fixed price or speed
function thirdKey(second, y) {  // the third set's metric: the one picked, or the next that is not already a panel
  if (!S.bars3) return '';
  const taken = new Set([y, second]);
  for (const k of [S.bars3, 'time', extra.plans.length ? 'sub_cost' : 'cost', 'cost', 'speed']) if (COL.has(k) && plottable(k) && !taken.has(k)) return k;
  return '';
}
// A set's scale. Costs and times stop at the 80th percentile (the dearer bars fade); a higher-is-better figure or a count that a few
// models dwarf stops at the 92nd percentile when the largest is over 2.5 times it, else at the largest; a date keeps a stub for the oldest.
function topScale(key, shown) {  // `shown`: the finite figures, smallest first
  const c = COL.get(key), hi = shown[shown.length - 1], pick = f => shown[Math.floor((shown.length - 1) * f)];
  if (!shown.length) return { cap: 0 };
  if (c.f === 'd') return { cap: hi };
  return { cap: c.low ? pick(0.8) : shown.length > 16 && hi > pick(0.92) * 2.5 ? pick(0.92) : hi };
}
// the top of an axis of four equal steps that holds `span`: 0 to 80 for 64.8, 0 to 1 for 0.97, 0 to 1600 for 1334
function niceMax(span) {
  if (!(span > 0)) return 1;
  const raw = span / 4, mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (raw <= m * mag * (1 + 1e-9)) return 4 * m * mag;
  return 40 * mag;
}
// a row seen with one figure replaced, for `show` to word: the row itself stands behind it (a prototype), so nothing is copied
// (a row has some three hundred fields, and a swap words one for every model in each further set)
const withValue = (r, key, val) => { const o = Object.create(r); o[key] = val; return o; };
const isNoApi = r => r.ii !== undefined && r.price_in === undefined && r.price_out === undefined && r.speed === undefined && r.time === undefined;  // AA's "No publicly available API": scored, with no price, speed or time

// The scene of standing bars for a list of models: `w` wide, in `availH` of room (the scene is `h` tall when asked for, else as tall as
// it needs), and the list's own scroll.
function makeBarScene(list, front, x, y, { w, availH, h = 0, scroll = 0, sameMode = true }) {
  const A = Paint.AA, cy = COL.get(y), pins = new Set(S.pins), n = list.length;
  const atY = reader(y);
  const second = S.priceBars ? topKey() : '', third = thirdKey(second, y);
  const keys = [y, ...[second, third].filter(k => k && COL.has(k) && k !== y)];
  // each panel's figures: the bar, and beside it the Local one where a speed or a time has a Local twin and Local is on
  const panels = keys.map((key, k) => {
    const main = k === 0, isSpeed = !main && key === 'speed';
    const at = main ? atY : isSpeed ? r => S.priced && Number.isFinite(r.sub_tps) ? r.sub_tps : r.speed : reader(key);
    const textKey = r => isSpeed && S.priced && Number.isFinite(r.sub_tps) ? 'sub_tps' : key;
    const locKey = L.on ? LOCAL_SPEED_TWIN[key] ?? '' : '', atLoc = locKey ? reader(locKey) : null;
    const vals = list.map(p => main ? p.y : at(p.r)), locs = list.map(p => atLoc && p.r.localFit ? atLoc(p.r) : NaN);
    return { key, main, isSpeed, textKey, locKey, vals, locs };
  });
  const axes = panels.map(pn => {
    const c = COL.get(pn.key), all = [...pn.vals, ...pn.locs].filter(Number.isFinite), pos = all.filter(v => v >= 0).sort((a, b) => a - b);
    if (!all.length) return null;
    if (c.f === 'd') {  // dates: the oldest keeps a stub
      const lo = Math.min(...all), hi = Math.max(...all);
      return { frac: v => (v - lo + 30 * 864e5) / (hi - lo + 30 * 864e5), clip: () => false, max: hi, dated: true };
    }
    if (pn.main) {
      const top = Math.max(...all), bottom = Math.min(...all), floor = Math.min(0, bottom);
      const log = modeOf('y', y) === 'log' && all.every(v => v >= 0) && all.some(v => v > 0);
      if (log) {
        const least = Math.min(...all.filter(v => v > 0)) / 2;
        return { frac: v => (Math.log10(Math.max(v, least)) - Math.log10(least)) / (Math.log10(top) - Math.log10(least) || 1), clip: () => false, max: top, log };
      }
      const max = floor + niceMax(top - floor);
      return { frac: v => (v - floor) / (max - floor), clip: () => false, max };
    }
    const { cap } = topScale(pn.key, pos);
    if (!(cap > 0)) return null;
    const max = niceMax(cap);
    return { frac: v => Math.min(1, v / max), clip: v => v > max, max };
  });
  if (!axes[0]) axes[0] = { frac: () => 0, clip: () => false, max: 1 };
  const live = panels.map((pn, k) => k === 0 || (axes[k] && panels[k].vals.some(Number.isFinite)));
  const shown = panels.map((pn, k) => k).filter(k => live[k]);

  // the room: the names under the first panel, then as many panels (each a head and a plot) as fit at 35% of full height or more
  // the names under the columns: the room they take is what the first forty need (at least what a short one does, at most 205 px), and
  // a name farther down the list that would reach farther is cut short to fit
  const wrappedNames = list.map(p => wrapName(aaName(p.r)));
  const reach = Math.min(205, Math.max(150, ...wrappedNames.slice(0, 40).map(nameReach)));
  const names = wrappedNames.map(lines => fitName(lines, reach));
  const label = Math.ceil(reach) + 4 + 26;  // 26: the rail
  const head = c => A.headTop + (c - 1) * A.headMid, room = h ? Math.min(availH, h) : availH;
  let count = shown.length, f = 1;
  for (; count >= 1; count--) {
    f = (room - label - head(count)) / (count * A.plot);
    if (f >= 0.35) break;
  }
  if (count < 1) { count = 1; f = Math.max(0.25, (room - label - head(1)) / A.plot); }
  f = Math.min(1, f);
  const span = A.plot * f, total = Math.ceil(label + count * span + (count - 1) * A.headMid + A.headTop);
  const use = shown.slice(0, count);

  const scenePanels = use.map((k, slot) => {
    const pn = panels[k], ax = axes[k], c = COL.get(pn.key);
    const unitNote = !pn.main && ax.max < Math.max(...pn.vals.filter(Number.isFinite), 0) && !ax.dated
      ? `scale ends at ${show({ [pn.textKey(list[0]?.r ?? {})]: ax.max }, pn.textKey(list[0]?.r ?? {}))}, ${c.f === '$' ? 'dearer' : c.low ? 'longer' : 'bigger'} bars fade` : '';
    const locNote = pn.locKey ? `solid: ${pn.isSpeed ? 'API/Sub' : pn.key === 'cost' || pn.key === 'time' ? 'API' : pn.main ? '' : 'Sub'} · blue: Local (${L.name})` : '';
    const title = pn.main ? (use.length > 1 || pn.locKey ? cy.l : '')
      : pn.isSpeed ? (S.priced ? 'Sub / API tok/s' : 'Output tok/s') : pn.key === 'cost' ? 'API $/task' : c.l;
    return { key: pn.key, title, note: [locNote.replace(/^solid:  · /, ''), unitNote].filter(Boolean).join(' · '),
      base: slot === 0 ? label : label + slot * (span + A.headMid), span };
  });
  const items = list.map((p, i) => {
    const r = p.r, m = markOf(r);
    return {
      i, slug: r.slug, model: r.model, lines: names[i], creator: r.creator,
      logo: (typeof LOGOS === 'object' && LOGOS[r.creator]) || '', hue: DATA.colors[r.creator] || m.pair[0],
      noApi: isNoApi(r), front: S.frontier && front.has(r), pinned: pins.has(r.slug),
      v: use.map(k => {
        const pn = panels[k], ax = axes[k], val = pn.vals[i], lv = pn.locs[i], ok = Number.isFinite(val);
        const text = !ok ? '' : pn.key === 'ii' ? String(Math.round(val)) : show(pn.main ? r : withValue(r, pn.textKey(r), val), pn.textKey(r));  // Intelligence in whole points, as AA prints it
        return { ok, p: ok ? ax.frac(val) : 0, clip: ok && ax.clip(val), text,
          loc: Number.isFinite(lv) ? { p: ax.frac(lv), text: show(r, pn.locKey) } : null };
      }),
    };
  });
  const maxScroll = Math.max(0, A.pad + n * A.step + A.right - w);
  return {
    scene: { vert: true, w, h: h || total, scroll: Math.min(scroll, maxScroll), step: A.step, pad: A.pad, label, panels: scenePanels, items,
      legend: items.some(b => b.noApi), empty: 'No model has a value for this metric.', sameMode, barsOf: y },
    total, label, main: axes[0],
  };
}

// The standing bars: the models shown, best first by the vertical metric. The frontier is the best trade-offs among them (so with one effort per model,
// no other effort sneaks in); Top N then keeps the best few, and a pinned model stays.
function barList(points, cx, cy, base) {
  const way = c => c.low || c.f === 'd' ? -1 : 1, twin = !!cx.scale && cx.scale === cy.scale;
  const shown = points.filter(p => base.has(p.r));
  const front = new Set(comparing() || twin ? [] : Chart.frontier(shown.filter(p => Number.isFinite(p.x)), way(cx), way(cy)).map(p => p.r));
  const all = shown.sort((a, b) => (b.y - a.y) * (cy.low ? -1 : 1)), keep = new Set(S.pins);
  return { front, list: S.topN ? all.filter((p, i) => i < S.topN || keep.has(p.r.slug)) : all };
}

function drawBars(x, y) {
  const box = $('bars'), cx = COL.get(x), cy = COL.get(y), { every, base } = stage.get(poolOf(x, y));
  const [atX, atY] = [reader(x), reader(y)];
  const points = [];
  for (const r of every) { const py = atY(r); if (Number.isFinite(py)) points.push({ r, x: atX(r), y: py }); }
  const { front, list } = barList(points, cx, cy, base);
  box.toggleAttribute('data-vert', true);
  const modeChanged = !wasVert;
  // the bars sit between the two rows of controls, with a line of room for the notes when there are any. Sizes are the page's as last
  // reported (dims), since asking for one here would lay out the list that was just written.
  const deck = S.expanded, top0 = dims.top + 6, bottom0 = dims.bottom + 6 + ($('hidenote').hidden ? 0 : 28);
  const room = dims.h - top0 - bottom0, availH = deck ? Math.min(room, Math.max(300, Math.round(innerHeight * DECK_SHARE))) : room;  // expanded: the top of the screen, over the raised grid
  const savedScroll = barScroll.get(y) ?? 0;
  const { scene, total, main } = makeBarScene(list, front, x, y, { w: Math.max(1, dims.w), availH, scroll: savedScroll, sameMode: !modeChanged });
  const topAt = deck ? top0 : top0 + Math.max(0, availH - total), bottomAt = deck ? dims.h - top0 - total : bottom0;
  setVar(box, 'top', topAt + 'px');
  setVar(box, 'bottom', bottomAt + 'px');
  setHidden($('barcap'), true);
  setVar($('rail'), '--rb', bottomAt + 2 + 'px');
  scene.h = Math.max(1, dims.h - topAt - bottomAt);

  // Persistent lightweight DOM chrome inside #bars: one virtual scroll sizer. All bars, values, logos and names render on one WebGL2 canvas.
  if (barHeadEl) setHidden(barHeadEl, true);
  if (!barSizerEl || !barSizerEl.isConnected) {
    barSizerEl = document.createElement('div');
    barSizerEl.className = 'bar-sizer';
    box.append(barSizerEl);
  }
  const A = Paint.AA;
  setVar(barSizerEl, 'width', `${A.pad + list.length * A.step + A.right}px`);
  setVar(barSizerEl, 'height', '1px');
  Paint.mountBars(box, scene);

  barLayout = { step: A.step, pad: 0, count: list.length };
  barsOf = y;
  wasVert = true;
  paintRail(list.map(p => ({ c: markOf(p.r).pair, p: main.frac(p.y) })));
  later(settleBars);
  $('unzoom').hidden = true;
  drawn.set(box, { bars: true, x, y, every, marks: list.map(p => ({ r: p.r })), rows: new Map(list.map(p => [p.r.slug, p.r])),
    compared: comparing(), shown: list.length, log: false, far: [] });  // `rows`: the row drawn, which on an Epoch chart is Epoch's, not AA's, for the same slug
}

// Markup is written only when it differs from what the element last got: a rewrite makes the browser parse it,
// restyle it and lay it out again, and most renders leave the legend, tab rail and benchmark bar as they were.
const written = new WeakMap();
const put = (el, html) => { if (written.get(el) !== html) { el.innerHTML = html; written.set(el, html); } };
function renderGraphs() {
  prepareStage();
  const pool = poolOf(S.x, S.y), big = stage.get(pool);
  let info = stageInfo.get(pool);
  if (!info) {  // the legend, which names the creators or the compared models, worked out once for these filters
    const all = matches(true, pool);
    const withheld = comparing() ? 0 : new Set(all.map(r => r.model)).size - new Set(big.every.map(r => r.model)).size;
    info = { charted: new Set([...big.base].map(r => r.model)), withheld, legend: comparing()
      ? Object.entries(S.compare).map(([model, slot]) => {
        const name = models.get(model)[0].family;
        return `<span class="chip" data-chip="${esc(model)}">${markIcon(models.get(model)[0], true)}${esc(name)}`
          + `<button class="b" data-act="family" data-id="${esc(model)}" aria-label="Stop comparing ${esc(name)}">×</button></span>`;
      }).join('') + '<button class="b add" popovertarget="compare">+ model</button>'
        + `<button class="b" data-act="opencmp" aria-pressed="${S.view === 'compare'}" title="Open side-by-side comparison sheet (API/Sub speeds, Local speeds, costs &amp; benchmarks)">Side-by-side</button>`
        + '<button id="uncompare" class="b" data-act="uncompare" title="Stop comparing">clear all</button>'
      : [...new Set(all.map(r => r.creator))].map(c => {
        const on = labShown(c), does = S.labsOnly ? `${on ? 'Remove' : 'Add'} ${c}` : on ? `Show only ${c}` : `Show ${c} again`;
        const look = on ? S.labsOnly ? ' on' : '' : S.labsOnly ? ' out' : ' out struck';
        return `<button class="b${look}" data-act="creator" data-id="${esc(c)}" title="${esc(does)} · right-click for more">${swatch(c)}${esc(c)}</button>`;
      }).join('') };
    stageInfo.set(pool, info);
  }
  charted = info.charted;
  setOn($('legend'), 'compared', comparing());
  put($('legend'), info.legend);
  setHidden($('unzoom'), !S.zoom);
  setHidden($('hidenote'), !info.withheld);
  setText($('hidenote'), `${info.withheld} model${info.withheld === 1 ? '' : 's'} hidden · show all`);
  const touched = renderGrid();  // false, 'rail' (only the tabs and the row under them), or 'tiles'
  drawStepper();
  fitLegend();
  drawLarge();  // last, because the controls and the dock around it set its size and margins
  return touched;
}

// the legend is one line; the creators it has no room for are counted on a button. How a legend fits is worked out
// (which asks the page for sizes) once for what it holds and the room it has, then remembered: stepping between a chart
// of AA's models and one of Epoch's swaps between two legends.
let fitted = '';
const fits = new Map();
function fitLegend() {
  const legend = $('legend'), more = $('morecreators'), key = `${written.get(legend)}|${comparing()}|${dims.legend}|${dims.top}|${innerWidth}`;
  if (key === fitted) return;  // what it holds and the room it has are as they were
  fitted = key;
  let fit = fits.get(key);
  if (!fit) {
    legend.style.visibility = '';
    const first = legend.firstElementChild, cramped = !comparing() && first && first.offsetWidth > legend.clientWidth;
    const hidden = comparing() || !legend.clientHeight || !cramped && legend.scrollHeight <= legend.clientHeight + 2;
    fit = { cramped: !!cramped, hidden, text: hidden ? '' : cramped ? `${legend.children.length} labs`
      : `+${[...legend.children].filter(el => el.offsetTop > first.offsetTop + 4).length} more` };
    if (fits.size > 40) fits.clear();
    fits.set(key, fit);
  }
  const visibility = fit.cramped ? 'hidden' : '';
  if (legend.style.visibility !== visibility) legend.style.visibility = visibility;
  setHidden(more, fit.hidden);
  if (!fit.hidden) setText(more, fit.text);
}

// Resting on or scrolling a small chart draws it large; a click keeps it.
// Scrolling over #shelf transitions IMMEDIATELY (zero debounce, zero mouse movement required) through EVERY
// benchmark that crosses under the pointer using cached O(log N) tile geometry (zero elementFromPoint / layout).
let peekTimer = 0, onStage = '', waiting = '', peekedTile = null, scrubbing = false;
let tileBoxes = null, shelfRect = null;
const forgetTiles = () => { tileBoxes = null; shelfRect = null; };
function ensureTileBoxes() {
  if (tileBoxes) return tileBoxes;
  const shelf = $('shelf'), sr = shelf.getBoundingClientRect();
  shelfRect = { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom, width: sr.width, height: sr.height };
  const baseX = sr.left - shelf.scrollLeft, baseY = sr.top - shelf.scrollTop;
  tileBoxes = [];
  for (const el of $('tiles').children) {
    if (!el.classList.contains('tile')) continue;
    const r = el.getBoundingClientRect();
    tileBoxes.push({ el, l: r.left - baseX, r: r.right - baseX, t: r.top - baseY, b: r.bottom - baseY });
  }
  return tileBoxes;
}
function tileIdxAtPoint(clientX, clientY) {
  const boxes = ensureTileBoxes();
  if (!boxes.length || !shelfRect) return -1;
  const shelf = $('shelf');
  const sx = clientX - shelfRect.left + shelf.scrollLeft;
  const sy = clientY - shelfRect.top + shelf.scrollTop;
  // Binary search by left edge `l` (tiles are laid out left-to-right; columns hold 1..5 stacked rows)
  let lo = 0, hi = boxes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (boxes[mid].l <= sx) lo = mid; else hi = mid - 1;
  }
  // Scan the matching column (up to 6 rows back from `lo`)
  for (let i = lo; i >= Math.max(0, lo - 6); i--) {
    const b = boxes[i];
    if (b.r < sx - 1) break;
    if (sx >= b.l && sx <= b.r && sy >= b.t && sy <= b.b) return i;
  }
  return -1;
}
function tileAtPoint(clientX, clientY) {
  const i = tileIdxAtPoint(clientX, clientY);
  return i >= 0 ? tileBoxes[i].el : null;
}
function tileCenterX(idx) {
  const boxes = ensureTileBoxes(), b = boxes[idx];
  return b && shelfRect ? (b.l + b.r) * 0.5 - shelfRect.width * 0.5 : null;
}
function markPeek(tile) {
  if (tile === peekedTile) return;
  if (peekedTile) peekedTile.classList.remove('peeking');
  peekedTile = tile?.classList?.contains('tile') ? tile : null;
  if (peekedTile) peekedTile.classList.add('peeking');
}
// The horizontal metric chosen is authoritative: a grid tile (one on the usual x, or the chosen one) is charted on the chosen `bx` whenever
// this benchmark has it, whatever x the tile was drawn with; a benchmark without it falls back to the tile's own (the usual one).
const wanted = (x, y) => (x === DEFAULT.bx || x === S.bx) && x !== S.bx && S.bx !== y && have(poolOf(S.bx, y), S.bx, y) >= SPARSE ? S.bx : x;
function peek(tile, instant = false) {
  const y = tile?.dataset.y ?? S.y, x = tile ? wanted(tile.dataset.x, y) : S.x, key = `${x} ${y}`;
  markPeek(tile);
  if (instant) {
    clearTimeout(peekTimer);
    waiting = key;
    if (key === onStage) return;
    drawLarge(x, y);
    onStage = key;
    return;
  }
  if (key === waiting) return;  // already on its way
  clearTimeout(peekTimer);
  waiting = key;
  if (key === onStage) return;
  peekTimer = setTimeout(() => {
    drawLarge(x, y);
    onStage = key;
  }, tile ? 24 : 32);
}
const CHART_LINKS = '.tile, [data-act="chart"]';
let resting = null, wheeled = 0, shelfPeekIdx = -1, shelfTargetIdx = -1, shelfChase = 0, shelfSynced = false;
function stopShelfChase() { cancelAnimationFrame(shelfChase); shelfChase = 0; shelfPeekIdx = shelfTargetIdx = -1; }
function stepShelfChase() {
  shelfChase = 0;
  if (scrubbing || shelfTargetIdx < 0 || !tileBoxes?.length) return stopShelfChase();
  const boxes = tileBoxes;
  if (shelfPeekIdx < 0 || shelfPeekIdx >= boxes.length) {
    shelfPeekIdx = shelfTargetIdx;
  } else if (shelfPeekIdx !== shelfTargetIdx) {
    const dir = Math.sign(shelfTargetIdx - shelfPeekIdx);
    const rowY = boxes[shelfTargetIdx].t;
    // Advance strictly to the very next tile on the same horizontal row so fast flings NEVER skip a benchmark!
    let next = shelfPeekIdx + dir;
    while (next !== shelfTargetIdx && Math.abs(boxes[next].t - rowY) > 8) next += dir;
    shelfPeekIdx = next;
  }
  const b = boxes[shelfPeekIdx];
  if (b) peek(b.el, true);
  if (shelfPeekIdx !== shelfTargetIdx) shelfChase = requestAnimationFrame(stepShelfChase);
}
$('shelf').addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch' || e.button) return;
  shelfScroll.stop();
  stopShelfChase();
});
$('shelf').addEventListener('pointerenter', e => {
  if (e.pointerType === 'touch') return;
  shelfSynced = false;
  resting = { clientX: e.clientX, clientY: e.clientY };
});
$('shelf').addEventListener('pointermove', e => {
  if (e.pointerType === 'touch') return;
  shelfSynced = false;
  resting = { clientX: e.clientX, clientY: e.clientY };
  stopShelfChase();
  peek(e.target.closest(CHART_LINKS));
});
$('shelf').addEventListener('pointerleave', e => {
  if (e.pointerType === 'touch') return;
  resting = null;
  stopShelfChase();
  peek(null);
});
// Every frame the shelf scrolls (wheel, spring glide, touchpad, scrollbar): immediately simulate EVERY
// benchmark that crosses under the pointer — ZERO mouse movement, ZERO debounce, ZERO skipped tiles!
$('shelf').addEventListener('scroll', () => {
  if (scrubbing || shelfSynced) return;
  const idx = resting ? tileIdxAtPoint(resting.clientX, resting.clientY)
    : (shelfScroll.active() || performance.now() - wheeled < 800) && shelfRect ? tileIdxAtPoint(shelfRect.left + Math.min(110, shelfRect.width * 0.25), shelfRect.top + shelfRect.height * 0.5)
    : -1;
  if (idx < 0) return;  // hold current benchmark across category headings/gaps instead of snapping back
  shelfTargetIdx = idx;
  if (!shelfChase) stepShelfChase();
}, { passive: true });

// Esc in the emptied benchmark search puts the grid away
$('bfind').addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.target.value) return;
  e.target.blur();
  Object.assign(S, { expanded: false, find: '' });
  render(true);
});

// strip and raised grid: the wheel moves them sideways, a column a notch; the strip also shows an arrow at an end that has more
const sheetMode = () => S.view === 'table' ? 'table' : S.view === 'compare' ? 'compare' : S.expanded ? 'grid' : 'strip';
// the fourth kind of chart: standing bars with the benchmarks raised under them, in as many rows as fit, so a click on one
// swaps the bars at once. It is the raised grid with standing bars, so it has no state of its own.
const decked = () => S.bars && S.vert && S.expanded && S.view === 'graphs';
const KINDS = ['dots', 'vert', 'deck'];
const kindNow = () => !S.bars ? 'dots' : decked() ? 'deck' : 'vert';
function setKind(id) {  // false if it is the kind already
  const next = { bars: id !== 'dots', vert: id !== 'dots', expanded: id === 'deck' ? true : decked() ? false : S.expanded };
  if (id === kindNow() && S.expanded === next.expanded) return false;
  Object.assign(S, next, { zoom: null, view: id === 'deck' ? 'graphs' : S.view });
}
function drawArrows() {
  const shelf = $('shelf'), strip = sheetMode() === 'strip';
  $('lessbtn').hidden = !strip || shelf.scrollLeft < 4;
  $('morebtn').hidden = !strip || shelf.scrollLeft > shelf.scrollWidth - shelf.clientWidth - 4;
}
$('shelf').addEventListener('scroll', drawArrows, { passive: true });
// Motion blur of the strip: while it scrolls, what a very fast display would show to a still eye. Each frame the strip moves by dx px; a frame lasts
// 1/60 s on that display, so the trail is dx px long (times the strength in View → Motion blur), blurred in the page's linear light along the
// row only. A Gaussian of the same spread as a trail of length L has sigma = L / sqrt(12). Every source of scrolling is seen alike (wheel, touchpad, touch, scrollbar),
// since it is measured from where the strip is, frame by frame; a strip at rest, or moving under about a pixel a frame, is left sharp.
{
  const shelf = $('shelf'), std = $('shelfblurstd');
  let at = shelf.scrollLeft, spun = false, watching = 0, shown = '';
  const frame = () => {
    const now = shelf.scrollLeft, dx = Math.abs(now - at), strength = UX.smooth() ? Paint.timing.blur : 0;
    at = now;
    const sigma = Math.min(40, (dx * strength) / Math.sqrt(12));
    if (sigma >= 0.35) {
      const text = `${sigma.toFixed(2)} 0`;
      if (text !== shown) std.setAttribute('stdDeviation', shown = text);
      if (!spun) { shelf.classList.add('moving'); spun = true; }
      watching = requestAnimationFrame(frame);
    } else if (spun) {
      shelf.classList.remove('moving'); spun = false; shown = '';
      watching = dx ? requestAnimationFrame(frame) : 0;
    } else watching = dx ? requestAnimationFrame(frame) : 0;
  };
  shelf.addEventListener('scroll', () => { if (!watching) watching = requestAnimationFrame(frame); }, { passive: true });
}

// ---- wheel scrolling ----
// Every scroller glides to where the wheel sends it and comes to rest on a whole row or chart, so a name is
// never left cut in half. A mouse notch moves `notch` rows (one chart on the strip); a touchpad moves as far
// as it says, then settles on the nearest row when it stops. The glide is a critically damped spring: it speeds up and
// slows down smoothly (the velocity never jumps), it looks the same at 60 and at 240 Hz, and a wheel turned again
// mid-glide carries on from the speed it has. A quick spin only moves the strip faster, through every chart on the way: nothing is skipped,
// and the faster it goes the more it is blurred (see `blurShelf`).
const wheelDistance = e => e.deltaY * (e.deltaMode ? 40 : 1);  // some browsers count lines, not pixels
const NOTCH = 30;  // one turn of a mouse wheel sends at least this much, even set to one line; a touchpad mostly less
const reduced = matchMedia('(prefers-reduced-motion: reduce)');  // the wheel glides even with Animations off; only the system's own request stops it
const GLIDE_W = 34;  // times the animation speed  // rad/s, the spring's stiffness: 95% of a distance in about 140 ms, with no corner at either end
const TRACK = 1.5;  // a touchpad's or a free-spinning wheel's small turns go this much further than they say, through the spring, never 1:1
const nearestStop = (stops, v) => {
  let lo = 0, hi = stops.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (stops[mid] < v) lo = mid + 1; else hi = mid; }
  return lo > 0 && v - stops[lo - 1] < stops[lo] - v ? lo - 1 : lo;
};
const floorStop = (stops, v) => {  // the last stop at or before v, or -1
  let lo = -1, hi = stops.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (stops[mid] <= v + 1) lo = mid; else hi = mid - 1; }
  return lo;
};
// where each item starts along the box's own scroll, less `inset` (a sticky header)
const stopsOf = (box, items, axis, inset = () => 0) => () => {
  const edge = axis === 'x' ? 'left' : 'top', base = box.getBoundingClientRect()[edge] - (axis === 'x' ? box.scrollLeft : box.scrollTop), by = inset();
  const stops = [...new Set([...items()].map(el => Math.max(0, Math.round(el.getBoundingClientRect()[edge] - base - by))))].sort((a, b) => a - b);
  if (stops[0] <= 12) stops[0] = 0;  // a little padding above the first row is still the start
  return stops;
};
// A run of quick turns of the wheel speeds a scroller up (`fast`, the strip only): from FAST.from notches in a row (each within
// FAST.gap ms of the last) every notch moves further, smoothly, up to FAST.most times a chart, and a pause of FAST.gap ends the run
// and settles on the nearest chart. It is never a jump over charts: the strip passes every one of them.
const FAST = { gap: 260, from: 1, most: 7, ease: 5 };
function scroller(box, { axis = 'y', stops, notch = 3, cache = true, onwheel, when = () => true, fast = null } = {}) {
  const prop = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  const far = () => axis === 'x' ? box.scrollWidth - box.clientWidth : box.scrollHeight - box.clientHeight;
  let goal = null, last = 0, frame = 0, rest = 0, put = 0, pos = 0, vel = 0, memo = { key: '', list: [] };
  const run0 = { n: 0, at: 0 };  // the run of turns: notches so far, and when the last came
  const list = () => {
    if (!stops) return [];
    const key = `${box.scrollWidth}:${box.scrollHeight}:${box.clientWidth}:${box.clientHeight}`;
    if (!cache || memo.key !== key) memo = { key, list: stops() };
    return memo.list;
  };
  const stop = () => { cancelAnimationFrame(frame); clearTimeout(rest); frame = 0; rest = 0; goal = null; vel = 0; };
  // The position `pos` is kept as a float, with its velocity `vel`, so the spring is exact at any refresh rate and never slams the last
  // few px; it ends when it is within half a px and slow, and yields the moment anything else moves the box.
  const run = now => {
    if (Math.abs(box[prop] - put) > 2) { stop(); return; }
    const dt = Math.min(0.05, Math.max(0.0005, (now - last) / 1000)), d = pos - goal, W = GLIDE_W * Paint.timing.speed, e = Math.exp(-W * dt), k = vel + W * d;
    pos = goal + (d + k * dt) * e;
    vel = (vel - W * k * dt) * e;
    last = now;
    if (Math.abs(pos - goal) < 0.4 && Math.abs(vel) < 12) { box[prop] = goal; stop(); return; }
    pos = Math.max(0, Math.min(far(), pos));
    box[prop] = Math.round(pos);
    put = box[prop];
    frame = requestAnimationFrame(run);
  };
  const go = to => {
    goal = Math.max(0, Math.min(far(), to));
    if (reduced.matches || Math.abs(goal - box[prop]) < 1) { cancelAnimationFrame(frame); box[prop] = goal; frame = 0; goal = null; vel = 0; return; }
    if (!frame) { pos = put = box[prop]; vel = 0; last = performance.now(); frame = requestAnimationFrame(run); }  // already gliding: carry on at the speed it has
  };
  const jump = to => { stop(); clearTimeout(rest); box[prop] = Math.max(0, Math.min(far(), to)); };  // at once, and nothing left running
  const snap = v => { const s = list(); return s.length ? s[nearestStop(s, v)] : v; };
  const wheel = e => {
    onwheel?.(e);
    if (!when() || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const by = wheelDistance(e);
    if (!by) return;
    e.preventDefault();
    clearTimeout(rest);
    const now = performance.now(), at = goal ?? box[prop], s = list(), dir = Math.sign(by);
    if (now - run0.at > FAST.gap) run0.n = 0;
    run0.at = now;
    run0.n += Math.min(1, Math.abs(by) / NOTCH);
    const quick = fast && s.length > 1 && run0.n >= FAST.from;
    if (Math.abs(by) >= NOTCH) {
      if (quick) {  // a run: the notch grows from one chart toward `most`, along a smooth curve, and ends on a chart
        const chart = (s[s.length - 1] - s[0]) / (s.length - 1), more = 1 + (FAST.most - 1) * (1 - Math.exp(-(run0.n - FAST.from) / FAST.ease));
        go(at + dir * chart * notch * more);
        rest = setTimeout(() => go(snap(goal ?? box[prop])), FAST.gap);
      } else {
        const lo = floorStop(s, at), on = lo >= 0 && Math.abs(s[lo] - at) < 2;
        const to = on ? lo + dir * notch : dir > 0 ? lo + notch : lo + 1 - notch;  // from between two rows, forward reaches the next
        go(s.length ? s[Math.max(0, Math.min(s.length - 1, to))] : at + by);
      }
    } else {
      go(at + by * TRACK);  // fed through the spring, so every small turn is smoothed into one continuous motion
      if (s.length) rest = setTimeout(() => go(snap(goal ?? box[prop])), 140);
    }
  };
  box.addEventListener('wheel', wheel, { passive: false });
  return { go, jump, stop, snap, wheel, active: () => !!frame };
}
// the chart, with the heading before it when it starts a category, is one step along the strip
const shelfScroll = scroller($('shelf'), { axis: 'x', notch: 1, onwheel: e => {
    wheeled = performance.now();
    shelfSynced = false;
    chartScrub.stop();
    if (e && Number.isFinite(e.clientX)) resting = { clientX: e.clientX, clientY: e.clientY };
  },
  fast: true,
  stops: stopsOf($('shelf'), () => [...$('tiles').querySelectorAll('.tile')].map(t => t.previousElementSibling?.tagName === 'H3' ? t.previousElementSibling : t), 'x') });
for (const id of ['lessbtn', 'morebtn']) $(id).addEventListener('wheel', shelfScroll.wheel, { passive: false });
scroller($('sheet'), { stops: () => tableRows.map((_, i) => i * (rowH || 26)) });  // the rows the table could show, made or not
const barStops = () => Array.from({ length: barLayout.count }, (_, i) => barLayout.pad + i * barLayout.step);
scroller($('bars'), { when: () => !S.vert, stops: barStops });
scroller($('bars'), { axis: 'x', notch: 4, when: () => S.vert, stops: barStops });  // standing bars: the wheel moves along them
const tabsScroll = scroller($('tabs'), { axis: 'x' });
scroller($('subbar'), { axis: 'x' });
scroller($('creators'), { cache: false, stops: stopsOf($('creators'), () => $('creators').children, 'y') });
scroller($('options'), { cache: false, stops: stopsOf($('options'), () => $('options').children, 'y') });
// a scroller fades at an end that has more
const fadeBoxes = [];
function fadeEnds(box, axis = 'y') {
  const last = ['', ''];
  const update = () => {
    const at = axis === 'x' ? box.scrollLeft : box.scrollTop, far = axis === 'x' ? box.scrollWidth - box.clientWidth : box.scrollHeight - box.clientHeight;
    [at > 2 ? '16px' : '0px', at < far - 2 ? '16px' : '0px'].forEach((v, i) => { if (v !== last[i]) box.style.setProperty(i ? '--f1' : '--f0', last[i] = v); });
  };
  box.addEventListener('scroll', update, { passive: true });
  fadeBoxes.push(update);
}
const fadeAll = () => fadeBoxes.forEach(update => update());
for (const id of ['sheet', 'creators', 'options']) fadeEnds($(id));
fadeEnds($('bars'), 'y');  // lying bars fade at an end that has more; standing ones scroll sideways and have none
for (const id of ['tabs', 'subbar']) fadeEnds($(id), 'x');
const centerOf = (box, el) => { const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(); return box.scrollLeft + r.left + r.width / 2 - (b.left + b.width / 2); };
function bring(box, els, side = 0) {  // a chart in sight (`side` px clear of each end) leaves the strip alone; one out of sight is glided to its middle
  const list = Array.isArray(els) ? els : [els];
  if (!list.length) return;
  const outer = box.getBoundingClientRect();
  if (list.some(el => { const r = el.getBoundingClientRect(); return r.left >= outer.left + side && r.right <= outer.right - side; })) return;
  shelfSynced = true;
  shelfScroll.go(centerOf(box, list[0]));
}
function reveal(box, el, side = 0) {  // scrolls only `box`, never the page, until `el` is inside it, `side` px clear
  const outer = box.getBoundingClientRect(), inner = el.getBoundingClientRect();
  box.scrollBy({ left: Math.max(0, inner.right + side - outer.right) + Math.min(0, inner.left - side - outer.left),
    top: Math.max(0, inner.bottom - outer.bottom) + Math.min(0, inner.top - outer.top) });
}

// the raised layer's height, dragged by its top edge
const showSplit = () => $('app').style.setProperty('--split', decked() ? Math.min(0.7, Math.max(0.4, 1 - (Math.max(300, innerHeight * DECK_SHARE) + 84) / innerHeight)) : Math.min(S.split, Math.max(0.3, 1 - 300 / innerHeight)));  // under standing bars: the rest of the screen
const setSplit = share => { S.split = Math.min(0.78, Math.max(0.28, share)); showSplit(); };
// The grid is one row of benchmarks. Only the All charts button raises it, so the handle resizes a raised layer and nothing more.
$('grip').addEventListener('pointerdown', e => {
  if (sheetMode() === 'strip' || decked()) return;
  e.preventDefault();
  $('grip').setPointerCapture(e.pointerId);
  let frame = 0;
  const move = at => {
    setSplit((innerHeight - at.clientY) / innerHeight);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => drawLarge());
  };
  $('grip').addEventListener('pointermove', move);
  $('grip').addEventListener('lostpointercapture', () => {
    $('grip').removeEventListener('pointermove', move);
    cancelAnimationFrame(frame);
    render();
  }, { once: true });
});
$('grip').addEventListener('dblclick', () => { if (sheetMode() !== 'strip') { ACTIONS.expand(); render(true); } });

// ---- stepping & continuous spring scrubbing through every benchmark in the grid ----
let walk = [], walkIdx = new Map();
const stepAt = () => walkIdx.get(tileKey(S.x, S.y)) ?? walk.findIndex(t => t.y === S.y);
function drawStepper(at = stepAt()) {
  const hide = walk.length < 2 ? 'hidden' : '';
  if ($('stepper').style.visibility !== hide) $('stepper').style.visibility = hide;
  setText($('steppos'), `${at < 0 ? '–' : at + 1}/${walk.length}`);
}
function stepBy(by) {
  if (walk.length < 2) return false;
  const at = stepAt(), next = walk[at < 0 ? (by > 0 ? 0 : walk.length - 1) : (at + by + walk.length) % walk.length];
  Object.assign(S, { x: wanted(next.x, next.y), y: next.y, zoom: null });
  return true;
}

// Continuous critically-damped benchmark scrubber for the large chart (.featured) and held Arrow keys:
// Never drops fast wheel events, glides continuously through EVERY integer benchmark index with smooth
// acceleration on fast spins, keeps #shelf gliding in lockstep (with linear-light motion blur and zero layout
// reads), and commits URL/history once when the scrub settles.
const chartScrub = (() => {
  let pos = 0, vel = 0, goal = 0, shownRaw = -1, shownIdx = -1, raf = 0, last = 0, rest = 0, runN = 0, runAt = 0, pushBack = true;
  const wrap = (i, n) => ((i % n) + n) % n;
  const scrubTo = rawIdx => {
    const n = walk.length;
    if (n < 2) return;
    const idx = wrap(rawIdx, n);
    shownRaw = rawIdx;
    if (idx === shownIdx) return;
    shownIdx = idx;
    const next = walk[idx];
    Object.assign(S, { x: wanted(next.x, next.y), y: next.y, zoom: null });
    onStage = waiting = `${S.x} ${S.y}`;
    clearTimeout(peekTimer);
    stopShelfChase();
    markPeek(null);
    UX.forget();
    setHidden($('tip'), true);
    drawLarge(S.x, S.y);
    markOn();
    drawStepper(idx);
    const cx = tileCenterX(idx);
    if (cx !== null) { shelfSynced = true; shelfScroll.go(cx); }
  };
  const commit = () => {
    scrubbing = false;
    shownIdx = shownRaw = -1;
    save(pushBack);
    if (sheetMode() !== 'table') { sectionInView(); drawArrows(); }
    warm();
  };
  const stop = () => {
    if (!raf && !scrubbing) return;
    cancelAnimationFrame(raf);
    clearTimeout(rest);
    raf = 0; vel = 0; shownIdx = shownRaw = -1; scrubbing = false;
  };
  const tick = now => {
    const dt = Math.min(0.05, Math.max(0.0005, (now - last) / 1000));
    const d = pos - goal, W = 28 * Paint.timing.speed, e = Math.exp(-W * dt), k = vel + W * d;
    pos = goal + (d + k * dt) * e;
    vel = (vel - W * k * dt) * e;
    last = now;
    const want = Math.round(pos);
    if (want !== shownRaw) {
      // Step strictly 1 benchmark per rendered frame -> NEVER skips a single benchmark at any fling speed!
      scrubTo(shownRaw + Math.sign(want - shownRaw));
    }
    const target = Math.round(goal);
    if (Math.abs(pos - goal) < 0.02 && Math.abs(vel) < 0.35 && shownRaw === target) {
      pos = target;
      raf = 0; vel = 0;
      commit();
      return;
    }
    raf = requestAnimationFrame(tick);
  };
  const startIfNeeded = () => {
    const n = walk.length;
    if (n < 2) return false;
    if (!raf && !scrubbing) {
      const at = stepAt();
      pos = goal = shownRaw = shownIdx = at < 0 ? 0 : at;
      vel = 0;
      pushBack = true;
      scrubbing = true;
      resting = null;
      stopShelfChase();
      ensureTileBoxes();
    }
    return true;
  };
  const wheel = e => {
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.target.closest('#bars')) return;
    const by = wheelDistance(e);
    if (!by || !startIfNeeded()) return;
    e.preventDefault();
    clearTimeout(rest);
    const now = performance.now(), dir = Math.sign(by);
    if (now - runAt > FAST.gap) runN = 0;
    runAt = now;
    runN += Math.min(1, Math.abs(by) / NOTCH);
    if (Math.abs(by) >= NOTCH) {
      // Single deliberate notch = exact +/-1 immediately; rapid spin accelerates smoothly up to 6 charts/notch
      const more = runN > 1 ? 1 + 5 * (1 - Math.exp(-(runN - 1) / FAST.ease)) : 1;
      goal += dir * more;
      if (runN <= 1.05 && Math.abs(goal - pos) <= 1.2) {
        // Zero-latency first step on a single notch!
        pos = goal = Math.round(goal);
        scrubTo(pos);
        rest = setTimeout(() => { if (!raf && scrubbing) commit(); }, 180);
        return;
      }
      rest = setTimeout(() => { goal = Math.round(goal); if (!raf && scrubbing) commit(); }, FAST.gap);
    } else {
      // Continuous touchpad / free-spin wheel delta
      goal += (by / 48) * TRACK;
      rest = setTimeout(() => { goal = Math.round(goal); if (!raf && scrubbing) commit(); }, 140);
    }
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  };
  const nudge = dir => {
    if (!startIfNeeded()) return;
    clearTimeout(rest);
    goal = Math.round(goal) + dir;
    if (!raf) {
      pos = goal;
      scrubTo(pos);
      rest = setTimeout(() => { if (!raf && scrubbing) commit(); }, 180);
    }
  };
  return { wheel, nudge, stop };
})();
document.querySelector('.featured').addEventListener('wheel', chartScrub.wheel, { passive: false });

// ---- the grid: the chosen X × Y pairs, or every benchmark of a category or a search ----
const benchmarked = new Map();
function benchmarks(tab = S.tab) {  // a category's benchmarks, or the search's when there is one; the same list for the same asking
  const words = wordsOf(S.find), key = [tab, S.find, S.splits, S.allBench].join('\u0001');
  let found_ = benchmarked.get(key);
  if (!found_) {
    const raw = scores.filter(words.length ? c => found(c, words) : c => c.tab === tab);
    const active = S.allBench || words.length ? raw : raw.filter(c => !c.legacy);
    const list = active.length ? active : raw;
    if (benchmarked.size > 200) benchmarked.clear();
    found_ = byFamily(S.splits || list.every(c => c.sub) ? list : list.filter(c => !c.sub));
    if (tab === 'Indexes' && !words.length) found_ = [...INDEXES.map(k => COL.get(k)), ...found_];
    benchmarked.set(key, found_);
  }
  return found_;
}
const button = (act, id, html, more = '') => `<button class="b" data-act="${act}" data-id="${esc(id)}"${more}>${html}</button>`;
const pressed = on => ` aria-pressed="${on}"`;

let watcher, farWatcher, scrollTab = null, scrollGoal = null, quietUntil = 0, railTab = '';  // scrollTab: the tab whose heading the row moves to, until it gets there
// the row under the tabs: what the category in view is charted against, and its families (one can be picked)
function bar(all, tab) {
  const [top, timeline] = [tab === 'top', tab === 'timeline'];
  const kin = [...Map.groupBy(all, c => c.fam)].filter(([, list]) => list.length > 1).sort((a, b) => b[1].length - a[1].length);
  const one = kin.some(([id]) => id === S.fam) ? S.fam : '';
  const board = ecis.length ? '<button class="b boxed" data-act="board" title="Every model Epoch scores, in a table sorted by ECI">ECI leaderboard</button>' : '';
  if (timeline) return { html: `<small>Each measure over release date; the line is each new record</small>${board}`, one };
  // cost is the usual horizontal metric: a switch between the two, and any other metric from its menu
  const vs = !extra.plans.length
    ? `<span>vs ${button('bx', '', esc(label(S.bx)), ' title="What each benchmark here is charted against" data-axis="bx"')}</span>`
    : `<span>vs</span>${costSwitch()}`
      + `<button class="b other" data-act="bx" data-axis="bx"${pressed(!['sub_cost', 'cost'].includes(S.bx) && !S.own)} title="Chart against another metric: time, speed, tokens, size…">${['sub_cost', 'cost'].includes(S.bx) ? 'Other' : esc(label(S.bx))}</button>`;
  const html = vs
    + button('toggle', 'own', 'own cost', pressed(S.own) + ' title="Chart each benchmark against the cost its publisher measured on it, where given; in API dollars, or on the plan when Subscription is chosen"')
    + (!top ? button('toggle', 'splits', 'sub-scores', pressed(S.splits) + ' title="Also chart the parts that some benchmarks are split into"')
      + button('toggle', 'allBench', 'all versions', pressed(S.allBench) + ' title="Also show older benchmark versions, alternate mirrors, and archived pre-2026 benchmarks"') : '')
    + (kin.length ? '<span class="sep"></span>' : '')
    + kin.map(([id, list]) => button('fam', id, `${esc(familyName.get(id))} <small>${list.length}</small>`, pressed(one === id))).join('');
  return { html, one };
}
// Subscription or API prices, for every small chart; neither is lit while a metric other than those two is chosen
function costSwitch() {
  const on = k => S.bx === k, one = (k, text, tip) =>
    `<button class="b" data-act="cost" data-id="${k}" aria-pressed="${on(k)}" title="${tip}">${text}</button>`;
  return '<span class="seg cost" role="group" aria-label="Cost the small charts are drawn against">'
    + one('sub_cost', 'Subscription', 'Cost per task on each lab\'s plan nearest the price chosen ($200 a month unless changed; Top is each lab\'s own dearest plan up to $200)')
    + one('cost', 'API', 'Cost per task at the API list prices') + '</span>';
}
const TAB_NAMES = { top: 'Top Benchmarks', timeline: 'Timeline', pairs: 'Pairs' };
const SPARSE = 3;  // a chart needs this many models with both values; fewer are listed by name instead
// Whether a chart has the models to be drawn is asked of every benchmark in the grid at each change to the filters, so
// which rows hold a value of each metric is kept as one bit per row, made once (and again when the plans change). The
// rows a chart is drawn from are a mask of the same kind, so the question is a few words ANDed together.
const presence = new Map();  // pool -> { at: row -> its bit, bits: metric -> the rows that hold it }
const presenceOf = pool => presence.get(pool) ?? presence.set(pool, { at: new Map(pool.map((r, i) => [r, i])), bits: new Map() }).get(pool);
function bitsOf(pool, k) {
  const p = presenceOf(pool);
  let bits = p.bits.get(k);
  if (!bits) {
    bits = new Uint32Array((pool.length + 31) >> 5);
    const at = reader(k);
    for (let i = 0; i < pool.length; i++) if (Number.isFinite(at(pool[i]))) bits[i >> 5] |= 1 << (i & 31);
    p.bits.set(k, bits);
  }
  return bits;
}
function maskOf(pool, entry) {  // the rows this pool's charts are drawn from, as of the last stage
  if (!entry.mask) {
    const { at } = presenceOf(pool), mask = new Uint32Array((pool.length + 31) >> 5);
    for (const r of entry.every) { const i = at.get(r); mask[i >> 5] |= 1 << (i & 31); }
    entry.mask = mask;
  }
  return entry.mask;
}
function have(pool, x, y) {  // how many rows have both values, counted only up to SPARSE
  const mx = bitsOf(pool, x), my = bitsOf(pool, y), mask = maskOf(pool, stage.get(pool));
  let n = 0;
  for (let i = 0; i < mx.length && n < SPARSE; i++) for (let w = mx[i] & my[i] & mask[i]; w && n < SPARSE; w &= w - 1) n++;
  return n;
}
// The grid depends on all of S but what only the large chart, the table or the dock's size read. While that and
// its place are as they were (stepping charts, labels, effort lines, zoom), only the highlight can have changed.
const NOT_IN_GRID = new Set(['x', 'y', 'zoom', 'labels', 'bars', 'vert', 'priceBars', 'bars3', 'topN', 'cols', 'sort', 'dir', 'view', 'expanded']);
let gridKey = '';  // cleared when the window is resized
let tileAt = new Map(), marked = [];  // `x y` -> the tiles showing that chart, and the ones now marked as the large chart's
const tileKey = (x, y) => x + '\u0001' + y;
function markOn() {
  const now = tileAt.get(tileKey(S.x, S.y)) ?? [];
  if (now.length === marked.length && now.every((el, i) => el === marked[i])) return;
  for (const el of marked) el.classList.remove('on');
  for (const el of now) el.classList.add('on');
  marked = now;
}
const madeFrom = new WeakMap();  // tile element -> the markup it was made from
const buried = new Map();  // markup -> tiles that left the row, kept for when the filters bring the chart back
let buriedCount = 0;
function setTiles(box, markup) {  // each markup is one element
  const spare = new Map();
  for (const el of box.children) {
    const html = madeFrom.get(el);
    if (!spare.has(html)) spare.set(html, []);
    spare.get(html).push(el);
  }
  const wanted = markup.map(html => spare.get(html)?.shift() ?? null);
  const kept = new Set(wanted);
  for (const el of [...box.children]) if (!kept.has(el)) {  // out first, so that what stays is not moved around them
    el.remove();
    if (buriedCount < 500 && madeFrom.has(el)) { const html = madeFrom.get(el); (buried.get(html) ?? buried.set(html, []).get(html)).push(el); buriedCount++; }
  }
  const fresh = [];
  markup.forEach((html, i) => {
    if (wanted[i]) return;
    const back = buried.get(html)?.pop();
    if (back) { buriedCount--; wanted[i] = back; const host = back.lastChild; if (host) drawn.delete(host); } else fresh.push(i);
  });
  if (fresh.length) {
    const parsed = document.createElement('template');
    parsed.innerHTML = fresh.map(i => markup[i]).join('');
    fresh.forEach((i, n) => madeFrom.set(wanted[i] = parsed.content.children[n], markup[i]));
  }
  let cursor = box.firstElementChild;  // walk the old and the new together, moving only what is out of place
  for (const el of wanted) { if (el === cursor) cursor = cursor.nextElementSibling; else box.insertBefore(el, cursor); }
}
const tabCount = new Map(tabs.map(t => [t, scores.filter(c => c.tab === t && !c.sub && !c.legacy).length + (t === 'Indexes' ? INDEXES.length : 0)]));
const tabCountAll = new Map(tabs.map(t => [t, scores.filter(c => c.tab === t && !c.sub).length + (t === 'Indexes' ? INDEXES.length : 0)]));
const railMemo = new Map();
function railOf(searching) {  // the benchmarks in view and the row under the tabs, worked out once for each place in the grid
  const key = [searching ? '' : S.tab, S.find, S.fam, S.bx, S.ebx, S.own, S.splits, S.allBench].join('\u0001');
  let rail = railMemo.get(key);
  if (!rail) {
    const special = !searching && SPECIAL.includes(S.tab), all = special ? [] : benchmarks();
    rail = { all, ...bar(all, searching ? '' : S.tab) };
    if (railMemo.size > 80) railMemo.clear();
    railMemo.set(key, rail);
  }
  return rail;
}
const tileHtml = new Map(), headMemo = new Map();  // the markup of a tile and of a heading, made once for what it shows
const headHtml = t => { const k = t.tab + '\u0001' + t.head; return headMemo.get(k) ?? headMemo.set(k, `<h3${t.tab ? ` data-tab="${esc(t.tab)}"` : ''}>${esc(t.head)}</h3>`).get(k); };
let shownTiles = [];  // the markup the tiles on the page were made from, in order
const TAB_IDS = [...SPECIAL, 'pairs', ...tabs];
let tabsAllBench = null;
function drawTabs(mode, searching) {  // made once; updates badge counts when allBench toggles
  const box = $('tabs'), counts = S.allBench ? tabCountAll : tabCount;
  if (!box.firstElementChild || tabsAllBench !== S.allBench) {
    box.innerHTML = TAB_IDS.map(t => button('tab', t, TAB_NAMES[t] ?? `${esc(t)} <small>${counts.get(t)}</small>`, pressed(false))).join('');
    tabsAllBench = S.allBench;
  }
  for (const el of box.children) setAttr(el, 'aria-pressed', mode !== 'table' && !searching && S.tab === el.dataset.id);
}
const GRID = Object.keys(DEFAULT).filter(k => !NOT_IN_GRID.has(k));
const TAB_AT = GRID.indexOf('tab');
let tilesKey = '';  // what the tiles were made from; a tab that only moves the row leaves them alone
let headings = null;  // tab -> where its heading starts along the row, measured when the row last changed
const forgetGrid = () => { gridKey = tilesKey = ''; headings = null; forgetTiles(); };
function headingAt(tab) {
  if (!headings) {
    const shelf = $('shelf'), base = shelf.getBoundingClientRect().left - shelf.scrollLeft;
    headings = new Map([...$('tiles').querySelectorAll('h3[data-tab]')].map(h => [h.dataset.tab, h.getBoundingClientRect().left - base]));
  }
  return headings.get(tab) ?? null;
}
function renderGrid() {  // true if it did anything
  const mode = sheetMode(), searching = !!S.find.trim(), pairing = !searching && S.tab === 'pairs';
  const parts = GRID.map(k => JSON.stringify(S[k])), key = parts.join('|') + mode;
  if (key === gridKey && scrollTab === null && $('shelf').dataset.mode === mode) { markOn(); return false; }
  gridKey = key;
  const lastTiles = tilesKey;
  const tileSig = parts.filter((_, i) => i !== TAB_AT).join('|') + mode + (S.fam ? S.tab : pairing ? 'pairs' : '');
  drawTabs(mode, searching);
  if (tileSig !== tilesKey) {
    tilesKey = tileSig;
    headings = null;
    buildTiles(mode, searching, pairing);
    later(() => headingAt(''));  // measured as the frame begins, so that the next tab has it already
  } else if (!pairing) put($('subbar'), railOf(searching).html);
  const shelf = $('shelf');
  if (shelf.dataset.mode !== mode) {  // raised or lowered: start where the chart on the large one can be seen
    shelf.dataset.mode = mode;
    later(() => {  // a scroll and a measurement, which are made as the frame begins, not by asking the page here
      shelf.scrollLeft = 0;
      const on = marked[0];
      if (on) reveal(shelf, on, mode === 'strip' ? 24 : 0);
    });
  }
  // Moving the row, and the rail with it, needs the page's measurements, so it is done at the start of the next frame,
  // when the page is laid out anyway, rather than asking for a layout here.
  if (scrollTab) {  // a tab moves the row to its heading, and the tab in view follows it without redrawing
    const tab = scrollTab;
    scrollTab = null;
    scrollGoal = headingAt(tab);  // where its heading is, remembered from the last time the page was measured
    if (scrollGoal !== null) {
      quietUntil = performance.now() + 2000;  // gives up after this long, if the row never gets there
      const goal = scrollGoal;
      later(() => {
        shelfSynced = true;
        if (Math.abs(goal - shelf.scrollLeft) > 1200) shelfScroll.jump(goal);  // a long way is a jump; a short one glides
        else shelfScroll.go(goal);
      });
    }
  }
  if (railTab !== S.tab) {  // the category rail brings the tab in view to its middle
    railTab = S.tab;
    later(() => {
      const on = $('tabs').querySelector('[aria-pressed="true"]');
      if (on) tabsScroll.go(centerOf($('tabs'), on));
    });
  }
  later(drawNear);
  return tileSig === lastTiles ? 'rail' : 'tiles';
}
function buildTiles(mode, searching, pairing) {
  const strip = mode === 'strip';
  let tiles, sparse = [];
  if (pairing) {  // one row: the X and Y metrics of the grid, and a single Add menu for more
    const chips = axis => S['t' + axis].map(k => `<span class="chip" data-chip="${axis} ${esc(k)}">${esc(label(k))}<button class="b" data-act="rmtile" data-axis="${axis}" data-id="${esc(k)}" aria-label="Remove ${esc(label(k))}">×</button></span>`).join('');
    put($('subbar'), `<span class="axes"><b>X</b>${chips('x')}</span><span class="sep"></span><span class="axes"><b>Y</b>${chips('y')}</span><span class="sep"></span>`
      + '<button class="b add" data-act="addmenu" aria-haspopup="menu" title="Add an X metric, a Y metric, or the pair charted above">+ Add ▾</button>');
    tiles = S.ty.flatMap(y => S.tx.map(x => {
      if (x === y) return null;
      const memo = ['pair', x, y].join('\u0001');
      return { x, y, html: tileHtml.get(memo) ?? tileHtml.set(memo, `<div class="tile" data-x="${esc(x)}" data-y="${esc(y)}" tabindex="0" role="button" aria-label="Chart large"><b>${esc(label(x))} <small>vs</small> ${esc(label(y))}</b><div class="plot"></div></div>`).get(memo) };
    }));
  } else {
    const { all, html, one } = railOf(searching);
    put($('subbar'), html);
    // every benchmark in one row: Top Benchmarks, then each category after its heading; a tab moves the row there
    const perEpoch = c => c.edi !== undefined || c.epoch;  // scores Epoch's list holds one of per model: charted over time unless you pick otherwise
    const place = (id, entries, heading) => {
      const run = [];
      for (const [fixed, y, how, name, hint] of entries) {
        if (!y) { run.push({ head: how }); continue; }
        const note = hint ?? NOTES.get(y), c = COL.get(y), own = !fixed && S.own && COL.has(y + '.$'),
          x0 = fixed || (own ? y + (S.bx === 'sub_cost' && COL.has(y + '.$s') ? '.$s' : '.$') : S.bx);
        if (x0 === y) continue;
        let x = x0, n = have(poolOf(x, y), x, y);
        if (n < SPARSE && !fixed && !own && x !== DEFAULT.bx && y !== DEFAULT.bx) {  // the chosen x is not there for this benchmark: the usual one is
          const m = have(poolOf(DEFAULT.bx, y), DEFAULT.bx, y);
          if (m >= SPARSE) { x = DEFAULT.bx; n = m; }
        }
        const aside = how ?? (id === 'top' ? (own ? 'vs own cost' : `vs ${label(x)}`)
          : c.edi !== undefined ? `ECI input, difficulty ${c.edi.toFixed(0)}`
          : `${own ? 'vs own cost · ' : ''}${c.epoch ? `vs ${label(x)} · ${source(c)}` : source(c)}`);
        if (n < SPARSE) sparse.push({ x, c, n });
        else {
          const memo = [id, x, y, own].join('\u0001');
          let html = tileHtml.get(memo);
          if (html === undefined) tileHtml.set(memo, html = `<div class="tile" data-x="${esc(x)}" data-y="${esc(y)}" tabindex="0" role="button" aria-label="Chart large"><b${note ? ` title="${esc(note)}"` : ''}>${esc(name ?? c.l.replace(/ · (ECI|cyber) input$/, ''))} <small>${esc(aside)}</small></b><div class="plot"></div></div>`);
          run.push({ x, y, html });
        }
      }
      if (heading && run.some(t => t.x)) tiles.push({ head: heading, tab: id }, ...run);
      else tiles.push(...run);
    };
    const keyed = list => list.filter(c => !one || c.fam === one).map(c => [perEpoch(c) ? S.ebx : '', c.k]);
    tiles = [];
    if (searching) place('', keyed(all), '');
    else {
      place('top', TOP, TAB_NAMES.top);
      place('timeline', TIMELINE, TAB_NAMES.timeline);
      for (const t of tabs) place(t, keyed(benchmarks(t)), TAB_NAMES[t] ?? t);
    }
  }
  walk = tiles.filter(t => t?.x);  // the charts, in the order the wheel steps through them
  walkIdx = new Map();
  walk.forEach((t, i) => { const k = tileKey(t.x, t.y); if (!walkIdx.has(k)) walkIdx.set(k, i); });
  // Raised, the grid has as many rows as fit its height and runs on sideways: it never scrolls up or down.
  // Columns fill from the top; pairs with several Y metrics keep one Y to a row instead.
  const byY = !strip && pairing && S.ty.length > 1;
  const { head, shelfW: shelfWidth, shelfH: shelfHeight } = dims;
  setVar($('app'), '--head', `${head}px`);  // so the raised grid can keep room for a row under its tabs
  const deck = decked(), wideEnough = Math.max(1, Math.floor(shelfWidth / (deck ? 230 : 290))), most = Math.max(1, Math.min(deck ? 5 : 99, Math.floor(shelfHeight / (deck ? 128 : 190))));  // under standing bars the tiles are smaller: three to five rows
  const rows = Math.min(most, byY ? S.ty.length : Math.max(1, Math.ceil(walk.length / wideEnough)));
  const wide = `${Math.floor(shelfWidth / (wideEnough > 1 ? wideEnough : 1.12))}px`;  // one to a screen leaves the next in sight
  const shown = byY ? tiles : tiles.filter(Boolean);
  const columns = [];
  let run = 0;  // charts since the last heading, which stands between its groups as a narrow column
  const lay = () => { columns.push(...Array(Math.ceil(run / rows)).fill(wide)); run = 0; };
  if (strip) columns.push(...shown.map(t => t.head ? '26px' : 'minmax(124px, 1fr)'));  // one row: every chart and heading in order
  else if (byY) columns.push(...Array(S.tx.length * Math.ceil(S.ty.length / rows)).fill(wide));
  else {
    for (const t of shown) if (t.head) { lay(); columns.push('26px'); } else run++;
    lay();
  }
  const template = columns.length ? `repeat(${strip ? 1 : rows}, minmax(0, 1fr)) / ${columns.join(' ')}` : '';
  if ($('tiles').style.gridTemplate !== template) $('tiles').style.gridTemplate = template;
  const flow = strip || byY ? '' : 'column';
  if ($('tiles').style.gridAutoFlow !== flow) $('tiles').style.gridAutoFlow = flow;
  setVar($('sparse'), '--lines', Math.max(1, Math.floor((shelfHeight - 12) / 21)));
  // A tile still wanted keeps its element, and the chart drawn in it; only the tiles that are new are made and those
  // no longer wanted go. So a change to the list (a filter that thins a category) touches a few elements, not all.
  const html = shown.map(t => t?.head ? headHtml(t) : t ? t.html : '<div></div>');
  const list = html.length || !strip ? html : ['<small class="nothing">No chart in this part of the grid; open All charts.</small>'];
  if (list.length !== shownTiles.length || list.some((h, i) => h !== shownTiles[i])) {  // the same tiles, in the same order, are left as they are
    shownTiles = list;
    setTiles($('tiles'), list);
    forgetTiles();
    tileAt = new Map();
    for (const el of $('tiles').children) if (el.dataset.x !== undefined) {
      const at = tileKey(el.dataset.x, el.dataset.y);
      if (tileAt.has(at)) tileAt.get(at).push(el); else tileAt.set(at, [el]);
    }
    marked = [...$('tiles').querySelectorAll('.tile.on')];  // what the page shows, which markOn then corrects
  }
  markOn();
  // a benchmark that too few of these models have taken is listed by name, so none goes missing
  put($('sparse'), sparse.length ? `<small>Fewer than 3 models here:</small> ${sparse.map(({ x, c, n }) =>
    `<button class="b" data-act="chart" data-x="${esc(x)}" data-y="${esc(c.k)}" title="${esc(source(c))}">${esc(c.l)} <small>${n}</small></button>`).join('')}`
    : !pairing && !tiles.length ? 'No benchmark matches.' : '');
  if (mode === 'table' || mode === 'compare') return;
  // a category can hold dozens of charts, so each is drawn as it comes near the screen
  watcher ??= new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) near.add(e.target); else near.delete(e.target);
    drawNear();
  }, { root: $('shelf'), rootMargin: '300px' });
  farWatcher ??= new IntersectionObserver(entries => { for (const e of entries) e.target.classList.toggle('far', !e.isIntersecting); }, { root: $('shelf'), rootMargin: '1600px' });
  for (const tile of $('tiles').querySelectorAll('.tile')) if (!observed.has(tile)) { observed.add(tile); watcher.observe(tile); farWatcher.observe(tile); }
}
// Those near the screen are drawn unless they already show what the key says they should. It is asked again after
// any change to the grid, since a chart that was current may not be now.
const near = new Set(), observed = new WeakSet();
function drawNear() {
  const tiles = [...near].filter(t => t.isConnected);
  if (!tiles.length) return;
  const started = performance.now(), size = [tiles[0].lastChild.clientWidth, tiles[0].lastChild.clientHeight], key = smallKey(size);
  let drew = 0;
  for (const tile of tiles) if (drawn.get(tile.lastChild)?.key !== key) {
    plot(tile.lastChild, tile.dataset.x, tile.dataset.y, false, { size, key });
    drew++;
  }
  if (drew) measure('aa:tiles', started, { near: tiles.length, drew });
}

// scrolling along the row moves the tab in view to the category it has reached, and the row under the tabs with it
function paintSection() {
  for (const el of $('tabs').children) setAttr(el, 'aria-pressed', el.dataset.id === S.tab);
  put($('subbar'), bar(SPECIAL.includes(S.tab) ? [] : benchmarks(), S.tab).html);
  railTab = S.tab;
  const on = $('tabs').querySelector('[aria-pressed="true"]');
  if (on) tabsScroll.go(centerOf($('tabs'), on));
  fadeAll();
}
let inView = 0;
$('shelf').addEventListener('scroll', () => { cancelAnimationFrame(inView); inView = requestAnimationFrame(sectionInView); }, { passive: true });
function sectionInView() {
  const shelf = $('shelf');
  if (scrollGoal !== null) {  // a tab's own scroll: the tab it chose stays until the row arrives, or gives up
    const reached = Math.abs(shelf.scrollLeft - Math.min(scrollGoal, shelf.scrollWidth - shelf.clientWidth)) < 2;
    if (!reached && performance.now() < quietUntil) return;
    scrollGoal = null;
    return;
  }
  if (S.fam || S.find.trim() || S.tab === 'pairs' || sheetMode() === 'table') return;
  const edge = shelf.getBoundingClientRect().left + 40;
  let now = null;
  for (const h of $('tiles').querySelectorAll('h3[data-tab]')) if (h.getBoundingClientRect().left <= edge) now = h.dataset.tab;
  if (now && now !== S.tab) { S.tab = now; paintSection(); save(); }
}

let fromTileClick = false;
function feature(tile) {  // keep it on the large chart, and lower the grid out of its way
  shelfScroll.stop();
  stopShelfChase();
  fromTileClick = true;
  Object.assign(S, { x: wanted(tile.dataset.x, tile.dataset.y), y: tile.dataset.y, zoom: null, expanded: decked() });  // under standing bars the grid stays up
  render(true);
}

// ---- comparing models across their effort levels ----
// Epoch scores a model once, so a comparison started on one of its charts moves to Intelligence.
const toEfforts = () => { if (!comparing() && onEpoch(S.x, S.y)) Object.assign(S, { x: DEFAULT.bx, y: 'ii' }); };
function toggleFamily(model) {
  if (models.get(model)[0].only) return false;  // a model only Epoch has comes with no effort levels
  if (Object.hasOwn(S.compare, model)) delete S.compare[model];
  else {
    toEfforts();
    const used = new Set(Object.values(S.compare)), free = SERIES.findIndex((_, slot) => !used.has(slot));
    if (free < 0) return;
    S.compare[model] = free;
  }
  S.zoom = null;
}
const several = [...models].filter(([, list]) => list.length > 1);  // models with effort levels to compare
const labs = [...Map.groupBy(several, ([, list]) => list[0].creator)];  // best lab first
const topLocalPreset = () => {
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (r.open && r.localFit && !r.old && !seen.has(r.model)) { seen.add(r.model); out.push(r.model); if (out.length >= 5) break; }
  }
  return out;
};
const PRESETS = new Map([
  ['Best of each lab', labs.slice(0, 5).map(([, theirs]) => theirs[0][0])],
  ['Top Local (fits rig)', []],
  ...labs.filter(([, theirs]) => theirs.length > 1).slice(0, 6).map(([lab, theirs]) => [lab, theirs.slice(0, 4).map(([model]) => model)]),
]);
const presetModels = name => name === 'Top Local (fits rig)' ? topLocalPreset() : (PRESETS.get(name) || []);
const TIER = { 'non-reasoning': 'off', reasoning: 'on', medium: 'med' };
const tiersOf = list => [...list].sort((a, b) => (a.effort ?? +a.reasoning) - (b.effort ?? +b.reasoning))
  .map(r => TIER[r.tier] ?? r.tier).filter(Boolean).join(' · ');
function drawCompare() {
  $('presets').innerHTML = [...PRESETS.keys()].map(name => button('preset', name, esc(name))).join('')
    + (comparing() ? button('uncompare', '', 'Clear') : '');
  const words = wordsOf($('mfind').value), full = Object.keys(S.compare).length >= SERIES.length;
  const kept = r => !S.reasoning || r.reasoning === (S.reasoning === '1');
  $('families').innerHTML = [...models].filter(([model, list]) => !list[0].only && (list.some(kept) || Object.hasOwn(S.compare, model))
    && words.every(w => `${list[0].family} ${list[0].creator}`.toLowerCase().includes(w)))
    .map(([model, list]) => {
      const on = Object.hasOwn(S.compare, model);
      const localTag = list[0].localFit ? `${show(list[0], 'local_tps')} tok/s` : tiersOf(list.filter(kept));
      return button('family', model, `<span>${markIcon(list[0])}${esc(list[0].family)}</span><small>${esc(localTag)}</small><small>${esc(show(list[0], 'ii'))}</small>`,
        pressed(on) + (full && !on ? ' disabled' : '') + ` title="${esc(list[0].creator)}${list[0].localFit ? ' · ' + list[0].localNote : ''}"`);
    }).join('') || '<small>No model matches.</small>';
  $('cnote').textContent = full ? `${SERIES.length} is the most whose colours stay apart.`
    : 'Pick models to compare side-by-side (API/Sub & Local speeds + all benchmarks). Shift-click any dot or bar to toggle.';
}
$('mfind').addEventListener('input', drawCompare);
$('mfind').addEventListener('keydown', e => { if (e.key === 'Enter') $('families').querySelector('button:enabled')?.click(); });

// ---- hiding models and labs ----
const dropCompared = which => {
  for (const model of Object.keys(S.compare)) if (which(model)) { delete S.compare[model]; S.zoom = null; }
};
function setLab(lab, on) {  // all of a lab's models, in or out
  if (labShown(lab) !== on) S.labs = flip(S.labs, lab);
  S.hidden = S.hidden.filter(model => labOf(model) !== lab);
  if (!on) dropCompared(model => labOf(model) === lab);
  if (S.labsOnly && S.labs.length === labModels.size) Object.assign(S, { labs: [], labsOnly: false });
}
function setModel(model, on) {
  const lab = labOf(model), others = labModels.get(lab).filter(m => m !== model);
  if (!on) {
    dropCompared(m => m === model);
    if (!labShown(lab)) return;
    const here = new Set(current().map(r => r.model));  // unticking the last one on this chart hides the lab
    if (others.every(m => !here.has(m) || S.hidden.includes(m))) setLab(lab, false);
    else if (!S.hidden.includes(model)) S.hidden = [...S.hidden, model];
  } else if (labShown(lab)) S.hidden = S.hidden.filter(m => m !== model);
  else {  // one model back from a hidden lab brings only that one
    setLab(lab, true);
    S.hidden = [...S.hidden, ...others];
  }
}
const soloLab = lab => Object.assign(S, { labs: [lab], labsOnly: true, hidden: S.hidden.filter(m => labOf(m) !== lab) });
const showAll = () => Object.assign(S, { labs: [], labsOnly: false, hidden: [] });

// Right-click (or hold, on a touch screen) a dot, a table row or a lab in the legend for what can be done with it.
const closeMenu = () => { if ($('menu').matches(':popover-open')) $('menu').hidePopover(); };
function openMenu(x, y, r, lab = r.creator) {
  const item = (act, id, text, more = '') => button(act, id, text, ` role="menuitem"${more}`);
  const compared = r && Object.hasOwn(S.compare, r.model);
  $('menu').innerHTML = [
    r ? `<b>${markIcon(r)}${esc(r.family)}</b>` : `<b>${swatch(lab)}${esc(lab)}</b>`,
    r && item('hide', r.model, '<span>Hide this model</span><kbd>H</kbd>', ' title="All its effort levels"'),
    labShown(lab) || comparing() ? item('hidelab', lab, `Hide all of ${esc(lab)}`) : item('showlab', lab, `Show ${esc(lab)} again`),
    !comparing() && item('only', lab, `Show only ${esc(lab)}`),
    r && item('pin', r.slug, S.pins.includes(r.slug) ? 'Unpin' : 'Pin'),
    r && !r.only && item('family', r.model, compared ? 'Stop comparing it' : 'Compare this model',
      !compared && Object.keys(S.compare).length >= SERIES.length ? ' disabled' : ''),
    r && `<a class="b" role="menuitem" href="${pageOf(r)}" target="_blank" rel="noreferrer">Open on ${r.only ? 'Epoch AI' : 'Artificial Analysis'} ↗</a>`,
    !comparing() && (S.labs.length || S.labsOnly || S.hidden.length) && item('showall', '', 'Show all models'),
  ].filter(Boolean).join('');
  drag = null;  // the press that opened the menu does not also zoom or pin
  $('zoombox').hidden = $('tip').hidden = true;
  UX.trace();
  closeMenu();
  $('menu').showPopover();
  place($('menu'), { left: x + 2, bottom: y - 2 });
}
function menuFor(event) {  // what is under the pointer: [row] or [null, lab]
  const lab = event.target.closest('#legend [data-act="creator"]')?.dataset.id;
  if (lab) return [null, lab];
  const chip = event.target.closest('#legend [data-chip]')?.dataset.chip;
  if (chip) return [models.get(chip)[0]];
  // a link keeps the browser's own menu
  const slug = !event.target.closest('a') && event.target.closest('#body tr')?.querySelector('.pin')?.dataset.id;
  if (slug) return [bySlug.get(slug)];
  const { hit } = pointAt(event);
  return hit && [hit.r];
}
document.addEventListener('contextmenu', e => {
  const found = menuFor(e);
  if (!found) return closeMenu();
  e.preventDefault();
  openMenu(e.clientX, e.clientY, ...found);
});
// not every touch browser sends contextmenu for a long press, so the large chart also times one
let holding = 0, held = null;
const letGo = () => clearTimeout(holding);
$('plot').addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch') return;
  letGo();
  held = e;
  holding = setTimeout(() => {
    const { hit } = pointAt(held);
    if (hit) openMenu(held.clientX, held.clientY, hit.r);
  }, 500);
});
$('plot').addEventListener('pointermove', e => { if (held && Math.hypot(e.clientX - held.clientX, e.clientY - held.clientY) > 10) letGo(); });
$('plot').addEventListener('pointerup', letGo);
$('plot').addEventListener('pointercancel', letGo);

function pointAt(event) {  // only the large chart and the bars have dots to point at: the small charts are for choosing a chart, so their dots do nothing
  const host = event.target.closest?.('#plot, #bars'), drawing = drawn.get(host);
  if (!drawing) return {};
  const box = host.getBoundingClientRect(), px = event.clientX - box.left, py = event.clientY - box.top;
  if (drawing.bars) {  // O(1) hit-test on WebGL2 bar canvas
    const b = Paint.barAt(host, px, py);
    Paint.hoverBar(host, b?.slug ?? null);
    const r = b ? drawing.rows.get(b.slug) : null;
    return { host, drawing, px, py, hit: r ? { r } : null };
  }
  return { host, drawing, px, py, hit: Chart.nearest(drawing.marks, px, py, 16) };
}
// Hovering shows a chart's two axes, then the figures that explain each one: what a time, a price or a
// plan cost is made of. An extra benchmark comes with the cost and time measured on its own runs.
const RELATED = Object.fromEntries(Object.entries({
  time: 'speed sub_tps local_tps local_time speed_max out_tokens ttfa ttft',
  speed: 'sub_tps local_tps speed_max p:openrouter-tps time ttfa ttft out_tokens',
  speed_max: 'speed sub_tps local_tps p:openrouter-tps ttft time',
  ttft: 'speed speed_max local_tps ttfa time', ttfa: 'speed ttft time',
  sub_tps: 'speed local_tps sub_ratio sub_turn speed_max sub_cost',
  sub_turn: 'sub_tps speed local_tps time sub_cost', sub_ratio: 'sub_tps speed local_tps sub_turn',
  local_tps: 'speed sub_tps speed_max local_q local_cost local_price local_time',
  local_cost: 'sub_cost cost local_tps local_price local_q local_time',
  local_price: 'price_out local_tps local_cost local_q',
  local_time: 'time local_tps speed out_tokens',
  out_tokens: 'cost price_out time speed local_tps',
  cost: 'sub_cost local_cost out_tokens price_in price_out price_cache',
  run_cost: 'cost out_tokens price_in price_out', price_in: 'price_out price_cache cost', price_out: 'price_in local_price out_tokens price_cache cost',
  price_cache: 'cache_off price_in price_out', cache_off: 'price_cache price_in price_out',
  blend_721: 'price_in price_out price_cache', blend_031: 'price_in price_out',
  sub_cost: 'cost local_cost sub_x sub_fee sub_tasks', sub_x: 'sub_cost cost sub_fee', sub_tasks: 'sub_fee sub_cost cost sub_x',
  sub_fee: 'sub_tasks sub_x sub_cost', sub_run: 'run_cost sub_x sub_fee',
  eci: 'eci_ci eci_sw eci_math eci_cyber flops ii sub_cost', eci_sw: 'eci eci_math eci_cyber',
  eci_math: 'eci eci_sw eci_cyber', eci_cyber: 'eci eci_sw eci_math', flops: 'eci params released',
  ctx: 'price_in lcr mlcr', lcr: 'ctx mlcr', mlcr: 'ctx lcr', params: 'openness ctx released', openness: 'params released', released: 'ctx params',
  omni: 'omni_acc omni_hall', omni_acc: 'omni omni_hall', omni_hall: 'omni omni_acc',
}).map(([k, list]) => [k, list.split(' ')]));
function related(k) {
  if (COL.get(k).edi !== undefined) return ['eci'];  // one of ECI's inputs
  if (!k.startsWith('p:')) return RELATED[k] ?? [];
  const score = k.replace(/\.(\$s?|t)$/, '');
  return [score, score + '.$', score + '.$s', score + '.t'];
}
function hoverKeys(x, y) {
  const extras = [x, y].filter(k => k !== 'released' || !onEpoch(x, y)).flatMap(related)
    .filter(k => COL.has(k) && k !== x && k !== y);
  return [...new Set([x, y, ...(extras.length ? extras : ['ii', 'cost', 'time'])])];
}

const RING = '<svg class="ring" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1.5 1.9"/></svg>';
const hostOf = url => { const t = url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, ''); return t.length <= 30 ? t : t.split('/')[0]; };
// the plan a Subscription figure is on, or the API it falls back to: its name and fee, who sells it, and where
function planBlock(r) {
  if (r.localUsed) {
    const apiRef = r._api?.cost > 0 ? ` · API ${FMT.$(r._api.cost)}/task` : '';
    return `<div class="plan"><span>Local</span><span>${esc(L.name)}</span></div><small class="sold">${esc(r.localNote.replace(/^Local · /, '') + apiRef)}</small>`;
  }
  if (!r.plan) return `<div class="plan api"><span>${RING}Priced at</span><span>API rates</span></div><small class="sold">${esc(r.planNote.startsWith('No plan near') ? r.planNote.replace(/: .*/, '') : 'No plan covers it')}: pay per token at the API list price</small>`;
  const [, by, url, owner] = sellerOf(r.plan) ?? [], lab = extra.plans[extra.plan[r.slug]]?.lab;
  return `<div class="plan"><span>Plan</span><span>${esc(r.plan)}${r.sub_fee ? ` · $${+r.sub_fee.toFixed(2)}/mo` : ''}</span></div>`
    + (by ? `<small class="sold">Sold by ${esc(by)}${owner !== lab ? ' (a reseller)' : ''}${url ? ' · ' + esc(hostOf(url)) : ''}</small>` : '');
}

let hovered = null;  // the row under the pointer, for the H key
function tooltip(event) {
  const { host, drawing, hit } = pointAt(event), tip = $('tip');
  hovered = hit?.r ?? null;
  tip.hidden = !hit;
  UX.trace(host, drawing, hit?.r, { number, mark: markOf, tier: r => r.tier && `(${r.tier})` });
  if (!hit) return;
  const r = hit.r, keys = hoverKeys(drawing.x, drawing.y).filter(k => r[k] !== undefined);
  if ((L.on || topKey() === 'speed' || hit.localTwin) && r.local_tps !== undefined && !keys.includes('local_tps')) keys.push('local_tps');
  if ((L.on || topKey() === 'speed' || hit.localTwin) && r.speed !== undefined && !keys.includes('speed')) keys.push('speed');
  const notes = new Set(keys.map(k => caveat(r, k)).filter(note => note && !note.endsWith(API_RATES) && !note.startsWith('Local · ')));  // the plan/local block already says this
  const planned = keys.some(isPlan) || (r.localUsed && keys.some(isCostCol)), rows = planned ? keys.filter((k, i) => i < 2 || k !== 'sub_fee') : keys;  // the plan's block gives its fee
  // against the dot pinned last (or the one before it, when this is it), what going to this one takes, on the chart's two axes
  const from = host.id === 'plot' && !drawing.bars ? S.pins.findLast(s => s !== r.slug) : null, base = from && drawing.every.find(v => v.slug === from);
  const [vx, vy] = [reader(drawing.x), reader(drawing.y)];
  const versus = base && [vx(base), vy(base), vx(r), vy(r)].every(Number.isFinite)
    ? `<div class="vs"><span>from ${esc(base.name)}</span><span>${esc(Chart.deltaText({ x: vx(base), y: vy(base) }, { x: vx(r), y: vy(r) }, COL.get(drawing.x), COL.get(drawing.y)))}</span></div>` : '';
  const locVsApi = r.local_tps > 0 && r.speed > 0 && (L.on || topKey() === 'speed' || hit.localTwin || drawing.x === 'speed' || drawing.y === 'speed')
    ? `<div class="vs"><span>Local vs API speed</span><span>${(r.local_tps / r.speed).toFixed(2)}× (${show(r, 'local_tps')} vs ${show(r, 'speed')})</span></div>` : '';
  const locBlock = (hit.localTwin || (L.on && r.localFit && !planned)) && r.localNote
    ? `<div class="plan"><span>Local</span><span>${esc(L.name)}</span></div><small class="sold">${esc(r.localNote.replace(/^Local · /, ''))}</small>` : '';
  const lines = rows.map((k, i) => `<div${i < 2 ? ' class="main"' : ''}><span>${esc(label(k))}</span><span>${esc(show(r, k))}</span></div>`);
  tip.innerHTML = `<b>${markIcon(r)}${esc(r.name)}${hit.localTwin ? ' · Local' : ''}</b><small>${esc(r.creator)}${r.old ? ' · retired' : ''}</small>`
    + (planned ? planBlock(r) : '')
    + locBlock
    + [...lines.slice(0, 2), versus, locVsApi, ...lines.slice(2)].join('')
    + [...notes].map(n => `<small>${esc(n)}</small>`).join('')
    + (r.costed && keys.some(k => !COL.get(k).epoch && k !== 'released') ? `<small>Cost and other AA figures: ${esc(r.costed)}</small>` : '')
    + (['plot', 'bars'].includes(host.id) && event.pointerType !== 'touch'
      ? `<small class="how">click pin · ${r.only ? '' : `shift-click ${Object.hasOwn(S.compare, r.model) ? 'stop comparing' : 'compare'} · `}right-click hide, more</small>` : '');
  const cx = event.clientX, cy = event.clientY;
  tip.style.left = Math.min(cx + 14, innerWidth - tip.offsetWidth - 6) + 'px';
  tip.style.top = (cy + 14 + tip.offsetHeight > innerHeight ? Math.max(4, cy - tip.offsetHeight - 10) : cy + 14) + 'px';
}

// Large chart: drag to zoom, click a dot to pin it, ctrl-click to open it on Artificial Analysis.
let drag = null;
$('plot').addEventListener('pointerdown', e => {
  const { px, py, drawing } = pointAt(e);
  if (e.button || !drawing) return;
  drag = { px, py, moved: false, touch: e.pointerType === 'touch' };
  if (!drag.touch) $('plot').setPointerCapture(e.pointerId);
});
$('plot').addEventListener('pointermove', e => {
  if (!drag || drag.touch) return;
  const box = $('plot').getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
  drag.moved ||= Math.abs(px - drag.px) > 6 && Math.abs(py - drag.py) > 6;
  drag.end = { px, py };
  Object.assign($('zoombox').style, { left: Math.min(px, drag.px) + 'px', top: Math.min(py, drag.py) + 'px',
    width: Math.abs(px - drag.px) + 'px', height: Math.abs(py - drag.py) + 'px' });
  $('zoombox').hidden = !drag.moved;
});
$('plot').addEventListener('pointerup', e => {
  const was = drag, drawing = drawn.get($('plot'));
  drag = null;
  $('zoombox').hidden = true;
  if (!was || !drawing.area) return;
  if (was.moved) {
    const { l, t, w, h } = drawing.area, unit = v => Math.min(1, Math.max(0, v));
    const span = (a, b, inv) => [inv(a), inv(b)].sort((m, n) => m - n);
    S.zoom = { x: span(unit((was.px - l) / w), unit((was.end.px - l) / w), drawing.sx.inv),
      y: span(unit(1 - (was.py - t) / h), unit(1 - (was.end.py - t) / h), drawing.sy.inv) };
    return render(true);
  }
  const { hit } = pointAt(e);
  if (!hit) return;
  if (e.ctrlKey || e.metaKey) return void open(pageOf(hit.r), '_blank', 'noreferrer');
  if (e.shiftKey) {
    if (toggleFamily(hit.r.model) === false) return;
    drawPanel();
    return render(true);
  }
  S.pins = flip(S.pins, hit.r.slug);
  render(true);
  if (was.touch) tooltip({ target: $('plot'), clientX: e.clientX, clientY: e.clientY });  // a tap has no hover
});
$('plot').addEventListener('pointercancel', () => { drag = null; $('zoombox').hidden = true; });
$('plot').addEventListener('dblclick', () => { if (S.zoom) { S.zoom = null; render(true); } });
// a bar acts as its dot does: click pins, shift-click compares, ctrl-click opens the model's page
$('bars').addEventListener('click', e => {
  const { hit } = pointAt(e);
  const r = hit?.r;
  if (!r) return;
  if (e.ctrlKey || e.metaKey) return void open(pageOf(r), '_blank', 'noreferrer');
  if (e.shiftKey) {
    if (toggleFamily(r.model) === false) return;
    drawPanel();
    return render(true);
  }
  S.pins = flip(S.pins, r.slug);
  render(true);
});

// a model's own page: on AA, or on Epoch for one only Epoch has
const pageOf = r => !r.only ? 'https://artificialanalysis.ai/models/' + encodeURIComponent(r.slug)
  : r.page ? 'https://epoch.ai/models/' + encodeURIComponent(r.page) : 'https://epoch.ai/eci';

// ---- table ----
// A table of hundreds of rows is made a screenful at a time: the rows near the window are real and the rest are
// space of the same height, so opening, sorting and filtering it cost a screenful, not the whole list. The width of
// each column is worked out from the text of every row at its widest, so columns stay put as the window moves.
let cellCache = new WeakMap();  // row -> its text for each column, until the plans change it
const cellText = (r, k) => {
  let cells = cellCache.get(r);
  if (!cells) cellCache.set(r, cells = new Map());
  let text = cells.get(k);
  if (text === undefined) cells.set(k, text = r[k] === undefined ? '' : show(r, k));
  return text;
};
const rowHtml = r => `<tr><td title="${esc(r.name + ' · ' + r.creator)}"><button class="pin" data-act="pin" data-id="${esc(r.slug)}" aria-pressed="${S.pins.includes(r.slug)}" aria-label="Pin ${esc(r.name)}">${markIcon(r)}</button><a href="${pageOf(r)}" target="_blank" rel="noreferrer">${esc(r.name)}</a></td>`
  + S.cols.map(k => {
    const text = cellText(r, k), why = caveat(r, k);
    return `<td class="${COL.get(k).f}"${why ? ` title="${esc(why)}"` : ''}>${text === '' ? '<small>–</small>' : esc(text)}</td>`;
  }).join('') + '</tr>';
const spacer = px => px > 0 ? `<tr class="pad" aria-hidden="true"><td colspan="${S.cols.length + 1}" style="height:${px}px"></td></tr>` : '';
let tableRows = [], tableFrom = 0, tableTo = 0, rowH = 0, headH = 0, tableHead = '', inkContext = null, boldContext = null;
const ink = new Map(), boldInk = new Map();  // text -> how wide the table's font sets it (headings are bold), measured once
const inkWidth = text => ink.get(text) ?? ink.set(text, inkContext.measureText(text).width).get(text);
const boldWidth = text => boldInk.get(text) ?? boldInk.set(text, boldContext.measureText(text).width).get(text);
const WINDOW = 30, SLACK = 8;  // rows made beyond the ones in view, and how near an edge the view may come before more are
const NAME_COLUMN = 318;  // the widest a name may be (see #tslot) and the cell's padding
function columnWidths(list) {
  if (!inkContext) {
    const style = getComputedStyle($('table'));
    inkContext = document.createElement('canvas').getContext('2d');
    inkContext.font = `${style.fontSize} ${style.fontFamily}`;
    boldContext = document.createElement('canvas').getContext('2d');
    boldContext.font = `700 ${style.fontSize} ${style.fontFamily}`;
  }
  const widest = k => {  // only the longest texts of a column can be its widest, so only those are measured
    let n = 0, w = 0;
    for (const r of list) { const t = cellText(r, k); if (t.length > n) n = t.length; }
    for (const r of list) { const t = cellText(r, k); if (t.length >= n - 3) w = Math.max(w, inkWidth(t)); }
    return w;
  };
  // a column is as wide as its heading or its widest cell needs, whichever is more, and a column that is as wide as that
  // is exactly the same wide wherever the window of rows is
  return [NAME_COLUMN, ...S.cols.map(k => Math.ceil(Math.max(boldWidth(COL.get(k).l), widest(k)) + 18))];
}
function renderTable(list) {
  const head = S.cols.join('|') + S.sort + S.dir;
  if (head !== tableHead) {
    tableHead = head;
    $('cols').replaceChildren();
    $('body').replaceChildren();
    document.querySelectorAll('#head th + th').forEach(th => th.remove());
    $('head').insertAdjacentHTML('beforeend', S.cols.map(k => {
      const c = COL.get(k), on = S.sort === k;
      return `<th draggable="true" data-col="${esc(k)}" class="${c.f}" title="${esc(c.url ?? '')}"${on ? ` aria-sort="${S.dir > 0 ? 'ascending' : 'descending'}"` : ''}>`
        + `<button class="drop" data-act="rmcol" data-id="${esc(k)}" aria-label="Remove ${esc(c.l)}">×</button>`
        + `<button class="sort" data-act="sort" data-id="${esc(k)}">${esc(c.l)}</button></th>`;
    }).join(''));
  }
  tableRows = sorted(list);
  const widths = columnWidths(tableRows), group = widths.map(w => `<col style="width:${w}px">`).join(''), total = widths.reduce((a, b) => a + b, 0) + 'px';
  if ($('cols').innerHTML !== group) $('cols').innerHTML = group;
  if ($('table').style.width !== total) $('table').style.width = total;
  tableFrom = tableTo = -1;
  drawRows(true);
}
function drawRows(force = false) {
  const sheet = $('sheet'), n = tableRows.length;
  if (!n) {
    $('body').innerHTML = `<tr><td colspan="${S.cols.length + 1}">No models match. <button class="b boxed" data-act="reset">Reset filters</button></td></tr>`;
    tableFrom = tableTo = 0;
    return;
  }
  const h = rowH || 26, top = Math.max(0, sheet.scrollTop - (headH || 27)), first = Math.floor(top / h), last = Math.ceil((top + (sheet.clientHeight || 600)) / h);
  if (!force && first >= tableFrom + (tableFrom > 0 ? SLACK : 0) && last <= tableTo - (tableTo < n ? SLACK : 0)) return;  // still inside what is made
  tableFrom = Math.max(0, first - WINDOW);
  tableTo = Math.min(n, last + WINDOW);
  $('body').innerHTML = spacer(tableFrom * h) + tableRows.slice(tableFrom, tableTo).map(rowHtml).join('') + spacer((n - tableTo) * h);
  if (!rowH) {  // the height of a row is read once, from a real one, and the spacers are made to match
    const real = $('body').querySelector('tr:not(.pad)');
    if (real) { rowH = real.getBoundingClientRect().height; headH = $('head').getBoundingClientRect().height; if (Math.abs(rowH - h) > 0.01) drawRows(true); }
  }
}
$('sheet').addEventListener('scroll', () => { if (sheetMode() === 'table') drawRows(); }, { passive: true });
let dragged = null;
$('head').addEventListener('dragstart', e => { dragged = e.target.dataset.col; });
$('head').addEventListener('dragover', e => { if (dragged && e.target.closest('th[data-col]')) e.preventDefault(); });
$('head').addEventListener('drop', e => {
  const over = e.target.closest('th[data-col]')?.dataset.col;
  if (!over || !dragged || over === dragged) return;
  e.preventDefault();
  const to = S.cols.indexOf(over);
  S.cols = S.cols.filter(k => k !== dragged);
  S.cols.splice(to, 0, dragged);
  dragged = null;
  render(true);
});

// ---- filters panel and saved views ----
// mypriors lists the labs with more than one plan; a lab with a single one gets a menu too, so it can be picked
function planMenus() {
  const priced = new Map();  // lab id -> its name and the plans its models are sold on
  for (const [slug, i] of Object.entries(extra.plan)) {
    if (!bySlug.has(slug)) continue;
    const p = extra.plans[i], lab = priced.get(p.lab) ?? { id: p.lab, name: bySlug.get(slug).creator, offers: {} };
    priced.set(p.lab, lab);
    for (const [plan, [, fee]] of Object.entries(offersOf(p))) lab.offers[plan] = fee;
  }
  return [...priced.values()].map(lab => extra.labs.find(l => l.id === lab.id)
    ?? { id: lab.id, name: lab.name, plans: Object.entries(lab.offers) }).sort((a, b) => a.name.localeCompare(b.name));
}
const unfolded = new Set();  // labs whose models are listed
const check = (kind, id, on, mixed, html) =>
  `<label class="${kind}"><input type="checkbox" data-show-${kind}="${esc(id)}"${on ? ' checked' : ''}${mixed ? ' data-mixed' : ''}>${html}</label>`;
const named = (icon, name, aside) => `${icon}<span>${esc(name)}</span><small>${esc(aside)}</small>`;
function listing() {  // what the Models list holds: the models of this chart that the other filters keep and its search matches
  const words = wordsOf($('modelfind').value), pool = current(), best = new Map();  // model -> its best row here
  for (const r of matches(true, pool)) if (!best.has(r.model)) best.set(r.model, r);
  const kept = new Set(best.keys());
  const hits = [...kept].filter(model => words.every(w => `${models.get(model)[0].family} ${labOf(model)}`.toLowerCase().includes(w)));
  return { searching: words.length > 0, kept, hits, best, score: pool === rows ? 'ii' : 'eci' };
}
function drawModels() {  // a tick means shown; a dash, that some of a lab's models are. Labs with the strongest models come first.
  const { searching, kept, hits, best, score } = listing(), wanted = new Set(hits);
  $('creators').innerHTML = [...Map.groupBy(kept, labOf)].map(([lab, theirs]) => {
    const found = theirs.filter(model => wanted.has(model));
    if (!found.length) return '';
    const on = theirs.filter(modelShown).length, open = searching || unfolded.has(lab);
    return '<div class="labrow">'
      + button('fold', lab, open ? '▾' : '▸', ` aria-expanded="${open}" aria-label="List the models of ${esc(lab)}"`)
      + check('lab', lab, on === theirs.length, on > 0 && on < theirs.length,
        named(swatch(lab), lab, on && on < theirs.length ? `${on} of ${theirs.length}` : theirs.length))
      + button('only', lab, 'only', ` title="Show only ${esc(lab)}"`) + '</div>'
      + (open ? found.map(model => {
        const r = best.get(model);
        return check('model', model, modelShown(model), false, named(markIcon(r), r.family, r[score] === undefined ? '' : show(r, score)));
      }).join('') : '');
  }).join('') || '<small>No model or lab matches.</small>';
  for (const box of $('creators').querySelectorAll('[data-mixed]')) box.indeterminate = true;
  $('showthese').textContent = searching ? 'Show these' : 'Show all';
  $('hidethese').textContent = searching ? 'Hide these' : 'Hide all';
  $('onlythese').disabled = !searching || !hits.length;
  const out = [...kept].filter(model => !modelShown(model)).length;
  $('modelsum').textContent = out ? `${kept.size - out}/${kept.size}` : kept.size;
  fadeAll();
}
function setModels(list, on, kept) {  // a whole lab at once where all of its listed models are meant
  for (const [lab, chosen] of Map.groupBy(list, labOf)) {
    if (labModels.get(lab).filter(model => kept.has(model)).length === chosen.length) setLab(lab, on);
    else for (const model of chosen) setModel(model, on);
  }
}
const hideAll = () => Object.assign(S, { labs: [], labsOnly: true, hidden: [], compare: {} });
function showTab(id) {
  for (const tab of $('ptabs').children) tab.setAttribute('aria-pressed', tab.dataset.id === id);
  for (const part of $('panel').querySelectorAll('section')) part.hidden = part.dataset.tab !== id;
}
// Enter in the search shows only what it found
$('modelfind').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (!$('onlythese').disabled) perform('onlythese', $('onlythese'));
});
// The panel's lists are drawn when it opens and kept current while it is open; closed, only its inputs follow the state.
function drawPanel() {
  $('q').value = S.q;
  $('bfind').value = S.find;
  document.querySelectorAll('[data-s]').forEach(el => el[el.type === 'checkbox' ? 'checked' : 'value'] = S[el.dataset.s]);
  if ($('compare').matches(':popover-open')) drawCompare();
  if (!$('panel').matches(':popover-open')) return;
  $('ranges').innerHTML = Object.entries(S.ranges).map(([k, pair]) => `<span>${esc(label(k))}</span>`
    + [0, 1].map(i => `<input data-range="${esc(k)}" data-side="${i}" placeholder="${i ? 'max' : 'min'}" aria-label="${esc(label(k))} ${i ? 'max' : 'min'}" value="${esc(pair[i] ?? '')}">`).join('')
    + `<button class="b" data-act="rmrange" data-id="${esc(k)}" aria-label="Remove range">×</button>`).join('');
  drawModels();
  drawLocal();
  for (const el of $('tiers').children) setAttr(el, 'aria-pressed', +el.dataset.id === S.tier);
  $('plans').innerHTML = planMenus().map(lab => {
    const standard = [...new Set(extra.plans.filter(p => p.lab === lab.id).map(p => ownPlan(p, S.tier)).filter(Boolean)
      .map(plan => plan.replace(/ \(assumed same as [^)]*\)$/, '')))];  // one plan, whether a model's rate on it is measured
    return `<label>${esc(lab.name)}<select data-plan="${esc(lab.id)}" title="${esc(S.plans[lab.id] || standard.join(', ') || 'None')}"><option value="">${esc(standard.join(', ') || (S.tier && lab.plans.some(([n]) => OWN_PLAN[lab.id]?.test(n)) ? `None near $${S.tier}: API rates` : 'None: no plan of its own'))}</option>${lab.plans.map(([plan, fee]) =>
      `<option value="${esc(plan)}"${S.plans[lab.id] === plan ? ' selected' : ''}>${esc(plan)}${fee == null ? '' : ` · $${fee}/mo`}</option>`).join('')}</select></label>`;
  }).join('');
}
function drawLocal() {
  const sel = $('locpreset');
  if (sel && !sel.options.length) sel.innerHTML = presetOptions();
  document.querySelectorAll('[data-loc]').forEach(el => {
    const k = el.dataset.loc;
    if (el.type === 'checkbox') el.checked = !!L[k];
    else if (document.activeElement !== el) el.value = L[k] ?? '';
  });
  const unified = !!GPU_BY_ID.get(L.preset)?.[5];
  document.querySelector('[data-loc="count"]').disabled = unified || L.preset === 'custom';  // a custom rig's VRAM and bandwidth are its totals
  document.querySelector('[data-loc="ram"]').disabled = unified;
  setHidden(document.querySelector('[data-loc="bits"]'), !L.prec.endsWith('bits'));
  const spec = document.querySelector('[data-loc="spec"]');
  spec.disabled = CAL.n > 0;  // a measured speed already holds it
  setAttr(spec, 'title', CAL.n > 0 ? 'Your timings already hold any speculative decoding, so this is set aside while there are any'
    : 'Speculative decoding (MTP, EAGLE, a draft model) or a faster engine: 1 when off, 1.3 to 1.8 is typical');
  setText($('locbadge'), L.on ? 'ON' : '');
  setText($('locsum'), `${localFitCount} fit · ${localPriced} priced per task`);
  setAttr($('locsum'), 'title', `${localFitCount} of ${rows.filter(r => r.open).length} open models fit ${L.name}. A price per task needs the output tokens a task takes, `
    + `which Artificial Analysis gives for ${localPriced} of them; the rest get Local $/M and tok/s.`);
  setText($('loccal'), CAL.note);
  setAttr($('loccal'), 'title', CAL.title);
  drawMeas();
}
// Filters → Local → Measured: one row per model timed, and always one to fill in.
let measModelOpts = '';
function drawMeas() {
  const box = $('locmeas');
  if (!box) return;
  measModelOpts ||= '<option value="">Pick the model you timed…</option>' + [...Map.groupBy(localModels(), m => LOCAL_GROUPS[m.group])]
    .map(([group, list]) => `<optgroup label="${group}">${list.map(({ model, r }) => `<option value="${esc(model)}">${esc(r.family)} · ${esc(FMT.b(r.params))}`
      + `${r.active > 0 && r.active < r.params ? ` A${esc(FMT.b(r.active))}` : ''}</option>`).join('')}</optgroup>`).join('');
  const qOpts = MEAS_Q.map(([v, lbl]) => `<option value="${v}">${esc(lbl)}</option>`).join('');
  const list = L.meas.length ? L.meas : [{ model: '', q: 'auto', bits: +L.bits || 4, tps: 0 }];
  put(box, list.map((_, i) => `<div class="lm-item"><div class="row2">`
    + `<select data-meas="model" data-i="${i}" aria-label="A model you timed">${measModelOpts}</select>`
    + `<button class="b" data-act="rmmeas" data-id="${i}" aria-label="Remove this timing" title="Remove">×</button></div><div class="row2">`
    + `<select data-meas="q" data-i="${i}" aria-label="Its quantization" title="The format you ran it in. Auto: whatever Precision picks for it">${qOpts}</select>`
    + `<input type="number" step="0.01" min="0.1" data-meas="bits" data-i="${i}" class="narrow" placeholder="bits" aria-label="Its bits per weight">`
    + `<input type="number" step="1" min="0" data-meas="tps" data-i="${i}" class="tps" placeholder="measured" aria-label="Its measured output tokens per second"><span class="unit">tok/s</span></div>`
    + `<small class="lm-note" data-i="${i}"></small></div>`).join('')
    + `<button class="b boxed" data-act="addmeas" title="Each model you time shows its own speed, and together they pin down this rig's speed for every other model">+ Add another model you timed</button>`);
  const seen = new Set();
  list.forEach((e, i) => {
    const field = k => box.querySelector(`[data-meas="${k}"][data-i="${i}"]`);
    for (const k of ['model', 'q', 'bits', 'tps']) {
      const el = field(k);
      if (el !== document.activeElement) el.value = k === 'tps' ? (e.tps > 0 ? e.tps : '') : e[k];
    }
    setHidden(field('bits'), e.q !== 'bits');
    const r = models.get(e.model)?.[0], dup = seen.has(e.model);
    if (e.model) seen.add(e.model);
    const pred = CAL.n > 1 ? CAL.pred.get(e.model) : 0;
    setText(box.querySelector(`.lm-note[data-i="${i}"]`), !e.model ? 'Pick a model, its format and the output tok/s you get (decode, on a short prompt)'
      : !r || !localModels().some(m => m.model === e.model) ? 'This model is no longer listed'
      : dup ? 'Already timed above: this row is set aside'
      : !(e.tps > 0) ? `Type the tok/s you measured${r.localFitTps > 0 ? `: the estimate is ~${Math.round(r.localFitTps)}` : ''}`
      : `${r.local_q ?? ''}${r.localGb > 0 ? ` · ${r.localGb.toFixed(1)} GB` : ''}${r.localRamFrac > 0 ? ` · ${Math.round(r.localRamFrac * 100)}% in RAM` : ''}`
        + (pred > 0 ? ` · the fit gives ${Math.round(pred)} tok/s (${pred >= e.tps ? '+' : '−'}${Math.abs(Math.round((pred / e.tps - 1) * 100))}%)` : ''));
  });
}

// ---- Head-to-head model comparison sheet (#cmpview) ----
const cmpEffort = new Map();  // model -> chosen slug (defaults to best reasoning variant)
let cmpShared = true, cmpCat = 'All', cmpFind = '', panelTabNext = 'models';
const closeComparePop = () => { if ($('compare').matches(':popover-open')) $('compare').hidePopover(); };
function cmpRowOf(model) {
  const list = models.get(model);
  if (!list?.length) return null;
  const pick = cmpEffort.get(model);
  return list.find(r => r.slug === pick) ?? list[0];
}
function renderCompareSheet() {
  const activeEl = document.activeElement;
  const focusKey = activeEl?.dataset?.cmptps ? { kind: 'tps', id: activeEl.dataset.cmptps, pos: activeEl.selectionStart }
    : activeEl?.id === 'cmpfind' ? { kind: 'find', pos: activeEl.selectionStart } : null;
  const chosen = Object.keys(S.compare).filter(m => models.has(m));
  const picked = chosen.map(m => ({ model: m, list: models.get(m), r: cmpRowOf(m) })).filter(x => x.r);

  // 1) Top strip: model chips with effort selector + quick chart actions
  const chips = picked.map(({ model, list, r }) => {
    const effSel = list.length > 1
      ? `<select data-cmpeffort="${esc(model)}" aria-label="Effort variant for ${esc(r.family)}">${list.map(v =>
        `<option value="${esc(v.slug)}"${v.slug === r.slug ? ' selected' : ''}>${esc(v.tier || v.name.replace(r.family, '').trim() || 'default')}</option>`).join('')}</select>` : '';
    return `<span class="cmp-chip">${markIcon(r, true)}<span>${esc(r.family)}</span>${effSel}<button class="b" data-act="family" data-id="${esc(model)}" aria-label="Remove ${esc(r.family)}">×</button></span>`;
  }).join('');
  put($('cmphead'), (chips || '<small>No models selected yet</small>')
    + '<button class="b boxed" popovertarget="compare">+ Add model</button>'
    + (picked.length ? '<button class="b" data-act="uncompare" title="Clear compared models">Clear</button>' : '')
    + '<span class="cmp-acts">'
    + (picked.length ? '<button class="b boxed" data-act="cmpbars" title="Show vertical bars with API/Sub + Local tok/s above">Bars + Tok/s</button>'
      + '<button class="b boxed" data-act="cmpdots" title="Show scatter plot vs Tokens/s with Local twins connected">Dots + Local</button>' : '')
    + '<button class="b boxed" data-act="share" title="Copy shareable link">Copy link</button>'
    + '<button class="b boxed" data-act="closecmp" title="Close comparison sheet (Esc)">Close ▾</button>'
    + '</span>');

  // 2) Local hardware quick bar
  const precOpts = [
    ['fit:Q8', 'Best fit · Q8'], ['fit:Q6', 'Best fit · Q6'], ['fit:Q5', 'Best fit · Q5'],
    ['fit:Q4', 'Best fit · Q4'], ['fit:Q3', 'Best fit · Q3'], ['fit:Q2', 'Best fit · Q2'],
    ['is:native', 'Native'], ['is:FP8', 'FP8'], ['is:NVFP4', 'NVFP4'], ['is:MXFP4', 'MXFP4'], ['is:Q4', 'Q4_K_M'],
  ];
  const hasPrec = precOpts.some(([v]) => v === L.prec);
  put($('cmprig'), `<b>Local rig</b>`
    + `<select data-loc="preset" aria-label="Local GPU preset">${presetOptions().replace(`value="${esc(L.preset)}"`, `value="${esc(L.preset)}" selected`)}</select>`
    + `<select data-loc="prec" aria-label="Local quantization">${[...precOpts, ...(hasPrec ? [] : [[L.prec, L.prec]])].map(([v, lbl]) => `<option value="${esc(v)}"${L.prec === v ? ' selected' : ''}>${esc(lbl)}</option>`).join('')}</select>`
    + `<span class="rig-meta">${L.vram} GB VRAM${L.ram > 0 ? ` · ${L.ram} GB RAM` : ' · Unified'} · ${Math.round(L.watts)}W @ ${L.cents}¢/kWh${CAL.note ? ` · ${esc(CAL.note)}` : ''}</span>`
    + `<span class="push"></span>`
    + `<button class="b boxed" data-act="cmprigedit" title="Configure VRAM, bandwidth, speculative decoding, power &amp; calibration in Filters → Local">Tune rig…</button>`);

  // 3) Body: empty picker OR full side-by-side comparison
  if (!picked.length) {
    const topLoc = topLocalPreset().map(m => models.get(m)?.[0]).filter(Boolean);
    put($('cmpbody'), `<div class="cmp-empty"><h4>Compare models side-by-side (API/Sub &amp; Local)</h4>`
      + `<small>Pick 2 or more models to compare output tokens/sec (API, Fastest API, Sub &amp; your Local hardware with per-model speed overrides), electricity vs API/Sub cost, and every shared benchmark.</small>`
      + `<div style="display:flex;flex-wrap:wrap;gap:6px">`
      + `<button class="b boxed" popovertarget="compare">+ Pick models…</button>`
      + [...PRESETS.keys()].slice(0, 4).map(name => button('preset', name, esc(name), ' class="b boxed"')).join('')
      + `</div>`
      + (topLoc.length ? `<small style="margin-top:4px">Quick-add local open-weight models that fit ${esc(L.name)}:</small><div style="display:flex;flex-wrap:wrap;gap:4px">`
        + topLoc.map(r => `<button class="b boxed" data-act="family" data-id="${esc(r.model)}">${markIcon(r)}${esc(r.family)} <small>${esc(show(r, 'local_tps'))} tok/s</small></button>`).join('')
        + `</div>` : '')
      + `</div>`);
    return;
  }

  const dark = matchMedia('(prefers-color-scheme: dark)').matches ? 1 : 0;
  // Shared scale across ALL speed modes & ALL chosen models
  let maxTps = 0;
  for (const { r } of picked) {
    for (const v of [r.speed, r.speed_max, r.sub_tps, r.local_tps]) if (Number.isFinite(v) && v > maxTps) maxTps = v;
  }
  const pct = v => maxTps > 0 && Number.isFinite(v) && v > 0 ? Math.max(1.5, Math.min(100, (v / maxTps) * 100)).toFixed(1) : '0';
  const anySubTps = picked.some(({ r }) => r.sub_tps > 0);

  // Card A: Output Speed (tok/s) — API / Sub vs Local
  const speedHtml = `<div class="cmp-card"><div class="cmp-card-head"><h4>Output Speed (tokens/sec) — API / Sub vs Local</h4>`
    + `<div class="cmp-legend"><span><i class="cmp-sw api"></i>API avg</span><span><i class="cmp-sw fast"></i>Fastest API</span>`
    + (anySubTps ? `<span><i class="cmp-sw sub"></i>Sub effective</span>` : '')
    + `<span><i class="cmp-sw loc"></i>Local (${esc(L.name)})</span></div></div><div class="spd-grid">`
    + picked.map(({ model, r }) => {
      const col = markOf(r).pair[dark];
      const sizeBits = [r.open ? 'Open' : 'Proprietary', r.params > 0 ? FMT.b(r.params) + (r.active > 0 && r.active < r.params ? ` (A${FMT.b(r.active)})` : '') : ''].filter(Boolean).join(' · ');
      const customVal = measBy.get(model)?.tps || '';
      const estNoCustom = r.localFitTps;
      const ratio = r.local_tps > 0 && r.speed > 0 ? r.local_tps / r.speed : 0;
      const ratioBadge = ratio ? `<span class="ratio${ratio < 1 ? ' slow' : ''}" title="Local speed divided by API avg speed">${ratio >= 10 ? ratio.toFixed(1) : ratio.toFixed(2)}× vs API</span>` : '';
      const fitDesc = r.localFit ? `${r.local_q}${r.localGb > 0 ? ` · ${r.localGb.toFixed(1)} GB` : ''}${r.localRamFrac > 0 ? ` · ${Math.round(r.localRamFrac * 100)}% RAM` : ''}`
        : r.open ? 'Does not fit rig' : 'Proprietary (API only)';
      const apiRow = `<div class="spd-row"><span class="spd-lbl">API avg</span><div class="spd-track"><div class="spd-fill api" style="--mc:${col};width:${pct(r.speed)}%"></div></div>`
        + `<div class="spd-val"><strong>${r.speed > 0 ? esc(show(r, 'speed')) + ' tok/s' : '–'}</strong><small>${esc(r.speedNote || 'AA / OR')}</small></div></div>`;
      const fastRow = r.speed_max > 0 && (!r.speed || r.speed_max > r.speed * 1.03)
        ? `<div class="spd-row"><span class="spd-lbl">Fastest API</span><div class="spd-track"><div class="spd-fill fast" style="--mc:${col};width:${pct(r.speed_max)}%"></div></div>`
        + `<div class="spd-val"><strong>${esc(show(r, 'speed_max'))} tok/s</strong><small>${esc(r.fastHost || 'Fastest host')}</small></div></div>` : '';
      const subRow = r.sub_tps > 0
        ? `<div class="spd-row"><span class="spd-lbl">Sub effective</span><div class="spd-track"><div class="spd-fill sub" style="width:${pct(r.sub_tps)}%"></div></div>`
        + `<div class="spd-val"><strong>${esc(show(r, 'sub_tps'))} tok/s</strong><small>${esc(r.subSpeedNote?.split(':')[0] || 'Sub plan')}</small></div></div>`
        : anySubTps ? `<div class="spd-row"><span class="spd-lbl">Sub effective</span><div class="spd-track"></div><div class="spd-val"><small>No sub telemetry (API speed)</small></div></div>` : '';
      const locRow = `<div class="spd-row"><span class="spd-lbl" style="color:var(--accent);font-weight:600">Local</span>`
        + `<div class="spd-track">${r.local_tps > 0 ? `<div class="spd-fill loc" style="width:${pct(r.local_tps)}%"></div>` : ''}</div>`
        + `<div class="spd-val"><strong style="color:${r.local_tps > 0 ? 'var(--accent)' : 'var(--dim)'}">${r.local_tps > 0 ? esc(show(r, 'local_tps')) + ' tok/s' : '–'}</strong>${ratioBadge}`
        + (r.open && r.params > 0 ? `<span class="spd-edit"><input type="number" step="1" min="0" data-cmptps="${esc(model)}" class="${customVal ? 'has-val' : ''}" value="${esc(customVal)}" placeholder="${estNoCustom > 0 ? '~' + Math.round(estNoCustom) : 'my tok/s'}" title="Enter your actual measured local tok/s for ${esc(r.family)} (unclamped)">${customVal ? `<button class="b" data-act="clearcustomtps" data-id="${esc(model)}" title="Revert to rig estimate">↺</button>` : ''}</span>` : '')
        + `</div></div>`;
      return `<div class="spd-model"><div class="spd-mhead">${markIcon(r)}<span>${esc(r.name)}</span><small>${esc(r.creator)}${sizeBits ? ' · ' + esc(sizeBits) : ''} · ${esc(fitDesc)}</small></div>`
        + apiRow + fastRow + subRow + locRow + `</div>`;
    }).join('') + `</div></div>`;

  // Card B: Cost, Latency & Hardware Specs
  const specRows = [
    ['API speed (tok/s)', r => r.speed, r => show(r, 'speed'), false],
    ['Fastest API (tok/s)', r => r.speed_max, r => r.speed_max > 0 ? `${show(r, 'speed_max')}${r.fastHost ? ` · ${r.fastHost}` : ''}` : '–', false],
    ['Sub effective (tok/s)', r => r.sub_tps, r => r.sub_tps > 0 ? show(r, 'sub_tps') : '–', false],
    ['Local speed (tok/s)', r => r.local_tps, r => r.local_tps > 0 ? `${show(r, 'local_tps')}${r.localMeasured ? ' (measured)' : ''}` : '–', false],
    ['Local ÷ API speed', r => (r.local_tps > 0 && r.speed > 0 ? r.local_tps / r.speed : undefined), r => (r.local_tps > 0 && r.speed > 0 ? `${(r.local_tps / r.speed).toFixed(2)}×` : '–'), false],
    ['Sub $/task', r => r.sub_cost, r => r.sub_cost !== undefined ? `${show(r, 'sub_cost')}${r.plan ? ` · ${r.plan}` : ' · API'}` : '–', true],
    ['API $/task', r => r._api?.cost ?? r.cost, r => (r._api?.cost ?? r.cost) !== undefined ? FMT.$(r._api?.cost ?? r.cost) : '–', true],
    ['API $/M (in / out)', r => r._api?.price_out ?? r.price_out, r => (r.price_in !== undefined || (r._api?.price_out ?? r.price_out) !== undefined) ? `${r.price_in !== undefined ? FMT.$(r.price_in) : '–'} / ${(r._api?.price_out ?? r.price_out) !== undefined ? FMT.$(r._api?.price_out ?? r.price_out) : '–'}` : '–', true],
    ['Local $/M (electricity)', r => r.local_price, r => r.local_price !== undefined ? `${show(r, 'local_price')}${(r._api?.price_out > 0 && r.local_price > 0) ? ` (${Math.round(r._api.price_out / r.local_price)}× less)` : ''}` : '–', true],
    ['Local $/task (electricity)', r => r.local_cost, r => r.local_cost !== undefined ? show(r, 'local_cost') : '–', true],
    ['First token (TTFT)', r => r.ttft, r => show(r, 'ttft'), true],
    ['Weights & params', () => undefined, r => `${r.open ? 'Open' : 'Proprietary'}${r.params > 0 ? ` · ${FMT.b(r.params)}` : ''}${r.active > 0 && r.active < r.params ? ` (A${FMT.b(r.active)})` : ''}`, false],
    ['Context window', r => r.ctx, r => show(r, 'ctx'), false],
    ['Local fit on rig', () => undefined, r => r.localFit ? `${r.local_q}${r.localGb > 0 ? ` · ${r.localGb.toFixed(1)} GB` : ''}${r.localRamFrac > 0 ? ` · ${Math.round(r.localRamFrac * 100)}% RAM` : ''}` : r.open ? 'Too large' : 'API only', false],
    ['Released', () => undefined, r => r.released || '–', false],
  ];
  const specHtml = `<div class="cmp-card"><div class="cmp-card-head"><h4>Cost, Speed &amp; Hardware Specs</h4></div><div class="cmp-tbl-wrap"><table class="cmp-tbl"><thead><tr><th>Metric</th>`
    + picked.map(({ r }) => `<th>${markIcon(r)}${esc(r.family)}</th>`).join('')
    + `</tr></thead><tbody>`
    + specRows.map(([lbl, numFn, txtFn, low]) => {
      const nums = picked.map(({ r }) => numFn(r));
      const valid = nums.filter(Number.isFinite);
      const best = valid.length >= 2 ? (low ? Math.min(...valid) : Math.max(...valid)) : null;
      return `<tr><td>${esc(lbl)}</td>` + picked.map(({ r }, i) => {
        const win = best !== null && Number.isFinite(nums[i]) && Math.abs(nums[i] - best) < 1e-9 && valid.some(v => Math.abs(v - best) >= 1e-9);
        return `<td${win ? ' class="win"' : ''}>${esc(txtFn(r))}</td>`;
      }).join('') + `</tr>`;
    }).join('') + `</tbody></table></div></div>`;

  // Card C: Benchmarks Head-to-Head Matrix
  const benchCols = scores.filter(c => !c.sub);
  const scoredBenches = benchCols.map(c => {
    const vals = picked.map(({ r }) => r[c.k]);
    const have = vals.filter(Number.isFinite).length;
    return { c, vals, have };
  }).filter(b => b.have > 0);
  const sharedBenches = scoredBenches.filter(b => b.have === picked.length);
  // Win counts across shared benchmarks (when >= 2 models)
  const wins = picked.map(() => 0);
  let ties = 0;
  if (picked.length >= 2) {
    for (const b of sharedBenches) {
      const best = b.c.low ? Math.min(...b.vals) : Math.max(...b.vals);
      const winners = b.vals.map((v, i) => Math.abs(v - best) < 1e-9 ? i : -1).filter(i => i >= 0);
      if (winners.length === 1) wins[winners[0]]++; else ties++;
    }
  }
  const useShared = cmpShared && picked.length >= 2;
  const poolB = useShared ? sharedBenches : scoredBenches;
  const catsPresent = ['All', ...tabs.filter(t => poolB.some(b => b.c.tab === t))];
  if (!catsPresent.includes(cmpCat)) cmpCat = 'All';
  const words = wordsOf(cmpFind);
  const shownB = poolB.filter(b => (cmpCat === 'All' || b.c.tab === cmpCat)
    && (!words.length || words.every(w => `${b.c.l} ${b.c.tab} ${source(b.c)}`.toLowerCase().includes(w))));
  // Put top/featured benchmarks first
  const topSet = new Set(MEASURES);
  shownB.sort((a, b) => (topSet.has(b.c.k) - topSet.has(a.c.k)) || (b.have - a.have) || a.c.l.localeCompare(b.c.l));

  const winSummary = picked.length >= 2
    ? `<div class="cmp-wins">${picked.map(({ r }, i) => `<span>${markIcon(r)}<strong>${esc(r.family)}</strong> leads <strong>${wins[i]}</strong></span>`).join(' · ')}${ties ? ` · <span>${ties} tie${ties === 1 ? '' : 's'}</span>` : ''} <small>(${sharedBenches.length} shared)</small></div>`
    : `<small>${scoredBenches.length} benchmarks scored</small>`;

  const benchHtml = `<div class="cmp-card"><div class="cmp-card-head"><h4>Benchmarks Head-to-Head</h4>${winSummary}</div>`
    + `<div class="cmp-filters">`
    + (picked.length >= 2 ? `<label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" data-act="cmpshared"${useShared ? ' checked' : ''}> Shared only (${sharedBenches.length})</label>` : '')
    + `<input id="cmpfind" type="search" value="${esc(cmpFind)}" placeholder="Filter benchmarks…" aria-label="Filter benchmarks">`
    + `<div class="cmp-cats">${catsPresent.map(t => `<button class="b" data-act="cmpcat" data-id="${esc(t)}" aria-pressed="${cmpCat === t}">${esc(t)}</button>`).join('')}</div>`
    + `</div>`
    + (shownB.length
      ? `<div class="cmp-tbl-wrap"><table class="cmp-tbl"><thead><tr><th>Benchmark <small>(click to chart)</small></th>`
        + picked.map(({ r }) => `<th>${markIcon(r)}${esc(r.family)}</th>`).join('')
        + (picked.length === 2 ? '<th>Δ (1st − 2nd)</th>' : '')
        + `</tr></thead><tbody>`
        + shownB.map(({ c, vals }) => {
          const valid = vals.filter(Number.isFinite);
          const best = valid.length >= 2 ? (c.low ? Math.min(...valid) : Math.max(...valid)) : null;
          const hi = valid.length ? Math.max(...valid, c.f === '%' ? 1 : 0) : 1;
          const lo = valid.length ? Math.min(0, ...valid) : 0;
          const span = hi - lo || 1;
          const cells = picked.map(({ r }, i) => {
            const v = vals[i];
            if (!Number.isFinite(v)) return '<td><small>–</small></td>';
            const win = best !== null && Math.abs(v - best) < 1e-9 && valid.some(x => Math.abs(x - best) >= 1e-9);
            const barP = Math.max(2, Math.min(100, ((v - lo) / span) * 100)).toFixed(0);
            const col = markOf(r).pair[dark];
            return `<td${win ? ' class="win"' : ''}>${esc(show(r, c.k))}<span class="cmp-mbar"><span style="width:${barP}%;--mc:${col}"></span></span></td>`;
          }).join('');
          let deltaCell = '';
          if (picked.length === 2) {
            if (Number.isFinite(vals[0]) && Number.isFinite(vals[1])) {
              const d = vals[0] - vals[1], good = c.low ? d < 0 : d > 0;
              const txt = Math.abs(d) < 1e-9 ? '0'
                : (d > 0 ? '+' : '−') + (c.f === '%' ? (Math.abs(d) * 100).toFixed(1) + ' pts' : FMT[c.f](Math.abs(d)));
              deltaCell = `<td class="delta${Math.abs(d) < 1e-9 ? '' : good ? ' pos' : ' neg'}">${esc(txt)}</td>`;
            } else deltaCell = '<td class="delta">–</td>';
          }
          return `<tr><td><button class="bname" data-act="cmpbench" data-id="${esc(c.k)}" title="Chart ${esc(c.l)} above">${esc(c.l)}</button></td>${cells}${deltaCell}</tr>`;
        }).join('') + `</tbody></table></div>`
      : `<small>${useShared ? 'No shared benchmarks match. Uncheck "Shared only" to view all benchmarks.' : 'No benchmark matches.'}</small>`)
    + `</div>`;

  put($('cmpbody'), `<div class="cmp-top">${speedHtml}${specHtml}</div>${benchHtml}`);

  if (focusKey) {
    const el = focusKey.kind === 'tps' ? $('cmpbody').querySelector(`input[data-cmptps="${CSS.escape(focusKey.id)}"]`) : $('cmpfind');
    if (el) {
      el.focus();
      try { if (focusKey.pos != null) el.setSelectionRange(focusKey.pos, focusKey.pos); } catch {}
    }
  }
}
function drawViews(note = '') {
  const names = Object.keys(store.get('aa-views') ?? {});
  $('saved').innerHTML = names.map(n => `<div><button class="b" data-act="loadview" data-id="${esc(n)}">${esc(n)}</button><button class="b" data-act="rmview" data-id="${esc(n)}" aria-label="Delete ${esc(n)}">×</button></div>`).join('')
    || '<small>Name the current charts, grid, filters, columns and plans to get them back.</small>';
  $('note').textContent = note;
}
$('saveform').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('viewname').value.trim();
  if (!name) return;
  store.set('aa-views', { ...store.get('aa-views'), [name]: changes() });
  $('viewname').value = '';
  drawViews();
});

function downloadCsv() {
  const keys = S.cols.filter(k => k !== 'creator');
  const quote = v => {
    let s = String(v ?? '');
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;  // keep spreadsheets from running a name as a formula
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const value = (r, k) => typeof r[k] === 'number' ? +(r[k] * (COL.get(k).f === '%' ? 100 : 1)).toPrecision(6) : r[k];
  const noted = keys.some(isPlan);
  const lines = [['Model', 'Creator', ...keys.map(k => label(k) + (COL.get(k).f === '%' ? ' (%)' : '')), ...(noted ? ['Plan share note'] : [])],
    ...sorted(visible()).map(r => [r.name, r.creator, ...keys.map(k => value(r, k)), ...(noted ? [r.planNote] : [])])];
  const link = Object.assign(document.createElement('a'), { download: 'aa-models.csv',
    href: URL.createObjectURL(new Blob([lines.map(line => line.map(quote).join(',')).join('\r\n')], { type: 'text/csv' })) });
  link.click();
  URL.revokeObjectURL(link.href);
}

// ---- metric picker: one searchable list used by the axes, the grid, the columns and the ranges ----
const expanded = new Set();  // one section open at first, so that every category's name is in view
let picking = null;
function pickMetric(anchor, done, { current, withText, suggest = [] } = {}) {
  const lists = new Map([rows, ecis].map(pool => [pool, tally(visible(false, pool))]));
  const count = new Map([...COL.keys()].map(k => [k, lists.get(poolOf(k)).get(k) ?? 0]));
  const recent = [store.get('aa-recent')].flat().filter(k => COL.has(k) && (withText || plottable(k)));
  picking = { done, current, withText, count, suggest: suggest.filter(k => COL.has(k)), recent };
  expanded.clear();
  expanded.add(COL.has(current) ? section(COL.get(current)) : 'Overview').add('Suggested').add('Recent');
  (anchor.closest('[popover]') ?? document.body).append($('picker'));  // nested, so the filters panel stays open
  const at = anchor.getBoundingClientRect();
  $('picker').showPopover();
  place($('picker'), at);
  $('find').value = '';
  drawPicker();
  $('find').focus();
}
function drawPicker() {
  const words = wordsOf($('find').value), groups = new Map();
  for (const [name, keys] of [['Suggested', picking.suggest], ['Recent', picking.recent]])
    if (!words.length && keys.length) groups.set(name, keys.map(k => COL.get(k)));
  for (const c of listed) {
    if (c.f === 't' && !picking.withText) continue;
    if (words.length ? !found(c, words) : c.sub) continue;
    (groups.get(section(c)) ?? groups.set(section(c), []).get(section(c))).push(c);
  }
  const order = g => g === 'Suggested' ? -1 : g === 'Recent' ? 0 : rank(g);
  $('options').innerHTML = [...groups].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0])).map(([g, list]) => {
    const isOpen = words.length || expanded.has(g);
    return `<button class="group" data-group="${esc(g)}" aria-expanded="${!!isOpen}"><span>${isOpen ? '▾' : '▸'} ${esc(g)}</span><small>${list.length}</small></button>`
      + (isOpen ? list.map(c => `<button class="opt${c.k === picking.current ? ' current' : ''}${picking.count.get(c.k) ? '' : ' none'}" data-key="${esc(c.k)}"><span>${esc(c.l)}</span><small>${esc(source(c))} ${picking.count.get(c.k)}</small></button>`).join('') : '');
  }).join('') || '<p>No metric matches.</p>';
  if (words.length) $('options').querySelector('.opt')?.classList.add('active');
  fadeAll();
}
function closePicker() { if ($('picker').matches(':popover-open')) $('picker').hidePopover(); }
$('find').addEventListener('input', drawPicker);
$('picker').addEventListener('click', ({ target }) => {
  const button = target.closest('button');
  if (!button) return;
  if (button.dataset.group) {
    if (!expanded.delete(button.dataset.group)) expanded.add(button.dataset.group);
    return drawPicker();
  }
  closePicker();
  store.set('aa-recent', [button.dataset.key, ...picking.recent.filter(k => k !== button.dataset.key)].slice(0, 5));
  picking.done(button.dataset.key);
  drawPanel();
  render(true);
});
$('picker').addEventListener('keydown', e => {
  const options = [...$('options').querySelectorAll('.opt')], at = options.findIndex(o => o.classList.contains('active'));
  if (e.key === 'Escape') { e.preventDefault(); closePicker(); }
  else if (e.key === 'Enter' && at >= 0 && e.target.id === 'find') { e.preventDefault(); options[at].click(); }
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
    e.preventDefault();
    options[at]?.classList.remove('active');
    const next = options[(at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + options.length) % options.length];
    next.classList.add('active');
    next.scrollIntoView({ block: 'nearest' });
  }
});

function place(el, at) {  // popovers open under the button that asked for them
  const top = Math.max(8, Math.min(at.bottom + 4, innerHeight - el.offsetHeight - 8));
  Object.assign(el.style, { left: Math.max(8, Math.min(at.left, innerWidth - el.offsetWidth - 8)) + 'px', top: top + 'px', maxHeight: `calc(100dvh - ${top + 8}px)` });
}
for (const [id, opener] of [['panel', 'filters'], ['views', 'viewmenu'], ['compare', 'topcompare'], ['help', 'viewmenu'], ['viewpop', 'viewmenu'], ['morepop', 'morebtn']]) $(id).addEventListener('toggle', e => {
  if (e.newState !== 'open') return closePicker();
  if (id === 'views') drawViews();
  if (id === 'panel') { showTab(panelTabNext); panelTabNext = 'models'; $('modelfind').value = ''; drawPanel(); }
  if (id === 'compare') { $('viewmenu').classList.remove('fresh'); store.set('aa-met-compare', true); }
  if (id === 'compare') { $('mfind').value = ''; drawCompare(); }
  place($(id), $(opener).getBoundingClientRect());
  const search = { compare: 'mfind', panel: 'modelfind' }[id];
  if (search && $(search).offsetParent && matchMedia('(hover: hover)').matches) $(search).focus();
});
$('localbtn')?.addEventListener('contextmenu', e => {
  e.preventDefault();
  panelTabNext = 'local';
  $('panel').showPopover();
});

// ---- actions ----
const flip = (list, item) => list.includes(item) ? list.filter(v => v !== item) : [...list, item];
// The usual horizontal metrics come first in its list, after the charted benchmark's own cost and time.
const QUICK_X = [...extra.plans.length ? ['sub_cost'] : [], 'cost', 'local_cost', 'time', 'out_tokens', 'speed', 'sub_tps', 'local_tps', 'speed_max', 'released', ...ecis.length ? ['eci'] : []];
// the horizontal metric picked on the large chart is also what the grid charts against (`bx`): a tile's chart, the wheel's flip and a click on a tile all use it,
// and they put the old one back. A benchmark's own run cost or time (`ownRun`) is per chart, so it is not.
const axisAction = a => el => pickMetric(el, k => { S[a] = k; if (a === 'x' && !ownRun.test(k)) { S.bx = k; S.own = false; } S.zoom = null; },
  { current: S[a], suggest: a === 'x' ? [S.y + '.$', S.y + '.$s', S.y + '.t', ...QUICK_X].filter(k => k !== S.y) : [] });
let addAnchor = null;  // the Add button, which the metric picker opens under after its menu has gone
function openAdd(el) {
  addAnchor = el;
  const item = (act, text, more = '') => button(act, '', text, ` role="menuitem"${more}`);
  $('menu').innerHTML = '<b>Add to the grid</b>' + item('addtile', 'An X metric', ' data-axis="x"') + item('addtile', 'A Y metric', ' data-axis="y"')
    + item('pairtile', 'The pair charted above', ' title="Add the pair charted above to the grid"');
  closeMenu();
  $('menu').showPopover();
  place($('menu'), el.getBoundingClientRect());
}
function setMotion(smooth, say) {  // a preference of this browser, not part of a view
  UX.setMotion(smooth);
  $('motionbtn').setAttribute('aria-pressed', smooth);
  if (say) { store.set('aa-anim', smooth); UX.toast(smooth ? 'Animations on' : 'Animations off: changes are instant, scrolling still glides'); }
}
const BLUR_MAX = 4;  // View → Motion blur: from 0 (every frame sharp) to 4×; 1× is what a very fast display shows an eye that stays still, more is a longer, denser trail
function setBlur(strength, say) {  // also a preference of this browser
  strength = Math.round(Math.min(BLUR_MAX, Math.max(0, Number.isFinite(strength) ? strength : 1)) * 100) / 100;
  Paint.timing.blur = strength;
  const range = $('blurrange');
  if (+range.value !== strength) range.value = strength;
  if (document.activeElement !== $('blurnum')) $('blurnum').value = strength;
  $('blurreset').disabled = strength === 1;
  range.setAttribute('aria-valuetext', strength ? `${strength} times` : 'Off');
  if (say) store.set('aa-blur', strength);
}
// View → Animation speed: 0.1× to 10×, on a logarithmic slider so 0.5× and 2× sit equally far from 1×. Every duration follows it: the
// springs and fades in Paint (timing.speed), the page's own transitions (--speed in CSS), the scroll glide and the toasts.
const SPEED = { min: 0.1, max: 10, base: 2 };  // the speed shown is a multiple of `base`: 1× is the pace that suits best, 2 times what the springs and durations were first tuned at
function setSpeed(speed, say) {
  speed = Number.isFinite(speed) ? Math.min(SPEED.max, Math.max(SPEED.min, speed)) : 1;
  speed = Math.round(speed * (speed < 1 ? 100 : 10)) / (speed < 1 ? 100 : 10);
  Paint.timing.speed = speed * SPEED.base; Paint.timing.shown = speed;
  document.documentElement.style.setProperty('--speed', speed * SPEED.base);
  const range = $('speedrange'), at = Math.log10(speed);
  if (Math.abs(+range.value - at) > 0.006) range.value = at;
  if (document.activeElement !== $('speednum')) $('speednum').value = speed;
  $('speedreset').disabled = speed === 1;
  range.setAttribute('aria-valuetext', `${speed} times`);
  if (say) store.set('aa-speed3', speed);
}
const DIALS = { blur: [setBlur, 'blurrange', 'blurnum', 'blurreset'], speed: [setSpeed, 'speedrange', 'speednum', 'speedreset'] };
for (const [set, range, num, reset] of Object.values(DIALS)) {
  $(num).addEventListener('change', e => set(+e.target.value, true) || (e.target.value = Paint.timing[set === setBlur ? 'blur' : 'shown']));
  $(reset).addEventListener('click', () => set(1, true));
  $(range).addEventListener('dblclick', () => set(1, true));
}
// Browser-side live OpenRouter hourly speeds (CORS: *, zero API key, 20 min sessionStorage cache)
const LIVE_TTL = 20 * 60e3, OR_STATS = 'https://openrouter.ai/api/frontend/v1/stats';
const ghHost = location.hostname.match(/^([^.]+)\.github\.io$/i);
const LIVE_RAW = `https://raw.githubusercontent.com/${ghHost ? `${ghHost[1]}/${location.pathname.split('/')[1] || 'benchhub'}` : 'Lec312/benchhub'}/data-live`;
let liveAbort = null;
function loadLiveCache() {
  try {
    const raw = JSON.parse(sessionStorage.getItem('aa-or-live-v1') || '{}'), now = Date.now();
    for (const [k, v] of Object.entries(raw)) if (v && now - v.at < LIVE_TTL) liveOr.set(k, v);
  } catch {}
}
function saveLiveCache() {
  try { sessionStorage.setItem('aa-or-live-v1', JSON.stringify(Object.fromEntries(liveOr))); } catch {}
}
function latestOrValues(pts) {
  for (let i = pts.length - 1; i >= 0; i--) {
    const vals = Object.values(pts[i]?.y || {}).filter(v => typeof v === 'number' && v > 0);
    if (vals.length) {
      vals.sort((a, b) => a - b);
      return { med: vals[vals.length >> 1], max: vals[vals.length - 1] };
    }
  }
  return null;
}
function syncLiveUi(note) {
  for (const el of document.querySelectorAll('#livespeedrow [data-act="livespeed"]')) {
    setAttr(el, 'aria-pressed', (el.dataset.id === 'live') === liveSpeedOn);
  }
  for (const el of document.querySelectorAll('[data-act="speedtier"]')) {
    setAttr(el, 'aria-pressed', el.dataset.id === speedTier);
  }
  setText($('livespeedstat'), note ?? (liveSpeedOn ? (liveOr.size ? `· ${liveOr.size} live` : '· live') : ''));
}
function setSpeedTier(tier, say) {
  speedTier = ['std', 'fast', 'ultrafast'].includes(tier) ? tier : 'std';
  if (say) store.set('aa-speed-tier', speedTier);
  applyPlans();
  render();
  syncLiveUi();
  if (say) UX.toast(speedTier === 'std' ? 'Speed tier: Standard' : `Speed tier: ${speedTier === 'ultrafast' ? 'Ultrafast' : 'Fast'} (updated eligible speeds & costs)`);
}
async function refreshLiveSpeeds() {
  if (!liveSpeedOn) return;
  if (liveAbort) liveAbort.abort();
  const ac = liveAbort = new AbortController(), now = Date.now();
  const vis = stage.get(current())?.list ?? rows;
  const todo = [...new Set(vis.map(r => speeds.rows[r.slug]?.orId).filter(id => id && (!(liveOr.get(id)?.at > now - LIVE_TTL))))];
  if (!todo.length) { syncLiveUi(); return; }
  syncLiveUi(`· updating ${todo.length}…`);
  let done = 0, idx = 0, dirty = 0;
  const pull = async id => {
    const q = `perfWorkload=text_generation&permaslug=${encodeURIComponent(id)}&timeRange=3d&variant=standard`;
    const fetchPts = m => fetch(`${OR_STATS}/${m}?${q}`, { signal: ac.signal }).then(r => r.ok ? r.json() : null).then(j => j?.data || []).catch(() => []);
    const [tp, lt] = await Promise.all([fetchPts('throughput-comparison'), fetchPts('latency-comparison')]);
    if (ac.signal.aborted) return;
    const t = latestOrValues(tp), l = latestOrValues(lt);
    if (t || l) {
      liveOr.set(id, {
        ...(t ? { or: Math.round(t.med * 10) / 10, orMax: Math.round(t.max * 10) / 10 } : {}),
        ...(l ? { orLat: Math.round(l.med / 10) / 100 } : {}),
        at: Date.now(),
      });
      dirty++;
    }
    done++;
    if (dirty && (dirty >= 12 || done === todo.length)) {
      dirty = 0;
      saveLiveCache();
      applyPlans();
      render(false, true);
      syncLiveUi(done < todo.length ? `· ${done}/${todo.length}` : undefined);
    }
  };
  await Promise.all(Array.from({ length: 6 }, async () => { while (idx < todo.length && !ac.signal.aborted) await pull(todo[idx++]); }));
  if (!ac.signal.aborted) { saveLiveCache(); syncLiveUi(); }
}
function setLiveSpeeds(on, say) {
  liveSpeedOn = !!on;
  if (!liveSpeedOn && liveAbort) { liveAbort.abort(); liveAbort = null; }
  if (liveSpeedOn && !liveOr.size) loadLiveCache();
  if (say) store.set('aa-live-speeds', liveSpeedOn);
  applyPlans();
  render();
  syncLiveUi();
  if (liveSpeedOn) refreshLiveSpeeds();
  if (say) UX.toast(liveSpeedOn ? 'Live API speeds: fetching latest hourly OpenRouter throughput' : 'API speeds: back to 24h daily average');
}
async function checkFreshData() {
  if (!/^https?:$/.test(location.protocol) || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  try {
    const last = +sessionStorage.getItem('aa-manifest-at') || 0;
    if (Date.now() - last < 5 * 60e3) return;
    sessionStorage.setItem('aa-manifest-at', String(Date.now()));
    const [mr, pr] = await Promise.all([
      fetch(`${LIVE_RAW}/manifest.json?t=${Date.now()}`).catch(() => null),
      fetch('https://mypriors.com/api/plan-prices').catch(() => null),
    ]);
    let changed = false;
    if (pr?.ok) {
      const prices = await pr.json();
      if (prices?.models?.length && prices.date && prices.date >= (extra.date || '')) {
        const share = p => [p.ratio, p.feeUsd, p.preliminary?.short || (!['high', 'medium', null, undefined].includes(p.confidence) ? `confidence: ${p.confidence}` : '')];
        const plans = [], of = {}, slugs = new Set(rows.map(r => r.slug));
        for (const m of prices.models) {
          const mine = (m.aa || []).filter(s => slugs.has(s));
          if (!mine.length) continue;
          for (const s of mine) of[s] = plans.length;
          const options = Object.fromEntries(Object.entries(m.plans || {}).map(([k, v]) => [k, share(v)]));
          plans.push({ lab: m.lab, plan: m.plan, is: share(m), options });
        }
        if (plans.length >= Math.max(20, extra.plans.length * 0.7) && JSON.stringify(plans) !== JSON.stringify(extra.plans)) {
          extra.plans = plans; extra.plan = of;
          extra.labs = prices.labs.map(l => ({ id: l.id, name: l.name, plans: l.plans.map(p => [p.plan, p.feeUsd]) }));
          extra.date = prices.date;
          $('snapshot').textContent = extra.date;
          changed = true;
        }
      }
    }
    if (mr?.ok) {
      const m = await mr.json();
      if (m.speeds && m.speeds > (speeds.updated || '')) {
        const sr = await fetch(`${LIVE_RAW}/speeds.js?t=${Date.now()}`);
        if (sr.ok) {
          const txt = await sr.text();
          speeds = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf(';')));
          $('ssnapshot').textContent = speeds.updated || 'unavailable';
          changed = true;
        }
      }
      if ((m.data && m.data > updated) || (m.epoch && m.epoch > (epoch.date || ''))) {
        UX.toast('New AA / Epoch model data is live', 'Reload', () => location.reload());
      }
    }
    if (changed) { applyPlans(); drawPanel(); render(); }
  } catch {}
}

const popovers = [...document.querySelectorAll('[popover]')];
const closeView = () => { if ($('viewpop').matches(':popover-open')) $('viewpop').hidePopover(); };
const ACTIONS = {  // returning false means nothing changed yet
  view: () => { Object.assign(S, { view: S.view === 'table' ? 'graphs' : 'table', expanded: false }); },
  pricebars: el => { S.priceBars = S.priceBars === el.dataset.id ? '' : el.dataset.id; },
  bars3: el => { S.bars3 = S.bars3 === el.dataset.id ? '' : el.dataset.id; },
  localon: () => { L.on = !L.on; saveLocal(); applyPlans(); drawLocal(); later(() => UX.flash($('localbtn'))); },
  opencmp: () => { closeComparePop(); Object.assign(S, { view: S.view === 'compare' ? 'graphs' : 'compare', expanded: false }); },
  cmplocal: () => {
    closeComparePop();
    if (!L.on) { L.on = true; saveLocal(); applyPlans(); drawLocal(); }
    Object.assign(S, { view: 'compare', expanded: false, x: 'speed', bx: 'speed' });
    if (S.bars && S.vert) S.priceBars = 'speed';
  },
  closecmp: () => { Object.assign(S, { view: 'graphs', expanded: false }); },
  cmpbars: () => { if (!L.on) { L.on = true; saveLocal(); applyPlans(); drawLocal(); } Object.assign(S, { bars: true, vert: true, expanded: false, priceBars: 'speed', x: 'speed', bx: 'speed' }); },
  cmpdots: () => { if (!L.on) { L.on = true; saveLocal(); applyPlans(); drawLocal(); } Object.assign(S, { bars: false, vert: false, expanded: false, x: 'speed', bx: 'speed', zoom: null }); },
  cmpbench: el => { S.y = el.dataset.id; S.zoom = null; },
  cmpcat: el => { cmpCat = el.dataset.id; renderCompareSheet(); return false; },
  cmpshared: () => { cmpShared = !cmpShared; renderCompareSheet(); return false; },
  cmprigedit: () => { panelTabNext = 'local'; $('panel').showPopover(); return false; },
  clearcustomtps: el => { setMeas(el.dataset.id, 0); saveLocal(); applyPlans(); },
  addmeas: () => { if (!L.meas.length) L.meas.push({ model: '', q: 'auto', bits: +L.bits || 4, tps: 0 }); L.meas.push({ model: '', q: 'auto', bits: +L.bits || 4, tps: 0 }); saveLocal(); applyPlans(); },
  rmmeas: el => { L.meas.splice(+el.dataset.id, 1); saveLocal(); applyPlans(); },
  expand: () => { Object.assign(S, S.view !== 'graphs' ? { view: 'graphs', expanded: false } : { expanded: !S.expanded }); },
  page: el => (shelfScroll.go(shelfScroll.snap($('shelf').scrollLeft + el.dataset.id * $('shelf').clientWidth * 0.8)), false),
  x: el => (axisAction('x')(el), false),
  y: el => (axisAction('y')(el), false),
  swap: () => { [S.x, S.y, S.zoom] = [S.y, S.x, null]; },
  kind: el => setKind(el.dataset.id),  // dots, bars lying in a list, bars standing up, or standing up over the raised grid
  open: el => { closeView(); $(el.dataset.id).showPopover(); return false; },  // Compare, Views or Help, from the View menu
  studio: () => { closeView(); openStudio(); return false; },  // Lazy-loaded Animation & Video Export Studio
  addmenu: el => (openAdd(el), false),
  motion: () => (setMotion(!UX.smooth(), true), false),
  step: el => stepBy(+el.dataset.id),
  scale: el => {
    const key = el.dataset.axis + 'scale', on = el.dataset.id;
    if (S[key] === on) return false;
    S[key] = on;
    S.zoom = null;
  },
  toggle: el => { S[el.dataset.id] = !S[el.dataset.id]; },
  effort: el => { Object.assign(S, el.dataset.id === 'best' ? { lines: false, efforts: false } : { lines: true }); },  // the best effort of each model, or every effort level
  versions: el => { S.latest = el.dataset.id === 'latest'; },
  weights: el => { S.open = el.dataset.id; },  // '1' open, '' either, '0' closed
  geo: el => { S.geo = S.geo.includes(el.dataset.id) ? S.geo.filter(g => g !== el.dataset.id) : [...S.geo, el.dataset.id]; },
  topn: el => { S.topN = Number(el.dataset.id); },
  basis: el => {  // Sub | Both | API: which prices are shown
    const id = el.dataset.id;
    if (basisOf() === id) return false;
    Object.assign(S, { priced: id === 'sub', apiOnly: id === 'api' });
  },
  apilegend: () => { Object.assign(S, { priced: !S.priced && !S.apiOnly, apiOnly: false }); },  // the API rate note: API prices off (Sub only), and from there, back to both
  unzoom: () => { S.zoom = null; },
  family: el => toggleFamily(el.dataset.id),
  preset: el => { toEfforts(); S.compare = Object.fromEntries(presetModels(el.dataset.id).slice(0, SERIES.length).map((model, slot) => [model, slot])); S.zoom = null; },
  uncompare: () => { S.compare = {}; S.zoom = null; if (S.view === 'compare') S.view = 'graphs'; },
  tab: el => {  // a category is a place along the one row of benchmarks: the row moves there and the grid keeps its size
    Object.assign(S, { view: 'graphs', tab: el.dataset.id, find: '', fam: '' });
    scrollTab = el.dataset.id;
  },
  fam: el => { S.fam = S.fam === el.dataset.id ? '' : el.dataset.id; },
  cost: el => { if (S.bx === el.dataset.id) return false; S.bx = S.x = el.dataset.id; },
  livespeed: el => (setLiveSpeeds(el.dataset.id === 'live', true), false),
  speedtier: el => (setSpeedTier(el.dataset.id, true), false),
  bx: el => {
    pickMetric(el, k => { S.bx = S.x = k; S.own = false; }, { current: S.bx });
    return false;
  },
  board: () => {
    Object.assign(S, { view: 'table', expanded: false, sort: 'eci', dir: -1,
      cols: ['eci', 'eci_ci', 'creator', 'eci_sw', 'eci_math', 'eci_cyber', 'released', 'access', 'ii', 'sub_cost', 'flops'] });
  },
  chart: el => (feature(el), false),
  creator: el => {  // a click shows only that lab, more clicks add or remove; a hidden lab comes back
    const lab = el.dataset.id;
    if (S.labsOnly) {
      S.labs = flip(S.labs, lab);
      if (!S.labs.length || S.labs.length === labModels.size) showAll();
    } else if (S.labs.includes(lab)) setLab(lab, true);
    else soloLab(lab);
  },
  hide: el => { setModel(el.dataset.id, false); },
  hidelab: el => { setLab(el.dataset.id, false); },
  showlab: el => { setLab(el.dataset.id, true); },
  only: el => { soloLab(el.dataset.id); },
  showall: () => { showAll(); },
  showthese: () => {
    const { searching, kept, hits } = listing();
    if (searching) setModels(hits, true, kept); else showAll();
  },
  hidethese: () => {
    const { searching, kept, hits } = listing();
    if (searching) setModels(hits, false, kept); else hideAll();
  },
  onlythese: () => {
    const { kept, hits } = listing();
    hideAll();
    setModels(hits, true, kept);
  },
  ptab: el => { showTab(el.dataset.id); return false; },
  fold: el => { if (!unfolded.delete(el.dataset.id)) unfolded.add(el.dataset.id); drawModels(); return false; },
  creators: () => { $('panel').showPopover(); return false; },
  pin: el => { S.pins = flip(S.pins, el.dataset.id); },
  pinnedOnly: () => { S.pinnedOnly = !S.pinnedOnly; },
  unpin: () => { S.pins = []; S.pinnedOnly = false; },
  addtile: el => (pickMetric(addAnchor ?? el, k => { const list = S['t' + el.dataset.axis]; if (!list.includes(k)) list.push(k); }), false),
  rmtile: el => { const key = 't' + el.dataset.axis; S[key] = S[key].filter(k => k !== el.dataset.id); },
  pairtile: () => { if (!S.tx.includes(S.x)) S.tx.push(S.x); if (!S.ty.includes(S.y)) S.ty.push(S.y); },
  sort: el => {  // the first click shows the best (or A-Z) first, the next one flips it
    const k = el.dataset.id, c = COL.get(k);
    S.dir = S.sort === k ? -S.dir : c.low || c.f === 't' ? 1 : -1;
    S.sort = k;
  },
  addcol: el => (pickMetric(el, k => { if (!S.cols.includes(k)) S.cols.push(k); }, { withText: true }), false),
  rmcol: el => { S.cols = S.cols.filter(k => k !== el.dataset.id); },
  cols: () => { S.cols = [...DEFAULT.cols]; },
  addrange: el => (pickMetric(el, k => { S.ranges[k] ??= ['', '']; }), false),
  tier: el => { const tier = +el.dataset.id; if (S.tier === tier) return false; S.tier = tier; S.plans = {}; applyPlans(); },  // a price puts every lab on its plan near it, over any pick of its own
  nexttier: () => { S.tier = nextTier(); S.plans = {}; applyPlans(); },  // the button on the page: Top, $20, $100, $200, and round again
  rmrange: el => { delete S.ranges[el.dataset.id]; },
  reset: () => { for (const k of ['q', 'open', 'reasoning', 'geo', 'latest', 'retired', 'efforts', 'priced', 'apiOnly', 'mine', 'pinnedOnly', 'labs', 'labsOnly', 'hidden', 'ranges']) S[k] = structuredClone(DEFAULT[k]); },
  resetall: () => { S = clean(null); applyPlans(); },
  csv: () => (downloadCsv(), UX.toast('Downloaded aa-models.csv'), false),
  share: () => (Promise.resolve().then(() => navigator.clipboard.writeText(location.href)).then(() => drawViews('Link copied.'), () => drawViews('Copy it from the address bar.')), false),
  loadview: el => { S = clean(store.get('aa-views')?.[el.dataset.id]); applyPlans(); },
  rmview: el => { const all = { ...store.get('aa-views') }; delete all[el.dataset.id]; store.set('aa-views', all); drawViews(); return false; },
  locprompt: () => {
    Promise.resolve().then(() => navigator.clipboard.writeText(LOCAL_PROMPT))
      .then(() => UX.toast('Prompt copied: paste it into your LLM, answer its questions, then paste its reply here'), () => UX.toast('Could not access clipboard'));
    return false;
  },
  locreset: () => { L = normLocal({ on: L.on, fitOnly: L.fitOnly, meas: [] }); saveLocal(); applyPlans(); },  // the rig, not whether it is used
  lochint: el => { for (const p of document.querySelectorAll('.lochelp')) setHidden(p, p.dataset.hint !== el.dataset.id || !p.hidden); return false; },
  copycode: el => (Promise.resolve().then(() => navigator.clipboard.writeText(el.textContent)).then(() => UX.toast('Copied'), () => UX.toast('Could not access clipboard')), false),
};

// What an action took away, said with a button to bring it back.
const counted = n => `${n} model${n === 1 ? '' : 's'}`;
const SAYS = {
  rmtile: el => `Removed ${label(el.dataset.id)} from the grid`, rmcol: el => `Removed the ${label(el.dataset.id)} column`,
  rmrange: el => `Removed the ${label(el.dataset.id)} range`, uncompare: () => 'Comparison cleared', unpin: () => 'Unpinned all',
  reset: () => 'Filters reset', resetall: () => 'Everything reset', cols: () => 'Default columns restored',
  board: () => 'ECI leaderboard: every model Epoch scores',
  tier: el => S.tier === +el.dataset.id ? '' : tierSays(+el.dataset.id), nexttier: () => tierSays(nextTier()),
  hide: el => `Hid ${models.get(el.dataset.id)[0].family}`, hidelab: el => `Hid all of ${el.dataset.id}`,
  only: el => `Showing only ${el.dataset.id}`, showall: () => 'Showing all models',
  showthese: () => listing().searching ? `Showing ${counted(listing().hits.length)} again` : 'Showing all models',
  hidethese: () => listing().searching ? `Hid ${counted(listing().hits.length)}` : 'All models hidden',
  onlythese: () => `Showing only “${$('modelfind').value.trim()}”`,
};
const undo = message => UX.toast(message, 'Undo', () => (flushSave(), history.back()));

function perform(name, el) {
  const message = SAYS[name]?.(el);
  if (ACTIONS[name](el) === false) return;
  drawPanel();
  render(true);
  if (message) undo(message);
}
document.addEventListener('click', e => {
  if (e.target.closest('#menu [role="menuitem"]')) closeMenu();
  if (e.target.closest('#viewpop .go')) closeView();  // going somewhere puts the menu away; the toggles keep it open
  const el = e.target.closest('[data-act]');
  if (el) return perform(el.dataset.act, el);
  const tile = e.target.closest('.tile') ?? (e.target.closest('#tiles') && peekedTile?.isConnected ? peekedTile : null);
  if (tile) feature(tile);
});
document.addEventListener('pointerdown', e => {
  if (!e.target.closest('#picker')) closePicker();
  if (!e.target.closest('#menu')) closeMenu();
}, true);
document.addEventListener('pointermove', tooltip);
document.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') tooltip(e); });
document.addEventListener('scroll', e => {
  $('tip').hidden = true;
  UX.trace();
  if (e.target !== $('menu')) closeMenu();
}, true);
// resting on a name in the legend picks its dots out of every chart
$('legend').addEventListener('pointerover', e => {
  const chip = e.target.closest('[data-chip]'), creator = e.target.closest('[data-act="creator"]')?.dataset.id;
  UX.spotlight(chip ? dot => dot.model === chip.dataset.chip : creator ? dot => models.get(dot.model)[0].creator === creator : null);
});
$('legend').addEventListener('pointerleave', () => UX.spotlight(null));

document.addEventListener('input', ({ target: t }) => {
  const d = t.dataset;
  if (t.id === 'blurrange') return setBlur(+t.value, true);
  if (t.id === 'speedrange') return setSpeed(10 ** +t.value, true);
  if (t.id === 'modelfind') return drawModels();
  if (t.id === 'cmpfind') { cmpFind = t.value; return renderCompareSheet(); }
  if (d.cmpeffort !== undefined) { cmpEffort.set(d.cmpeffort, t.value); return renderCompareSheet(); }
  if (d.meas !== undefined) {  // Filters → Local → Measured
    const i = +d.i;
    while (L.meas.length <= i) L.meas.push({ model: '', q: 'auto', bits: +L.bits || 4, tps: 0 });
    const e = L.meas[i];
    if (d.meas === 'model' || d.meas === 'q') e[d.meas] = t.value;
    else e[d.meas] = t.value.trim() && +t.value > 0 ? +t.value : d.meas === 'bits' ? e.bits : 0;
    saveLocal();
    applyPlans();
    drawLocal();
    return render(false);
  }
  if (d.cmptps !== undefined) {
    const raw = t.value.trim(), v = +raw;
    setMeas(d.cmptps, raw && v > 0 ? v : 0);
    saveLocal();
    applyPlans();
    drawLocal();
    return render(false);
  }
  if (d.showLab !== undefined || d.showModel !== undefined) {
    const lab = d.showLab !== undefined;
    if (lab) setLab(d.showLab, t.checked); else setModel(d.showModel, t.checked);
    render(true);
    drawModels();  // the lab's tick follows its models', and theirs its
    return $('creators').querySelector(lab ? `[data-show-lab="${CSS.escape(d.showLab)}"]` : `[data-show-model="${CSS.escape(d.showModel)}"]`)?.focus();
  }
  if (t.id === 'q') S.q = t.value;
  else if (t.id === 'bfind') Object.assign(S, { find: t.value, fam: '' }, t.value ? { view: 'graphs' } : {});  // the matches fill the one row
  else if (d.s) { S[d.s] = t.type === 'checkbox' ? t.checked : t.value; if (d.s === 'priced' && S.priced) S.apiOnly = false; }
  else if (d.range) S.ranges[d.range][d.side] = t.value;
  else if (d.plan !== undefined) {
    if (t.value) S.plans[d.plan] = t.value; else delete S.plans[d.plan];
    applyPlans();
  } else if (t.id === 'locpaste') {
    if (!parseLocalPaste(t.value)) return;
    t.value = '';
    saveLocal();
    applyPlans();
    drawLocal();
    UX.toast(`Loaded local rig: ${L.name}${L.meas.length ? ` · ${L.meas.length} timed` : ''}${pasteMisses.length ? ` · no model matches ${pasteMisses.join(', ')}` : ''}`);
  } else if (d.loc) {
    const k = d.loc;
    if (k === 'preset') applyPreset(t.value, L.count);
    else if (k === 'count') applyPreset(L.preset, +t.value);
    else if (t.type === 'checkbox') L[k] = t.checked;
    else if (t.type === 'number') {
      const v = +t.value;
      if (!Number.isFinite(v)) return;
      L[k] = v;
      if (['vram', 'bw'].includes(k)) { L.preset = 'custom'; L.name = `Custom (${L.vram} GB)`; }
    } else L[k] = t.value;
    saveLocal();
    applyPlans();
    drawLocal();
  } else return;
  render(!['search', 'text'].includes(t.type));  // typing is not a step to go back through
  if (t.closest('#panel')) drawModels();  // the other filters decide which models it lists
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('menu').matches(':popover-open')) { e.preventDefault(); return closeMenu(); }
  if (e.key === 'Enter' && e.target.classList?.contains('tile')) return feature(e.target);
  const typing = e.target.closest?.('input, select, textarea, #picker');
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'z' && !typing && history.state?.depth) {
    e.preventDefault();
    flushSave();
    return history.back();
  }
  if (e.ctrlKey || e.metaKey || e.altKey || typing) return;
  if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  else if (e.key === 'g') { Object.assign(S, { view: 'graphs', expanded: false }); render(true); }
  else if (e.key === 't') { ACTIONS.view(); render(true); }
  else if (e.key === 'v') { setKind(KINDS[(KINDS.indexOf(kindNow()) + 1) % KINDS.length]); render(true); }
  else if (e.key === 'm') setMotion(!UX.smooth(), true);
  else if (e.key === 'e') { e.preventDefault(); openStudio(); }
  else if (e.key === 'c') { e.preventDefault(); $('compare').togglePopover(); }
  else if (e.key === '?') $('help').togglePopover();
  else if (e.key === 'b') { e.preventDefault(); $('bfind').focus(); }
  else if (e.key === 'h' && hovered && !$('tip').hidden) perform('hide', { dataset: { id: hovered.model } });
  else if (!popovers.some(el => el.matches(':popover-open'))) {
    if (e.key === 'Escape' && sheetMode() !== 'strip') { Object.assign(S, { view: 'graphs', expanded: false }); render(true); }
    else if (e.key === 'Escape' && S.zoom) { S.zoom = null; render(true); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      if (e.repeat) { e.preventDefault(); chartScrub.nudge(dir); }
      else if (stepBy(dir)) { e.preventDefault(); render(true); }
    }
  }
});

// Whatever has just changed flashes, so the eye finds it; the first drawing is quiet. What it adds to the page
// (a flash, the strip following the chart) is done at the start of the next frame, with the rest of what the frame draws.
let before = null, beforeText = '';
const WATCHED = ['compare', 'labs', 'labsOnly', 'hidden', 'trim', 'x', 'y', 'xscale', 'yscale', 'tier', 'priced', 'apiOnly', 'bars', 'vert', 'priceBars', 'bars3', 'topN', 'geo', 'pins', 'tab', 'tx', 'ty', 'cols', 'sort', 'dir'];
let afterwards = new Set(), afterFrame = 0;  // a function asked for twice in a frame is run once
const later = run => { afterwards.add(run); afterFrame ||= requestAnimationFrame(() => { const todo = afterwards; afterwards = new Set(); afterFrame = 0; todo.forEach(f => f()); }); };
function announce(count) {
  const text = JSON.stringify([WATCHED.map(k => S[k]), count]);
  if (text === beforeText) return;  // nothing it watches has changed
  beforeText = text;
  const [values] = JSON.parse(text), now = Object.fromEntries(WATCHED.map((k, i) => [k, values[i]])), was = before;
  now.count = count;
  before = now;
  if (!was) return;
  const at = (box, name, value) => `${box} [data-${name}="${CSS.escape(value)}"]`;
  const added = key => now[key].filter(k => !was[key].includes(k));
  const joined = Object.keys(now.compare).filter(model => !Object.hasOwn(was.compare, model));
  const left = Object.keys(was.compare).filter(model => !Object.hasOwn(now.compare, model));
  const picked = s => JSON.stringify([s.labs, s.labsOnly, s.hidden]);
  const marks = [
    picked(now) !== picked(was) && '#hidenote', now.trim && !was.trim && '#trimnote',
    now.x !== was.x && '#xbtn', now.y !== was.y && '#ybtn', count !== was.count && '#count',
    now.xscale !== was.xscale && '#scalex', now.yscale !== was.yscale && '#scaley', now.tier !== was.tier && '#tierbtn', (now.apiOnly !== was.apiOnly || now.priced !== was.priced) && '#apiseg', (now.bars !== was.bars || now.vert !== was.vert) && '#kind',
    now.pins.length > was.pins.length && '#pinchip', now.tab !== was.tab && at('#tabs', 'id', now.tab),
    ...joined.map(model => at('#legend', 'chip', model)),
    ...['x', 'y'].flatMap(a => added('t' + a).map(k => at('#subbar', 'chip', `${a} ${k}`))),
    ...added('cols').map(k => at('#head', 'col', k)),
    (now.sort !== was.sort || now.dir !== was.dir) && at('#head', 'col', now.sort),
  ].filter(Boolean);
  const column = added('cols')[0], x = added('tx'), y = added('ty'), moved = now.x !== was.x || now.y !== was.y;
  const skipBring = fromTileClick;
  fromTileClick = false;
  later(() => {
    for (const el of marks.flatMap(m => [...document.querySelectorAll(m)])) UX.flash(el);
    if (moved && !skipBring && marked.length) bring($('shelf'), marked, 32);  // the strip stays where it is while any copy of the chart is in sight, or after a tile click
    // what was added may be out of sight: a new column to the right, a new pair further along
    const th = column && document.querySelector(at('#head', 'col', column));
    if (th) reveal($('sheet'), th);
    if (x.length || y.length) {
      const fresh = [...$('tiles').querySelectorAll('.tile')].filter(t => x.includes(t.dataset.x) || y.includes(t.dataset.y));
      if (fresh[0]) reveal($('shelf'), fresh[0]);
      fresh.forEach(UX.flash);
    }
  });
  if (joined.length && !Object.keys(was.compare).length)
    undo('Comparing effort levels. Add models from Compare, or shift-click any dot.');
  else if (joined.length > 1) undo(`Comparing ${Object.keys(now.compare).length} models`);
  else if (left.length === 1 && Object.keys(now.compare).length) undo(`Stopped comparing ${models.get(left[0])[0].family}`);
}

// Timings are User Timing entries ('aa:render', 'aa:tiles', 'aa:ready'): DevTools shows them under Timings in
// the Performance panel, and performance.getEntriesByType('measure') lists them.
const measure = (name, start, detail) => performance.measure(name, { start, detail });
// the toggles, the chart type and the cost choice show the state; only a change to it, or to the buttons themselves, rewrites them
let menuKey = '';
// the settings row: what is lit, and which groups suit this chart
function syncHud() {
  const best = !S.lines && !S.efforts, graphs = S.view !== 'table', bars = S.bars && S.vert;
  for (const el of document.querySelectorAll('#effseg .b')) setAttr(el, 'aria-pressed', (el.dataset.id === 'best') === best);
  for (const el of document.querySelectorAll('#verseg .b')) setAttr(el, 'aria-pressed', (el.dataset.id === 'latest') === S.latest);
  for (const el of document.querySelectorAll('#wgtseg .b')) setAttr(el, 'aria-pressed', el.dataset.id === S.open);
  for (const el of document.querySelectorAll('#geoseg .b')) setAttr(el, 'aria-pressed', S.geo.includes(el.dataset.id));
  for (const el of document.querySelectorAll('#topnseg .b')) setAttr(el, 'aria-pressed', Number(el.dataset.id) === S.topN);
  for (const g of document.querySelectorAll('#hudmid [data-show], #morepop [data-show]')) {
    g.dataset.off = !graphs || g.dataset.show === 'bars' && !bars || g.dataset.show === 'dots' && S.bars ? '1' : '0';
  }
  later(fitHud);
}
// The row has room for what fits; the rest, lowest priority first, goes under More. A row that wraps is a row too tall, so it is measured by whether the last control dropped a line.
const HUD_GROUPS = [...document.querySelectorAll('#hudmid > [data-pri]')];
let hudKey = '';
function fitHud() {
  const mid = $('hudmid'), pop = $('morepop'), more = $('moreseg'), hint = $('zoomhint');
  const key = innerWidth + [...HUD_GROUPS, $('pricebars'), $('bars3')].map(g => (g.hidden ? 'h' : 'v') + (g.dataset.off ?? '')).join('') + hint.hidden;
  if (key === hudKey) return;
  hudKey = key;
  for (const g of HUD_GROUPS) { mid.append(g); g.hidden = g.dataset.off === '1'; }
  setHidden(more, true);
  hint.style.display = '';
  const wrapped = () => $('xgroup').offsetTop > $('kind').offsetTop + 4;
  if (!wrapped()) return;
  hint.style.display = 'none';
  if (!wrapped()) return;
  setHidden(more, false);
  for (const g of HUD_GROUPS.filter(g => !g.hidden).sort((a, b) => b.dataset.pri - a.dataset.pri)) {
    if (!wrapped()) break;
    pop.prepend(g);
  }
  if (!pop.children.length) setHidden(more, true);
}
function syncMenu(chosen) {
  const key = read(['labels', 'trim', 'frontier', 'lines', 'efforts', 'open', 'retired', 'geo', 'topN', 'latest', 'own', 'splits', 'allBench', 'bars', 'vert', 'priceBars', 'bars3', 'view', 'expanded', 'bx', 'x', 'xscale', 'tier', 'priced', 'apiOnly']) + chosen + L.on + L.name + written.get($('subbar'));
  if (key === menuKey) return;
  menuKey = key;
  // the plan price button: what every lab is priced on, and what the next click gives
  setText($('tierbtn'), S.tier ? '$' + S.tier : '$ top');
  setAttr($('tierbtn'), 'aria-pressed', S.tier > 0);
  setTitle($('tierbtn'), `Subscription plan on every lab: ${S.tier ? `the plan nearest $${S.tier} a month` : 'its own top plan, up to $200 a month'}. Click for ${nextTier() ? `$${nextTier()}` : 'each lab\'s top plan'} (Filters, under Sub plans, has the rest)`);
  setAttr($('localbtn'), 'aria-pressed', L.on);
  setText($('localbtn'), L.on ? 'Local ON' : 'Local');
  setTitle($('localbtn'), `Local rig: ${L.name}. ${L.on ? 'ON: open models use local electricity pricing and speed charts/Tok/s bars show Local alongside API/Sub.' : 'Click to price open models on your local hardware and show Local speeds alongside API/Sub.'} Right-click to tune your rig`);
  setAttr($('topcompare'), 'aria-pressed', chosen > 0 || S.view === 'compare');
  setText($('topcompare'), chosen ? `Compare ${chosen}` : 'Compare');
  for (const el of $('apiseg').children) setAttr(el, 'aria-pressed', el.dataset.id === basisOf());
  for (const el of document.querySelectorAll('[data-act="toggle"]')) {
    setAttr(el, 'aria-pressed', S[el.dataset.id]);
    const unused = S.bars && ['labels', 'trim'].includes(el.dataset.id);  // bars carry their names, and have no far dots to leave out
    const toe = el.dataset.id === 'trim' && S.xscale === 'toe' && !S.bars;  // a toe always fits the frontier and has its tail, so the switch is for LIN and LOG
    el.disabled = unused || toe || !!chosen && el.dataset.id !== 'labels';
    el.dataset.tip ??= el.title;
    setTitle(el, unused ? 'Not used by bars'
      : toe ? 'TOE always fits the frontier and compresses the dots far past it into its tail; this switch is for LIN and LOG'
      : el.disabled ? 'Not used while comparing: every effort level shows, joined' : el.dataset.tip);
  }
  for (const el of $('kind').children) setAttr(el, 'aria-pressed', el.dataset.id === kindNow());
  const showPriceBars = S.bars && S.vert && S.view !== 'table';
  setHidden($('pricebars'), !showPriceBars);  // the second and third sets of standing bars (when the window has room for them)
  setHidden($('bars3'), !showPriceBars);
  syncHud();
  for (const el of $('pricebars').children) setAttr(el, 'aria-pressed', el.dataset.id === S.priceBars);
  for (const el of $('bars3').children) setAttr(el, 'aria-pressed', el.dataset.id === S.bars3);
  for (const el of document.querySelectorAll('#costrow [data-act="cost"]')) setAttr(el, 'aria-pressed', el.dataset.id === S.bx);
  syncLiveUi();
}
let studioRecorder = null, studioLoading = null;
function render(step = false, fromLive = false) {
  const started = performance.now(), mode = sheetMode(), isTable = mode === 'table', isCmp = mode === 'compare', graphs = !isTable && !isCmp;
  if (!dims.w) takeDims();
  setData($('app'), 'sheet', mode);
  $('app').toggleAttribute('data-deck', decked());
  showSplit();
  prepareStage();
  const list = stage.get(current()).list;  // comparing shows every effort of the chosen models, within the filters
  const active = ['open', 'reasoning', 'latest', 'retired', 'priced', 'apiOnly', 'mine'].filter(k => S[k] !== DEFAULT[k]).length + !!(S.labs.length || S.labsOnly || S.hidden.length)
    + Object.values(S.ranges).filter(pair => pair.some(Boolean)).length;
  setText($('filters'), active ? `Filters ${active}` : 'Filters');
  put($('pinchip'), S.pins.length ? `<button class="b" data-act="pinnedOnly" aria-pressed="${S.pinnedOnly}" title="Show only pinned models">Pinned ${S.pins.length}</button><button class="b" data-act="unpin" aria-label="Unpin all">×</button>` : '');
  setAttr($('viewbtn'), 'aria-pressed', isTable);
  setText($('expandbtn'), mode === 'strip' ? 'All charts ▴' : 'Close ▾');
  const chosen = Object.keys(S.compare).length;
  setText($('comparetext'), chosen ? `Compare ${chosen}` : 'Compare');
  setAttr($('comparebtn'), 'aria-pressed', chosen > 0);
  syncMenu(chosen);
  if (liveSpeedOn && !fromLive) refreshLiveSpeeds();
  setText($('count'), list.length);
  UX.forget();
  setHidden($('tip'), true);
  closeMenu();
  setHidden($('nothing'), list.length > 0);
  chartScrub.stop();
  stopShelfChase();
  clearTimeout(peekTimer);
  markPeek(null);
  onStage = waiting = `${S.x} ${S.y}`;
  const touched = renderGraphs();  // the large chart is always on screen, whatever the dock holds
  if (isTable) renderTable([...list]);
  else if ($('body').firstChild) $('body').replaceChildren();
  if (isCmp) renderCompareSheet();
  if (touched === 'tiles' || !graphs) later(drawArrows);
  if (touched || !graphs) later(fadeAll);
  save(step);
  announce(list.length);
  if (studioRecorder && !fromLive) studioRecorder(captureState());
  measure('aa:render', started, { mode, rows: list.length });
}

// The scale strips' thickness (--hair): whole device pixels, 2 at 1080p and in proportion to the window's height (540 -> 1080 makes it 1)
const HAIR_AT = 540;
const setHair = () => { const dpr = devicePixelRatio || 1; document.documentElement.style.setProperty('--hair', Math.max(1, Math.round(innerHeight * dpr / HAIR_AT)) / dpr + 'px'); };
setHair();
let frame = 0;
addEventListener('resize', () => {
  setHair();
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => { takeDims(); drawn.delete($('plot')); drawn.delete($('bars')); forgetGrid(); render(); });  // a new size is not a change to animate
});
// a size the page changed itself (the legend wrapping, the grid raised, the grip dragged) is drawn at once, before the next paint
const sizeWatch = new ResizeObserver(() => {
  const moved = dims.w ? takeDims() : 0;
  if (!moved) return;
  if (moved === 2) { drawn.delete($('plot')); drawn.delete($('bars')); }  // a new size is not a change to animate
  if (scrubbing) { drawLarge(S.x, S.y); return; }  // keep an active chart scrub alive when #legend wraps
  const wasPeek = peekedTile;
  forgetGrid();
  render();
  if (wasPeek?.isConnected) peek(wasPeek, true);  // keep the hovered/scrolled preview instead of snapping back to S.y
});
for (const el of [$('app'), stageBox, $('hudtop'), $('hudbottom'), $('gridbar'), $('shelf'), $('legend')]) sizeWatch.observe(el);
addEventListener('popstate', () => {  // Back, Forward, or a share link pasted into this tab
  S = clean(fromLink());
  saved = null;
  UX.dismiss();
  applyPlans();
  drawPanel();
  render();
});
// The slider switches (lin | log | toe on each axis, Sub | Both | API): drag along one to choose as the pointer crosses each part, or use the arrow keys;
// a click on a button works as it always did. What each does is the button's own action; the thumb is drawn by CSS from which is pressed.
for (const group of document.querySelectorAll('.slide')) {
  const parts = () => [...group.children].filter(el => el.matches('.b'));
  let down = null, dragged = false, choosing = false;
  group.addEventListener('pointerdown', e => { if (e.button === 0) down = { x: e.clientX, id: e.pointerId, moved: false }; });
  group.addEventListener('pointermove', e => {
    if (!down || (!down.moved && Math.abs(e.clientX - down.x) < 4)) return;
    if (!down.moved) { down.moved = dragged = true; try { group.setPointerCapture(down.id); } catch {} }
    const box = group.getBoundingClientRect(), all = parts();
    const at = all[Math.max(0, Math.min(all.length - 1, Math.floor((e.clientX - box.left) / box.width * all.length)))];
    if (at && !at.disabled && at.getAttribute('aria-pressed') !== 'true') { choosing = true; at.click(); choosing = false; }
  });
  const end = () => { down = null; setTimeout(() => { dragged = false; }); };
  group.addEventListener('pointerup', end); group.addEventListener('pointercancel', end);
  group.addEventListener('click', e => { if (dragged && !choosing) { e.stopPropagation(); e.preventDefault(); } }, true);  // the click that ends a drag is not a choice
  group.addEventListener('keydown', e => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const all = parts().filter(el => !el.disabled), now = all.findIndex(el => el === document.activeElement || el.getAttribute('aria-pressed') === 'true');
    const next = all[now + step];
    if (next) { e.preventDefault(); next.click(); next.focus(); }
  });
}
// A quiet hint that the browser's own zoom (Ctrl + scroll, or Ctrl + and −) fits more data on the page. It goes once the page has been zoomed, and stays gone.
{
  const hint = $('zoomhint'); let ratio = devicePixelRatio;
  if (store.get('aa-zoomed')) hint.hidden = true;
  addEventListener('resize', () => { later(fitHud); if (devicePixelRatio !== ratio) { ratio = devicePixelRatio; store.set('aa-zoomed', true); hint.style.opacity = 0; setTimeout(() => { hint.hidden = true; }, 400); } });
}
setBlur(Number.isFinite(store.get('aa-blur')) ? store.get('aa-blur') : 1);
setSpeed(Number.isFinite(store.get('aa-speed3')) ? store.get('aa-speed3') : 1);
setMotion(store.get('aa-anim') ?? true);  // before the first draw; on until this browser is told otherwise (an older, differently named choice is not carried over)
$('costrow').hidden = !extra.plans.length;  // no subscription data, no choice of cost
$('updated').textContent = updated;
$('snapshot').textContent = extra.date || 'unavailable';
$('esnapshot').textContent = epoch.date || 'unavailable';
$('bsnapshot').textContent = boards.date || 'unavailable';
$('ssnapshot').textContent = speeds.updated || 'unavailable';
liveSpeedOn = !!store.get('aa-live-speeds');
speedTier = ['std', 'fast', 'ultrafast'].includes(store.get('aa-speed-tier')) ? store.get('aa-speed-tier') : 'std';
if (liveSpeedOn) loadLiveCache();
applyPlans();
drawPanel();
render();
syncLiveUi();
if (liveSpeedOn) refreshLiveSpeeds();
setTimeout(checkFreshData, 1500);
performance.mark('aa:ready');
if (!store.get('aa-met-compare') && !comparing()) $('viewmenu').classList.add('fresh');

// ---- Lazy-Loaded Animation & Video Export Studio Bridge ----
const EXPORT_URL = 'export.js';

function captureState() {
  return {
    S: structuredClone(S),
    L: structuredClone(L),
    speedTier,
    liveSpeedOn,
    barScroll: barScroll.get(S.y) ?? 0,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
  };
}

function applyState(snap, { silent = false } = {}) {
  if (!snap?.S) return;
  S = clean(structuredClone(snap.S));
  if (snap.L) L = normLocal(snap.L);
  if (snap.speedTier) speedTier = snap.speedTier;
  if (typeof snap.liveSpeedOn === 'boolean') liveSpeedOn = snap.liveSpeedOn;
  if (Number.isFinite(snap.barScroll)) barScroll.set(S.y, snap.barScroll);
  applyPlans();
  if (!silent) {
    drawPanel();
    syncLiveUi();
    render();
  }
}

function buildFrameScene(snap, w, h, margin) {
  const prevS = S, prevL = L, prevSpeed = speedTier, prevLive = liveSpeedOn;
  const planSig = (s, l, st) => JSON.stringify([s.plans, s.tier, l, st]);
  const needPlans = planSig(prevS, prevL, prevSpeed) !== planSig(snap.S, snap.L || prevL, snap.speedTier || prevSpeed);
  try {
    S = clean(structuredClone(snap.S));
    if (snap.L) L = normLocal(snap.L);
    if (snap.speedTier) speedTier = snap.speedTier;
    if (typeof snap.liveSpeedOn === 'boolean') liveSpeedOn = snap.liveSpeedOn;
    if (needPlans) applyPlans();
    prepareStage();
    const x = S.x, y = S.y, cx = COL.get(x), cy = COL.get(y);
    const pool = poolOf(x, y);
    const { every: latestEvery, allEvery, base } = stage.get(pool);
    const timeline = cx.f === 'd' && !comparing();
    const every = timeline ? allEvery : latestEvery;
    const [atX, atY] = [reader(x), reader(y)];

    if (S.bars) {
      const points = [];
      for (const r of every) { const py = atY(r); if (Number.isFinite(py)) points.push({ r, x: atX(r), y: py }); }
      const { front, list } = barList(points, cx, cy, base);
      const { scene } = makeBarScene(list, front, x, y, { w, availH: h, h, scroll: snap.barScroll ?? 0 });
      if (!list.length) scene.empty = 'No model has a value for this metric.';
      const labsShown = [...new Set(list.map(p => p.r.creator))].filter(Boolean).slice(0, 10).map(lab => ({ lab, c: colorOf(lab) }));
      return { kind: 'bars', xCol: cx, yCol: cy, labsShown, scene };
    }

    let points = [];
    for (const r of every) { const px = atX(r), py = atY(r); if (Number.isFinite(px) && Number.isFinite(py)) points.push({ r, x: px, y: py }); }
    if (timeline) {
      const sign = cy.low ? -1 : 1, best = new Map();
      for (const p of points) { const q = best.get(p.r.model); if (!q || p.y * sign > q.y * sign) best.set(p.r.model, p); }
      const keep = new Set(best.values());
      points = points.filter(p => keep.has(p) || S.pins.includes(p.r.slug));
    }
    const drawing = Chart.draw({
      points, keep: r => base.has(r), w, h, big: true, x: cx, y: cy,
      margin: margin || { l: 54, r: 16, t: 16, b: 28 },
      mode: { x: modeOf('x', x), y: modeOf('y', y) }, zoom: S.zoom,
      show: timeline ? { ...S, lines: false } : S, pins: new Set(S.pins), mark: markOf, compare: comparing(),
      api: isPlan(x) || isPlan(y) ? atApiRate : null,
    });
    const labsShown = [...new Set(points.map(p => p.r.creator))].filter(Boolean).slice(0, 10).map(lab => ({ lab, c: colorOf(lab) }));
    return {
      kind: 'dots', drawing, xCol: cx, yCol: cy, labsShown,
      apiCount: drawing.apis, farCount: drawing.far?.length ?? 0,
    };
  } finally {
    S = prevS; L = prevL; speedTier = prevSpeed; liveSpeedOn = prevLive;
    if (needPlans) applyPlans();
    prepareStage();
  }
}

function describeDiff(a, b) {
  if (!a?.S || !b?.S) return { keys: [], summary: '' };
  const sA = a.S, sB = b.S, lA = a.L || LOCAL_DEFAULT, lB = b.L || LOCAL_DEFAULT;
  const keys = [], parts = [];
  const bas = s => s.priced ? 'sub' : s.apiOnly ? 'api' : 'both';
  if (sA.xscale !== sB.xscale) { keys.push('xscale'); parts.push(`X: ${sA.xscale.toUpperCase()} → ${sB.xscale.toUpperCase()}`); }
  if (sA.yscale !== sB.yscale) { keys.push('yscale'); parts.push(`Y: ${sA.yscale.toUpperCase()} → ${sB.yscale.toUpperCase()}`); }
  if (bas(sA) !== bas(sB)) { keys.push('basis'); const lb = { sub: 'Sub', both: 'Both', api: 'API' }; parts.push(`${lb[bas(sA)]} → ${lb[bas(sB)]}`); }
  if (sA.tier !== sB.tier) { keys.push('tier'); const tf = t => t ? `$${t}` : 'Top'; parts.push(`Plan ${tf(sA.tier)} → ${tf(sB.tier)}`); }
  if (!!lA.on !== !!lB.on || (lA.on && lB.on && lA.preset !== lB.preset)) { keys.push('local'); parts.push(lB.on ? `Local ${lB.name.split(' (')[0]} On` : 'Local Off'); }
  if ((a.speedTier || 'std') !== (b.speedTier || 'std')) { keys.push('speedTier'); parts.push(`Speed: ${b.speedTier}`); }
  if (!!sA.bars !== !!sB.bars) { keys.push('bars'); parts.push(sB.bars ? 'Vertical Bars' : 'Dots'); }
  if (sA.priceBars !== sB.priceBars && (sA.bars || sB.bars)) { keys.push('priceBars'); parts.push(sB.priceBars ? 'Second Bars On' : 'Second Bars Off'); }
  if (sA.bars3 !== sB.bars3 && (sA.bars || sB.bars)) { keys.push('bars3'); parts.push(sB.bars3 ? 'Third Bars On' : 'Third Bars Off'); }
  if (sA.frontier !== sB.frontier) { keys.push('frontier'); parts.push(sB.frontier ? 'Frontier On' : 'Frontier Off'); }
  if (sA.lines !== sB.lines) { keys.push('lines'); parts.push(sB.lines ? 'Effort Lines On' : 'Effort Lines Off'); }
  if (sA.labels !== sB.labels) { keys.push('labels'); parts.push(sB.labels ? 'Labels On' : 'Labels Off'); }
  if (sA.trim !== sB.trim) { keys.push('trim'); parts.push(sB.trim ? 'Edge Outliers On' : 'Edge Outliers Off'); }
  if (sA.latest !== sB.latest) { keys.push('latest'); parts.push(sB.latest ? 'Latest Only' : 'All Versions'); }
  if (sA.x !== sB.x) { keys.push('x'); parts.push(`X → ${COL.get(sB.x)?.l || sB.x}`); }
  if (sA.y !== sB.y) { keys.push('y'); parts.push(`Y → ${COL.get(sB.y)?.l || sB.y}`); }
  if (JSON.stringify(sA.pins) !== JSON.stringify(sB.pins)) { keys.push('pins'); parts.push(sB.pins.length ? `Pin ${sB.pins.length}` : 'Unpin'); }
  if (JSON.stringify(sA.zoom) !== JSON.stringify(sB.zoom)) { keys.push('zoom'); parts.push(sB.zoom ? 'Zoom In' : 'Zoom Reset'); }
  return { keys, summary: parts.slice(0, 3).join(' · ') || 'Hold' };
}

window.StudioBridge = {
  captureState,
  applyState,
  buildFrameScene,
  describeDiff,
  colLabel: k => COL.get(k)?.l || k,
  colInfo: k => COL.get(k),
  allColors: () => Object.values(DATA.colors || {}).flat(),
  darkNow: () => matchMedia('(prefers-color-scheme: dark)').matches,
  setRecorder: fn => { studioRecorder = fn; },
  listMetrics: () => [...COL.values()].filter(c => plottable(c.k)).map(c => ({ k: c.k, l: c.l })),
  listTopBenchmarks: () => walk.slice(0, 20).map(w => ({ x: w.x, y: w.y, l: COL.get(w.y)?.l || w.y })),
  gpuPresets: () => GPU_PRESETS,
};

function openStudio() {
  if (window.BenchStudio) return window.BenchStudio.open();
  if (studioLoading) return;
  UX.toast('Loading Animation Studio…');
  studioLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = EXPORT_URL;
    s.onload = () => { studioLoading = null; UX.dismiss(); window.BenchStudio?.open(); resolve(); };
    s.onerror = err => { studioLoading = null; UX.toast('Failed to load export.js'); reject(err); };
    document.head.append(s);
  });
}
