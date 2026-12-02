// BenchHub 5-minute release & pricing watcher for Cloudflare Workers (Free Tier, zero KV, <1 ms CPU/run).
// Checks zero-body HEAD ETags on Artificial Analysis, Epoch AI, ARC Prize, mypriors (sub plan prices
// & speed tiers) and Slopalytics (real sub harness speeds) every 5 minutes (288 runs/day = 0.29% of
// Cloudflare's 100k/day free tier) and triggers GitHub Actions immediately on any change.
//
// Required Worker Secret:
//   GH_TOKEN  -> Fine-grained GitHub PAT with Actions: Read & write on Lec312/benchhub only
//                (or classic PAT with workflow scope).
// Optional Env Var:
//   REPO      -> defaults to "Lec312/benchhub"

const WATCH = {
  aa: 'https://artificialanalysis.ai/models',
  aa_providers: 'https://artificialanalysis.ai/leaderboards/providers',
  epoch: 'https://epoch.ai/data/eci_scores.csv',
  epoch_cyber: 'https://epoch.ai/data/cyber/eci_scores.csv',
  arc: 'https://arcprize.org/leaderboard',
  osworld: 'https://osworld-v2.xlang.ai/static/data/leaderboard/official-results.json',
  posttrainbench: 'https://posttrainbench.com/scores-v1.2.js',
  kernelbench: 'https://kernelbench.com/',
  rli: 'https://labs.scale.com/leaderboard/rli',
  priors: 'https://raw.githubusercontent.com/adamholter/priors/data-live/data/snapshots/latest.json.gz',
  slopalytics: 'https://slopalytics.com/data/t3-usage.json',
};
const UA = 'Mozilla/5.0 (compatible; benchhub-watcher)';

async function fetchManifest(repo) {
  for (const branch of ['data-live', 'main']) {
    const r = await fetch(`https://raw.githubusercontent.com/${repo}/${branch}/manifest.json?t=${Date.now()}`, {
      headers: { 'User-Agent': UA },
    });
    if (r.ok) return r.json();
  }
  return { etags: {} };
}

async function headEtag(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA } });
    return r.ok ? (r.headers.get('etag') || r.headers.get('last-modified') || '') : '';
  } catch {
    return '';
  }
}

async function checkAndDispatch(env, dryRun = false) {
  const repo = env.REPO || 'Lec312/benchhub';
  const [manifest, ...live] = await Promise.all([
    fetchManifest(repo),
    ...Object.values(WATCH).map(headEtag),
  ]);
  const keys = Object.keys(WATCH);
  const prev = manifest.etags || {};
  const current = Object.fromEntries(keys.map((k, i) => [k, live[i]]));
  const changed = keys.filter(k => current[k] && prev[k] && current[k] !== prev[k]);

  let dispatched = false;
  if (changed.length && !dryRun && env.GH_TOKEN) {
    // Cooldown: avoid double-firing while GitHub Actions is still building (~5 min)
    const cache = caches.default;
    const guard = new Request(`https://benchhub-watcher.internal/cooldown/${changed.join(',')}`);
    if (!(await cache.match(guard))) {
      const resp = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/site.yml/dispatches`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': UA,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main', inputs: { full: 'false' } }),
      });
      dispatched = resp.ok;
      if (dispatched) {
        await cache.put(guard, new Response('1', { headers: { 'Cache-Control': 'max-age=360' } }));
      }
    }
  }
  return { ok: true, repo, manifestUpdated: manifest.updated || null, changed, dispatched, current };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(checkAndDispatch(env, false));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const result = await checkAndDispatch(env, url.searchParams.get('trigger') !== '1');
    return new Response(JSON.stringify(result, null, 2), {
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  },
};
