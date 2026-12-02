// BenchHub Animation & Video Export Studio (lazy-loaded on demand; zero external dependencies).
// Renders deterministic 60 / 120 / 240 FPS looping animations with custom spline & spring interpolation,
// animated Canvas HUD setting toggles, Split A/B / Wipe / FPS / Spline / Blur comparison modes,
// and streaming pure-JS MP4 (H.264), WebM (VP9/AV1), Animated WebP, and Optimized GIF89a encoders.
(() => {
  if (window.BenchStudio) return;

  const B = window.StudioBridge;
  if (!B || typeof Paint === 'undefined' || !Paint.studio) {
    console.error('BenchStudio: missing StudioBridge or Paint.studio');
    return;
  }

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const uid = () => Math.random().toString(36).slice(2, 9);
  const fmtBytes = b => b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : b >= 1024 ? (b / 1024).toFixed(0) + ' KB' : b + ' B';

  // ---- Curve Presets ----
  const CURVE_PRESETS = {
    spring: { label: 'BenchHub Spring', type: 'spring', omega: 32, zeta: 1.0 },
    bouncy: { label: 'Spring Bounce', type: 'spring', omega: 28, zeta: 0.68 },
    snappy: { label: 'Snappy Ease', type: 'bezier', p: [0.16, 0.84, 0.24, 1] },
    smooth: { label: 'Smooth S-Curve', type: 'bezier', p: [0.42, 0, 0.2, 1] },
    overshoot: { label: 'Overshoot', type: 'bezier', p: [0.22, 1.24, 0.36, 1] },
    anticipate: { label: 'Anticipate', type: 'bezier', p: [0.36, -0.22, 0.22, 1.06] },
    splineS: {
      label: 'Hero Mid-Pause Spline', type: 'spline', monotone: false,
      knots: [
        { t: 0, v: 0, m: 0.2 },
        { t: 0.32, v: 0.52, m: 0.45 },
        { t: 0.68, v: 0.68, m: 0.55 },
        { t: 1, v: 1, m: 0.1 },
      ],
    },
    linear: { label: 'Linear', type: 'linear' },
  };

  function defaultCurve(preset = 'spring') {
    const p = CURVE_PRESETS[preset] || CURVE_PRESETS.spring;
    return {
      type: p.type,
      omega: p.omega ?? 32,
      zeta: p.zeta ?? 1.0,
      p: p.p ? [...p.p] : [0.16, 0.84, 0.24, 1],
      knots: p.knots ? p.knots.map(k => ({ ...k })) : [
        { t: 0, v: 0, m: null },
        { t: 0.35, v: 0.78, m: null },
        { t: 1, v: 1, m: null },
      ],
      monotone: !!p.monotone,
      splitChannels: false,
      channels: {
        marks: null,
        axes: { type: 'spring', omega: 32, zeta: 1.0, delay: 0 },
        fades: { type: 'bezier', p: [0.2, 0.8, 0.3, 1], delay: 0 },
        hud: { type: 'spring', omega: 34, zeta: 0.92, delay: 0 },
      },
    };
  }

  function curveForCompile(curve, dur) {
    // Strip `channels` completely when splitChannels is off so marks, axes/grid, ticks, and HUD stay 100% lock-stepped!
    const { channels, splitChannels, ...rest } = curve;
    const base = { ...rest, dur };
    if (!splitChannels) return base;
    const ch = {};
    for (const k of ['marks', 'axes', 'fades', 'hud']) {
      if (channels?.[k]) ch[k] = { ...channels[k], dur: k === 'hud' ? Math.min(0.4, dur) : dur };
    }
    return { ...base, channels: ch };
  }

  // ---- Platform & Export Presets ----
  const SHARE_PRESETS = [
    { id: 'x60', name: 'X.com 60 FPS MP4', format: 'mp4', fps: 60, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: 'Auto-plays & loops on X (60 FPS H.264)' },
    { id: 'disc120', name: 'Discord 120 FPS MP4', format: 'mp4', fps: 120, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: 'Silky 120 FPS H.264, tiny (< 2 MB)' },
    { id: 'disc240', name: 'Discord 240 FPS WebM', format: 'webm', fps: 240, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: 'True 240 FPS VP9/AV1, ultra-efficient' },
    { id: 'webp60', name: 'Discord 60 FPS WebP', format: 'webp', fps: 60, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: '24-bit crisp looping image, no banding' },
    { id: 'gif50', name: 'Universal GIF (≤5 MB)', format: 'gif', fps: 60, res: '960x540', blur: 1, bitrate: 'compact', gifMode: 'realtime', note: '50 FPS real-time + 60/240Hz shutter blur' },
    { id: 'gif240s', name: '240 FPS Slow-Mo GIF', format: 'gif', fps: 240, res: '960x540', blur: 1, bitrate: 'compact', gifMode: 'slowmo', note: 'Every 240Hz frame at 0.21× speed' },
  ];

  // ---- Studio State ----
  const st = {
    open: false,
    recording: false,
    recPaused: false,
    recLastTs: 0,
    steps: [],
    selectedStep: 0,
    activeChannel: 'marks', // marks | axes | fades | hud
    mode: 'single',         // single | split-ab | wipe-ab | cmp-fps | cmp-spline | cmp-blur
    paneBKind: 'api',       // api | local | toe | bars | custom
    paneBSnap: null,
    paneBLabel: 'API $',
    fpsCmp: [60, 120, 240],
    slowMo: 1,              // 1 | 0.5 | 0.25 (playback speed multiplier for inspection)
    splineCmpB: 'linear',
    splineCmpC: 'splineS',
    blurCmp: [0, 1, 2],
    loop: 'cycle',          // cycle | pingpong | once
    format: 'mp4',          // mp4 | webm | webp | gif
    fps: 60,                // 60 | 120 | 240
    gifMode: 'realtime',    // realtime (50fps super-sampled) | slowmo (exact 60/120/240 frames at 50fps)
    gifQuality: 'crisp',    // lossless | crisp | compact
    res: '1280x720',        // 960x540 | 1280x720 | 1920x1080 | 1080x1080 | 1080x1350
    theme: 'auto',          // auto | dark | light
    blur: 1,                // 0..4
    bitrate: 'auto',        // auto | high | compact
    overlays: {
      toggles: 'auto',      // auto | all | none
      caption: true,
      axes: true,
      ramps: true,
      legend: true,
      badge: true,
      cursor: true,
      labelBoost: false,
      splineTracer: true,
    },
    customStoryboard: false,
    playing: false,
    playTime: 0,
    exporting: false,
    cancelExport: false,
    lastBlobUrl: '',
    lastExportInfo: null,
  };

  // Build a starter storyboard anchored 100% faithfully to the user's exact live screen!
  function buildFromCurrentScreen() {
    const base = B.captureState();
    base.S.view = 'graphs';
    base.S.expanded = false;
    const next = structuredClone(base);
    let nextCap = '';
    if (base.S.bars) {
      if (base.S.priceBars) { next.S.priceBars = ''; nextCap = 'Scores Only'; }
      else { next.S.priceBars = 'sub_cost'; nextCap = '+ Price Bars'; }
    } else {
      const toScale = base.S.xscale === 'toe' ? 'lin' : 'toe';
      next.S.xscale = toScale;
      nextCap = toScale === 'toe' ? 'Adaptive Toe Scale (TOE)' : 'Linear Scale (LIN)';
    }
    return [
      makeStep(base, { holdSec: 1.0, transSec: 0.5, caption: 'Current View' }),
      makeStep(next, { holdSec: 1.1, transSec: 0.5, caption: nextCap }),
    ];
  }

  function makeStep(snap, opts = {}) {
    return {
      id: uid(),
      snap: structuredClone(snap),
      holdSec: opts.holdSec ?? 1.0,
      transSec: opts.transSec ?? 0.5,
      curve: opts.curve ? structuredClone(opts.curve) : defaultCurve('spring'),
      caption: opts.caption ?? '',
    };
  }

  function stepLabel(step, idx) {
    if (step.caption) return step.caption;
    const s = step.snap.S, l = step.snap.L;
    const parts = [B.colLabel(s.y).slice(0, 18)];
    if (s.bars) parts.push('Bars');
    else parts.push(s.xscale.toUpperCase());
    if (s.priced) parts.push('Sub');
    else if (s.apiOnly) parts.push('API');
    else parts.push(s.tier ? `$${s.tier}` : 'Top');
    if (l?.on) parts.push('Local');
    return `${idx + 1}. ${parts.join(' · ')}`;
  }

  // ---- Smart Storyboard Presets ----
  function buildPreset(kind) {
    const base = B.captureState();
    base.S.view = 'graphs';
    base.S.expanded = false;
    const clone = fn => { const c = structuredClone(base); fn(c); return c; };
    if (kind === 'scales') {
      return [
        makeStep(clone(c => { c.S.bars = false; c.S.xscale = 'lin'; c.S.zoom = null; }), { holdSec: 1.0, transSec: 0.7, caption: 'Linear Scale (LIN)' }),
        makeStep(clone(c => { c.S.bars = false; c.S.xscale = 'toe'; c.S.zoom = null; }), { holdSec: 1.2, transSec: 0.75, caption: 'Adaptive Toe Scale (TOE)' }),
        makeStep(clone(c => { c.S.bars = false; c.S.xscale = 'log'; c.S.zoom = null; }), { holdSec: 1.0, transSec: 0.7, caption: 'Logarithmic Scale (LOG)' }),
      ];
    }
    if (kind === 'pricing') {
      return [
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'sub_cost'; c.S.priced = false; c.S.apiOnly = false; c.S.tier = 200; }), { holdSec: 1.0, transSec: 0.7, caption: 'Sub $200/mo Plans' }),
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'sub_cost'; c.S.priced = true; c.S.apiOnly = false; c.S.tier = 100; }), { holdSec: 1.0, transSec: 0.7, caption: 'Sub Only · $100/mo' }),
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'sub_cost'; c.S.priced = true; c.S.apiOnly = false; c.S.tier = 20; }), { holdSec: 1.0, transSec: 0.7, caption: 'Sub Only · $20/mo' }),
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'cost'; c.S.priced = false; c.S.apiOnly = false; }), { holdSec: 1.2, transSec: 0.75, caption: 'Raw API $/task' }),
      ];
    }
    if (kind === 'local') {
      return [
        makeStep(clone(c => { c.S.bars = false; c.L.on = false; }), { holdSec: 1.1, transSec: 0.75, caption: 'Cloud Pricing Only' }),
        makeStep(clone(c => { c.S.bars = false; c.L.on = true; }), { holdSec: 1.3, transSec: 0.75, caption: `Local ${base.L.name.split(' (')[0]} Electricity` }),
      ];
    }
    if (kind === 'bars') {
      return [
        makeStep(clone(c => { c.S.bars = false; c.S.vert = false; }), { holdSec: 1.1, transSec: 0.7, caption: 'Pareto Scatter' }),
        makeStep(clone(c => { c.S.bars = true; c.S.vert = true; c.S.priceBars = 'sub_cost'; }), { holdSec: 1.3, transSec: 0.7, caption: 'Vertical Bars + Sub $' }),
      ];
    }
    if (kind === 'axes') {
      return [
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'sub_cost'; c.S.xscale = 'toe'; c.S.zoom = null; }), { holdSec: 1.0, transSec: 0.75, caption: 'vs Subscription $/task' }),
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'cost'; c.S.xscale = 'toe'; c.S.zoom = null; }), { holdSec: 1.0, transSec: 0.75, caption: 'vs API $/task' }),
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'speed'; c.S.xscale = 'lin'; c.S.zoom = null; }), { holdSec: 1.0, transSec: 0.75, caption: 'vs Speed (tok/s)' }),
        makeStep(clone(c => { c.S.bars = false; c.S.x = 'released'; c.S.xscale = 'lin'; c.S.zoom = null; }), { holdSec: 1.1, transSec: 0.75, caption: 'Over Release Date' }),
      ];
    }
    if (kind === 'frontier') {
      return [
        makeStep(clone(c => { c.S.bars = false; c.S.frontier = false; c.S.lines = false; }), { holdSec: 0.9, transSec: 0.6, caption: 'All Models' }),
        makeStep(clone(c => { c.S.bars = false; c.S.frontier = true; c.S.lines = false; }), { holdSec: 1.0, transSec: 0.65, caption: '+ Pareto Frontier' }),
        makeStep(clone(c => { c.S.bars = false; c.S.frontier = true; c.S.lines = true; }), { holdSec: 1.2, transSec: 0.65, caption: '+ Effort Trajectories' }),
      ];
    }
    // benchmarks reel
    const top = B.listTopBenchmarks().slice(0, 4);
    if (top.length >= 2) {
      return top.map(t => makeStep(clone(c => { c.S.bars = false; c.S.y = t.y; c.S.zoom = null; }), { holdSec: 0.95, transSec: 0.7, caption: t.l }));
    }
    return [makeStep(base), makeStep(clone(c => { c.S.xscale = c.S.xscale === 'toe' ? 'lin' : 'toe'; }))];
  }

  function makePaneBSnap(snapA) {
    if (st.paneBKind === 'custom' && st.paneBSnap) return structuredClone(st.paneBSnap);
    const c = structuredClone(snapA);
    if (st.paneBKind === 'api') { c.S.x = 'cost'; c.S.priced = false; c.S.apiOnly = false; }
    else if (st.paneBKind === 'local') { c.L.on = !snapA.L.on; }
    else if (st.paneBKind === 'toe') { c.S.xscale = snapA.S.xscale === 'toe' ? 'lin' : 'toe'; }
    else if (st.paneBKind === 'bars') { c.S.bars = !snapA.S.bars; c.S.vert = c.S.bars; }
    return c;
  }

  function paneBTitle(snapA) {
    if (st.paneBKind === 'custom') return st.paneBLabel || 'View B';
    if (st.paneBKind === 'api') return 'API $/task';
    if (st.paneBKind === 'local') return snapA.L.on ? 'Cloud Pricing' : `Local ${snapA.L.name.split(' (')[0]}`;
    if (st.paneBKind === 'toe') return snapA.S.xscale === 'toe' ? 'LIN Scale' : 'TOE Scale';
    if (st.paneBKind === 'bars') return snapA.S.bars ? 'Scatter Dots' : 'Vertical Bars';
    return 'View B';
  }

  // ---- Timeline Sequence Construction ----
  function buildTimeline(steps = st.steps, loop = st.loop) {
    if (!steps.length) return { segs: [], totalSec: 0 };
    const order = steps.map((_, i) => i);
    if (loop === 'pingpong' && steps.length >= 2) {
      for (let i = steps.length - 2; i >= 1; i--) order.push(i);
    }
    const segs = [];
    let t = 0;
    for (let k = 0; k < order.length; k++) {
      const idx = order[k], step = steps[idx];
      const hold = Math.max(0.05, Number(step.holdSec) || 0.8);
      segs.push({ kind: 'hold', fromIdx: idx, toIdx: idx, start: t, end: t + hold, dur: hold, step });
      t += hold;
      const hasNext = k + 1 < order.length || (loop === 'cycle' && order.length >= 2) || (loop === 'pingpong' && order.length >= 2);
      if (hasNext) {
        const nextIdx = k + 1 < order.length ? order[k + 1] : order[0];
        if (nextIdx !== idx) {
          const nextStep = steps[nextIdx];
          const trans = Math.max(0.08, Number(nextStep.transSec) || 0.65);
          segs.push({ kind: 'trans', fromIdx: idx, toIdx: nextIdx, start: t, end: t + trans, dur: trans, step: nextStep });
          t += trans;
        }
      }
    }
    return { segs, totalSec: Math.max(0.1, t) };
  }

  function segAtTime(tl, tSec) {
    if (!tl.segs.length) return null;
    const t = tl.totalSec > 0 ? ((tSec % tl.totalSec) + tl.totalSec) % tl.totalSec : 0;
    for (const s of tl.segs) if (t >= s.start && t < s.end) return { seg: s, localT: t - s.start };
    const last = tl.segs[tl.segs.length - 1];
    return { seg: last, localT: last.dur };
  }

  // ---- Detect Changed Toggle Controls Across Storyboard ----
  function detectChangedToggles(steps) {
    const changed = new Set();
    for (let i = 1; i < steps.length; i++) {
      for (const k of B.describeDiff(steps[i - 1].snap, steps[i].snap).keys) changed.add(k);
    }
    if (steps.length >= 2) {
      for (const k of B.describeDiff(steps[steps.length - 1].snap, steps[0].snap).keys) changed.add(k);
    }
    return changed;
  }

  // ---- Canvas HUD & Animated Setting Toggles Renderer ----
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function parseRampStops(rampStr) {
    if (!rampStr) return null;
    const out = [];
    const re = /rgba?\([^)]+\)\s+([\d.]+)%|color-mix\([^)]*\)\s+([\d.]+)%|transparent\s+([\d.]+)%/g;
    // Chart.ramp produces `rgb(from currentColor r g b / a) p%` — extract alpha & pct cleanly
    const parts = rampStr.split(',');
    for (const p of parts) {
      const mPct = /([\d.]+)%/.exec(p);
      const mAlpha = /\/\s*([\d.]+)/.exec(p);
      if (mPct) out.push({ pct: parseFloat(mPct[1]) / 100, a: mAlpha ? parseFloat(mAlpha[1]) : 0.4 });
    }
    return out.length >= 2 ? out : null;
  }

  function drawScaleRampBar(ctx, x, y, w, h, rampStr, inkCss, horiz = true, alpha = 1) {
    const stops = parseRampStops(rampStr);
    if (!stops || alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const grad = horiz ? ctx.createLinearGradient(x, y, x + w, y) : ctx.createLinearGradient(x, y + h, x, y);
    // Extract rgb from inkCss
    const m = /#([0-9a-f]{6})/i.exec(inkCss);
    let r = 240, g = 240, b = 245;
    if (m) { r = parseInt(m[1].slice(0, 2), 16); g = parseInt(m[1].slice(2, 4), 16); b = parseInt(m[1].slice(4, 6), 16); }
    else { const nums = inkCss.match(/\d+/g); if (nums && nums.length >= 3) { r = +nums[0]; g = +nums[1]; b = +nums[2]; } }
    for (const s of stops) grad.addColorStop(clamp(s.pct, 0, 1), `rgba(${r},${g},${b},${s.a.toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  }

  function drawSegPill(ctx, x, y, h, labels, fromIdx, toIdx, u, pal, dark, opts = {}) {
    const segW = opts.segW ?? 40;
    const w = segW * labels.length;
    const r = 6;
    const changed = fromIdx !== toIdx;
    const pos = changed ? lerp(fromIdx, toIdx, u) : toIdx;

    ctx.save();
    // Outer track
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = dark ? '#18181d' : '#f4f4f7';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = opts.accentBorder ? pal.accent : pal.line;
    ctx.stroke();

    // Sliding accent thumb
    ctx.save();
    roundRectPath(ctx, x + 1, y + 1, w - 2, h - 2, r - 1);
    ctx.clip();
    const tx = x + 1 + pos * ((w - 2) / labels.length);
    const tw = (w - 2) / labels.length;
    ctx.fillStyle = pal.accent;
    ctx.fillRect(tx, y + 1, tw, h - 2);

    // Optional press ripple on target segment during transition start
    if (changed && opts.cursor && opts.rawU !== undefined && opts.rawU > 0 && opts.rawU < 0.45) {
      const rp = opts.rawU / 0.45;
      const cx = x + (toIdx + 0.5) * segW, cy = y + h / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 4 + rp * (segW * 0.65), 0, Math.PI * 2);
      ctx.strokeStyle = dark ? `rgba(255,255,255,${(1 - rp) * 0.7})` : `rgba(28,102,201,${(1 - rp) * 0.7})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();

    // Segment dividers & labels
    ctx.font = `700 ${opts.fontSize ?? 11}px ${pal.family}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < labels.length; i++) {
      const sx = x + i * segW;
      if (i > 0) {
        ctx.fillStyle = opts.accentBorder ? pal.accent : pal.line;
        ctx.fillRect(sx, y + 2, 1, h - 4);
      }
      const dist = Math.abs(pos - i);
      const activeAmt = clamp(1 - dist, 0, 1);
      ctx.fillStyle = activeAmt > 0.5 ? pal.bg : pal.text;
      ctx.fillText(labels[i], sx + segW / 2, y + h / 2 + (opts.ramps ? -1 : 0.5));
      if (opts.ramps?.[i]) {
        const bx = sx + 5, bw = segW - 10, by = y + h - 3.5;
        if (activeAmt > 0.5) {
          ctx.fillStyle = pal.bg;
          ctx.fillRect(bx, by, bw, 2);
        }
        drawScaleRampBar(ctx, bx, by, bw, 2, opts.ramps[i], pal.text, true, 0.95);
      }
    }
    ctx.restore();
    return w;
  }

  function drawChipPill(ctx, x, y, h, text, onAmt, pal, dark, opts = {}) {
    ctx.save();
    ctx.font = `600 ${opts.fontSize ?? 11}px ${pal.family}`;
    const tw = ctx.measureText(text).width;
    const padX = 10, dotSpace = opts.dot ? 12 : 0;
    const w = Math.ceil(tw + padX * 2 + dotSpace);
    roundRectPath(ctx, x, y, w, h, 6);
    if (onAmt > 0.01) {
      ctx.fillStyle = dark ? '#18181d' : '#f4f4f7';
      ctx.fill();
      ctx.save();
      ctx.globalAlpha = clamp(onAmt, 0, 1);
      ctx.fillStyle = opts.accentFill ? pal.accent : (dark ? '#23324a' : '#dceaff');
      ctx.fill();
      ctx.restore();
    } else {
      ctx.fillStyle = dark ? '#18181d' : '#f4f4f7';
      ctx.fill();
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = onAmt > 0.5 ? pal.accent : pal.line;
    ctx.stroke();

    if (opts.pulse > 0.01) {
      ctx.save();
      ctx.globalAlpha = opts.pulse * 0.6;
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = pal.accent;
      ctx.stroke();
      ctx.restore();
    }

    if (opts.dot) {
      ctx.beginPath();
      ctx.arc(x + 9, y + h / 2, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = onAmt > 0.5 ? (opts.accentFill ? pal.bg : pal.accent) : pal.dim;
      ctx.fill();
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = (opts.accentFill && onAmt > 0.5) ? pal.bg : (onAmt > 0.5 ? pal.text : pal.dim);
    ctx.fillText(text, x + padX + dotSpace - (opts.dot ? 2 : 0), y + h / 2 + 0.5);
    ctx.restore();
    return w;
  }

  function drawMiniSplineOverlay(ctx, x, y, w, h, compiled, u, label, pal, dark) {
    ctx.save();
    roundRectPath(ctx, x, y, w, h, 7);
    ctx.fillStyle = dark ? 'rgba(18,18,22,0.88)' : 'rgba(255,255,255,0.92)';
    ctx.fill();
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.stroke();

    const padL = 10, padR = 10, padT = 20, padB = 10;
    const gw = w - padL - padR, gh = h - padT - padB;
    const gy0 = y + padT + gh * 0.85, gy1 = y + padT + gh * 0.15;

    ctx.font = `700 10px ${pal.family}`;
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(label, x + 9, y + 6);

    // Baseline grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + padL, gy0); ctx.lineTo(x + padL + gw, gy0);
    ctx.moveTo(x + padL, gy1); ctx.lineTo(x + padL + gw, gy1);
    ctx.stroke();

    // Curve
    ctx.beginPath();
    const N = 40;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const v = compiled ? compiled.marks.eval(f * compiled.dur) : f;
      const px = x + padL + f * gw;
      const py = lerp(gy0, gy1, clamp(v, -0.25, 1.35));
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Playhead dot
    const cu = clamp(u, 0, 1);
    const cv = compiled ? compiled.marks.eval(cu * compiled.dur) : cu;
    const dx = x + padL + cu * gw;
    const dy = lerp(gy0, gy1, clamp(cv, -0.25, 1.35));
    ctx.beginPath();
    ctx.arc(dx, dy, 4, 0, Math.PI * 2);
    ctx.fillStyle = pal.accent;
    ctx.fill();
    ctx.strokeStyle = pal.bg;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  function drawPaneHUD(ctx, rect, info, opts) {
    const { x: rx, y: ry, w: rw, h: rh } = rect;
    const { fromSnap, toSnap, fromFrame, toFrame, hudU, rawU, isTrans, changedToggles, pal, dark, paneBadge, caption, compiledCurve, traceU } = info;
    const ov = opts.overlays;
    const scale = clamp(rw / 960, 0.72, 1.25);
    const padX = Math.round(14 * scale);
    const topH = Math.round(38 * scale);

    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();

    // 1) Plot-edge live scale-ramp hairlines (matching BenchHub's exact 2px edge strips!)
    if (ov.ramps && toFrame?.kind === 'dots' && toFrame.drawing?.area) {
      const a = toFrame.drawing.area;
      const hr = Math.max(2, Math.round(2 * scale));
      const rx0 = rx + a.l, ry0 = ry + a.t + topH;
      const rxRamp = toFrame.drawing.ramps?.x?.[toFrame.drawing.sx?.mode];
      const ryRamp = toFrame.drawing.ramps?.y?.[toFrame.drawing.sy?.mode];
      if (rxRamp) {
        drawScaleRampBar(ctx, rx0, ry0, a.w, hr, rxRamp, pal.text, true, 0.92);
        drawScaleRampBar(ctx, rx0, ry0 + a.h - hr, a.w, hr, rxRamp, pal.text, true, 0.92);
      }
      if (ryRamp) {
        drawScaleRampBar(ctx, rx0, ry0 + hr, hr, a.h - 2 * hr, ryRamp, pal.text, false, 0.92);
        drawScaleRampBar(ctx, rx0 + a.w - hr, ry0 + hr, hr, a.h - 2 * hr, ryRamp, pal.text, false, 0.92);
      }
    }

    // 2) Top HUD bar: Axes title (left) + Animated Setting Toggles (right)
    const barY = ry + Math.round(7 * scale);
    const pillH = Math.round(24 * scale);
    const fSz = Math.round(11.5 * scale);
    const sA = fromSnap.S, sB = toSnap.S, lA = fromSnap.L || {}, lB = toSnap.L || {};

    let leftEnd = rx + padX;
    if (ov.axes) {
      const yName = B.colLabel(sB.y), xName = B.colLabel(sB.x);
      const yPrev = B.colLabel(sA.y), xPrev = B.colLabel(sA.x);
      const yChanged = isTrans && yName !== yPrev;
      const xChanged = isTrans && xName !== xPrev;
      ctx.font = `700 ${Math.round(13.5 * scale)}px ${pal.family}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const cy = barY + pillH / 2;

      // Accent Y tag
      ctx.fillStyle = pal.accent;
      ctx.font = `800 ${Math.round(10 * scale)}px ${pal.family}`;
      ctx.fillText(sB.bars ? 'BARS' : 'Y', leftEnd, cy);
      leftEnd += Math.round((sB.bars ? 34 : 14) * scale);

      ctx.font = `700 ${Math.round(13.5 * scale)}px ${pal.family}`;
      const maxTitleW = Math.max(120, rw * 0.42);
      const drawSwapText = (oldT, newT, chg) => {
        if (chg) {
          ctx.save();
          ctx.globalAlpha = clamp(1 - hudU * 1.4, 0, 1);
          ctx.fillStyle = pal.text;
          ctx.fillText(oldT, leftEnd, cy - hudU * 6);
          ctx.globalAlpha = clamp((hudU - 0.15) / 0.85, 0, 1);
          ctx.fillText(newT, leftEnd, cy + (1 - hudU) * 6);
          ctx.restore();
        } else {
          ctx.fillStyle = pal.text;
          ctx.fillText(newT, leftEnd, cy);
        }
        return Math.min(maxTitleW, ctx.measureText(newT).width);
      };
      leftEnd += drawSwapText(yPrev, yName, yChanged) + Math.round(8 * scale);

      if (!sB.bars) {
        ctx.fillStyle = pal.dim;
        ctx.font = `500 ${Math.round(11.5 * scale)}px ${pal.family}`;
        ctx.fillText('vs', leftEnd, cy);
        leftEnd += Math.round(18 * scale);
        ctx.font = `600 ${Math.round(12.5 * scale)}px ${pal.family}`;
        leftEnd += drawSwapText(xPrev, xName, xChanged) + Math.round(10 * scale);
      }
    }

    // Animated setting toggles (laid out right-to-left so they never collide with titles)
    if (ov.toggles !== 'none') {
      const showAll = ov.toggles === 'all';
      const has = k => showAll || changedToggles.has(k);
      const pills = [];
      const basOf = s => (s.priced ? 0 : s.apiOnly ? 2 : 1);
      const scIdx = v => (v === 'log' ? 1 : v === 'toe' ? 2 : 0);
      const pulse = isTrans && rawU < 0.35 ? 1 - rawU / 0.35 : 0;

      if (has('xscale') && !sB.bars) {
        const ramps = ['lin', 'log', 'toe'].map(m => toFrame?.drawing?.ramps?.x?.[m]);
        pills.push({ kind: 'seg', labels: ['LIN', 'LOG', 'TOE'], from: scIdx(sA.xscale), to: scIdx(sB.xscale), accentBorder: true, ramps, segW: Math.round(36 * scale) });
      }
      if (has('yscale')) {
        const ramps = ['lin', 'log', 'toe'].map(m => toFrame?.drawing?.ramps?.y?.[m]);
        pills.push({ kind: 'seg', labels: ['Y:LIN', 'LOG', 'TOE'], from: scIdx(sA.yscale), to: scIdx(sB.yscale), accentBorder: true, ramps, segW: Math.round(40 * scale) });
      }
      if (has('basis')) {
        pills.push({ kind: 'seg', labels: ['Sub', 'Both', 'API'], from: basOf(sA), to: basOf(sB), segW: Math.round(38 * scale) });
      }
      if (has('tier')) {
        const tLabel = sB.tier ? `$${sB.tier}` : 'Top';
        pills.push({ kind: 'chip', text: tLabel, on: sB.tier ? 1 : 0.7, accentFill: true, pulse: sA.tier !== sB.tier ? pulse : 0 });
      }
      if (has('local')) {
        const onA = lA.on ? 1 : 0, onB = lB.on ? 1 : 0;
        const onAmt = isTrans ? lerp(onA, onB, hudU) : onB;
        const rig = (lB.name || 'Local').split(' (')[0];
        pills.push({ kind: 'chip', text: onB ? `Local · ${rig}` : 'Local Off', on: onAmt, dot: true, pulse: onA !== onB ? pulse : 0 });
      }
      if (has('bars')) {
        pills.push({ kind: 'seg', labels: ['Dots', 'Bars'], from: sA.bars ? 1 : 0, to: sB.bars ? 1 : 0, segW: Math.round(42 * scale) });
      }
      if (has('frontier')) {
        pills.push({ kind: 'chip', text: 'Frontier', on: isTrans ? lerp(sA.frontier ? 1 : 0, sB.frontier ? 1 : 0, hudU) : (sB.frontier ? 1 : 0), dot: true, pulse: sA.frontier !== sB.frontier ? pulse : 0 });
      }
      if (has('lines')) {
        pills.push({ kind: 'chip', text: 'Effort', on: isTrans ? lerp(sA.lines ? 1 : 0, sB.lines ? 1 : 0, hudU) : (sB.lines ? 1 : 0), dot: true, pulse: sA.lines !== sB.lines ? pulse : 0 });
      }
      if (has('trim') && !sB.bars) {
        pills.push({ kind: 'chip', text: 'Outliers', on: isTrans ? lerp(sA.trim ? 1 : 0, sB.trim ? 1 : 0, hudU) : (sB.trim ? 1 : 0), dot: true, pulse: sA.trim !== sB.trim ? pulse : 0 });
      }
      if (has('speedTier')) {
        const spIdx = v => (v === 'fast' ? 1 : v === 'ultrafast' ? 2 : 0);
        pills.push({ kind: 'seg', labels: ['Std', 'Fast', 'Ultra'], from: spIdx(fromSnap.speedTier), to: spIdx(toSnap.speedTier), segW: Math.round(38 * scale) });
      }

      // Measure & draw right-aligned
      const gap = Math.round(6 * scale);
      let cursorX = rx + rw - padX;
      for (let i = pills.length - 1; i >= 0; i--) {
        const p = pills[i];
        let pw = 0;
        if (p.kind === 'seg') pw = p.segW * p.labels.length;
        else {
          ctx.font = `600 ${fSz}px ${pal.family}`;
          pw = Math.ceil(ctx.measureText(p.text).width + 20 + (p.dot ? 12 : 0));
        }
        if (cursorX - pw < leftEnd + 6) break;
        cursorX -= pw;
        if (p.kind === 'seg') {
          drawSegPill(ctx, cursorX, barY, pillH, p.labels, p.from, p.to, isTrans ? hudU : 1, pal, dark, {
            segW: p.segW, accentBorder: p.accentBorder, ramps: p.ramps, fontSize: fSz, cursor: ov.cursor, rawU: isTrans ? rawU : 1,
          });
        } else {
          drawChipPill(ctx, cursorX, barY, pillH, p.text, p.on, pal, dark, {
            fontSize: fSz, dot: p.dot, accentFill: p.accentFill, pulse: p.pulse,
          });
        }
        cursorX -= gap;
      }
    }

    // 3) Pane Badge (Split A/B, Wipe A/B — placed cleanly in bottom-right above legend so top-left Pareto frontier stays 100% unobstructed!)
    const hasTracer = ov.splineTracer && compiledCurve && (st.mode === 'cmp-spline' || st.mode === 'cmp-fps' || st.mode === 'cmp-blur');
    const botH = Math.round(28 * scale);
    const botY = ry + rh - botH;
    if (paneBadge && ov.badge && !hasTracer) {
      ctx.save();
      ctx.font = `700 ${Math.round(11 * scale)}px ${pal.family}`;
      const bw = ctx.measureText(paneBadge).width + 18;
      const bh = Math.round(21 * scale);
      const bx = rx + rw - padX - bw, by = botY - bh - Math.round(18 * scale);
      roundRectPath(ctx, bx, by, bw, bh, 11);
      ctx.fillStyle = dark ? 'rgba(18,18,22,0.88)' : 'rgba(255,255,255,0.94)';
      ctx.fill();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(paneBadge, bx + 9, by + bh / 2 + 0.5);
      ctx.restore();
    }

    // 4) Live Mini-Spline Tracer (bottom-right corner in Spline/FPS/Blur compare so top-left frontier stays 100% clear!)
    if (hasTracer) {
      const mw = Math.round(118 * scale), mh = Math.round(66 * scale);
      drawMiniSplineOverlay(ctx, rx + rw - padX - mw, botY - mh - Math.round(18 * scale), mw, mh, compiledCurve, traceU ?? 1, info.tracerLabel || 'Spline', pal, dark);
    }

    // 5) Bottom strip: Lab legend + Step caption (sits cleanly inside bottom strip, never touches X-axis ticks!)
    if (ov.caption && caption) {
      ctx.save();
      ctx.font = `600 ${Math.round(10.5 * scale)}px ${pal.family}`;
      const cw = ctx.measureText(caption).width + 16;
      const ch = Math.round(19 * scale);
      const cx = rx + Math.round((rw - cw) / 2);
      const cy = botY + Math.round((botH - ch) / 2);
      roundRectPath(ctx, cx, cy, cw, ch, 10);
      ctx.fillStyle = dark ? 'rgba(26,26,34,0.92)' : 'rgba(244,244,248,0.95)';
      ctx.fill();
      ctx.strokeStyle = pal.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(caption, cx + cw / 2, cy + ch / 2 + 0.5);
      ctx.restore();
    }

    if (ov.legend && toFrame?.labsShown?.length) {
      ctx.save();
      ctx.font = `500 ${Math.round(10.5 * scale)}px ${pal.family}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      let lx = rx + padX;
      const ly = botY + botH / 2;
      const maxX = (ov.caption && caption) ? rx + Math.round(rw * 0.36) : rx + rw - Math.round(80 * scale);
      for (const item of toFrame.labsShown) {
        const col = dark ? item.c[1] : item.c[0];
        const tw = ctx.measureText(item.lab).width;
        if (lx + tw + 18 > maxX) break;
        ctx.beginPath();
        ctx.arc(lx + 4, ly, 3.5 * scale, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.fillStyle = pal.dim;
        ctx.fillText(item.lab, lx + 11, ly + 0.5);
        lx += tw + 18;
      }
      ctx.restore();
    }

    if (ov.badge) {
      ctx.save();
      ctx.font = `600 ${Math.round(10 * scale)}px ${pal.family}`;
      ctx.fillStyle = pal.dim;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('BenchHub', rx + rw - padX, botY + botH / 2 + 0.5);
      ctx.restore();
    }
    ctx.restore();
  }

  // ---- Multi-Pane Deterministic Scene Session (builds keyframe scenes ONCE, renders N frames at GPU speed!) ----
  function createRenderSession(width, height, opts = {}) {
    const dark = st.theme === 'auto' ? B.darkNow() : st.theme === 'dark';
    const pal = Paint.studio.palette(dark);
    const tl = buildTimeline(st.steps, st.loop);
    const changedToggles = detectChangedToggles(st.steps);
    const mode = st.mode;

    // Define pane layout
    const panes = [];
    if (mode === 'single') {
      panes.push({ id: 'main', rect: { x: 0, y: 0, w: width, h: height }, steps: st.steps, label: '' });
    } else if (mode === 'split-ab') {
      const half = Math.floor(width / 2);
      const stepsB = st.steps.map(s => ({ ...s, snap: makePaneBSnap(s.snap) }));
      const aLbl = st.paneBKind === 'api' ? 'Sub $' : st.paneBKind === 'local' ? (st.steps[0]?.snap.L.on ? 'Local On' : 'Cloud') : 'View A';
      panes.push({ id: 'a', rect: { x: 0, y: 0, w: half, h: height }, steps: st.steps, label: `A · ${aLbl}` });
      panes.push({ id: 'b', rect: { x: half, y: 0, w: width - half, h: height }, steps: stepsB, label: `B · ${paneBTitle(st.steps[0]?.snap)}` });
    } else if (mode === 'wipe-ab') {
      const stepsB = st.steps.map(s => ({ ...s, snap: makePaneBSnap(s.snap) }));
      panes.push({ id: 'a', rect: { x: 0, y: 0, w: width, h: height }, steps: st.steps, label: 'A · Base', wipe: 'left' });
      panes.push({ id: 'b', rect: { x: 0, y: 0, w: width, h: height }, steps: stepsB, label: `B · ${paneBTitle(st.steps[0]?.snap)}`, wipe: 'right' });
    } else if (mode === 'cmp-fps') {
      const list = st.fpsCmp.length ? st.fpsCmp : [60, 120, 240];
      const pw = Math.floor(width / list.length);
      list.forEach((f, i) => {
        panes.push({
          id: `fps${f}`, rect: { x: i * pw, y: 0, w: i === list.length - 1 ? width - i * pw : pw, h: height },
          steps: st.steps, label: `${f} FPS${st.slowMo < 1 ? ` (${st.slowMo}×)` : ''}`,
          simFps: f, tracerLabel: `${f} FPS`,
        });
      });
    } else if (mode === 'cmp-spline') {
      const curves = [
        { name: 'Linear', spec: defaultCurve('linear') },
        { name: 'BenchHub Spring', spec: defaultCurve('spring') },
        { name: 'Custom Spline', spec: null }, // uses step's own edited curve
      ];
      const pw = Math.floor(width / 3);
      curves.forEach((c, i) => {
        panes.push({
          id: `sp${i}`, rect: { x: i * pw, y: 0, w: i === 2 ? width - i * pw : pw, h: height },
          steps: st.steps, label: c.name, overrideCurve: c.spec, tracerLabel: c.name,
        });
      });
    } else if (mode === 'cmp-blur') {
      const blurs = st.blurCmp;
      const pw = Math.floor(width / blurs.length);
      blurs.forEach((bl, i) => {
        panes.push({
          id: `bl${i}`, rect: { x: i * pw, y: 0, w: i === blurs.length - 1 ? width - i * pw : pw, h: height },
          steps: st.steps, label: bl === 0 ? '0× Blur (Sharp)' : `${bl}× Shutter Blur`,
          overrideBlur: bl, tracerLabel: `${bl}× Blur`,
        });
      });
    }

    // Pre-build keyframe scenes & offscreen WebGL2 canvases per pane (DONE ONCE!)
    const builtPanes = panes.map(p => {
      const scale = clamp(p.rect.w / 960, 0.72, 1.25);
      const topH = Math.round(38 * scale), botH = Math.round(28 * scale);
      const chartH = Math.max(80, p.rect.h - topH - botH);
      const margin = { l: Math.round(52 * scale), r: Math.round(16 * scale), t: Math.round(14 * scale), b: Math.round(24 * scale) };
      const frames = p.steps.map(step => B.buildFrameScene(step.snap, p.rect.w, chartH, margin));
      const canvas = Paint.studio.createCanvas(p.rect.w, chartH, 1);
      const canvasAlt = Paint.studio.createCanvas(p.rect.w, chartH, 1);
      return { ...p, topH, botH, chartH, frames, canvas, canvasAlt, mountedKey: '' };
    });

    const master = document.createElement('canvas');
    master.width = width;
    master.height = height;
    const mctx = master.getContext('2d', { alpha: false, willReadFrequently: !!opts.willReadFrequently });

    function renderAt(tSec, exportFps) {
      mctx.fillStyle = pal.bg;
      mctx.fillRect(0, 0, width, height);

      const hit = segAtTime(tl, tSec);
      if (!hit) return master;
      const { seg, localT } = hit;
      const isTrans = seg.kind === 'trans';

      for (const p of builtPanes) {
        // In FPS comparison mode, quantize each pane's sample clock to its simulated FPS!
        const paneFps = p.simFps ?? exportFps;
        const qLocalT = p.simFps ? Math.floor(localT * p.simFps + 1e-6) / p.simFps : localT;
        const fromF = p.frames[seg.fromIdx], toF = p.frames[seg.toIdx];
        const fromSnap = p.steps[seg.fromIdx].snap, toSnap = p.steps[seg.toIdx].snap;

        const rawCurve = p.overrideCurve ?? seg.step.curve;
        const compiled = Paint.studio.compileCurve(curveForCompile(rawCurve, seg.dur));
        const blurAmt = p.overrideBlur !== undefined ? p.overrideBlur : st.blur;
        const shutterSec = isTrans && blurAmt > 0 ? (1 / Math.max(10, paneFps)) * blurAmt : 0;

        // Mount transition pair only when seg changes!
        const mKey = `${seg.kind}|${seg.fromIdx}|${seg.toIdx}`;
        if (p.mountedKey !== mKey) {
          p.mountedKey = mKey;
          if (toF.kind === 'dots') {
            Paint.studio.mountScene(p.canvas, toF.drawing, isTrans && fromF.kind === 'dots' ? fromF.drawing : null);
          } else {
            Paint.studio.mountBars(p.canvas, toF.scene, isTrans && fromF.kind === 'bars' ? fromF.scene : null);
          }
          if (isTrans && fromF.kind !== toF.kind) {
            if (fromF.kind === 'dots') Paint.studio.mountScene(p.canvasAlt, fromF.drawing, null);
            else Paint.studio.mountBars(p.canvasAlt, fromF.scene, null);
          }
        }

        const tHead = isTrans ? clamp(qLocalT, 0, seg.dur) : seg.dur;
        const tTail = isTrans ? Math.max(0, tHead - shutterSec) : seg.dur;
        const settled = !isTrans || tTail >= seg.dur;
        const ov = {
          tHead, tTail, shutterSec, settled, dpr: 1, dark,
          curve: compiled,
          labelScale: st.overlays.labelBoost ? 1.14 : 1.0,
          propStep: isTrans ? clamp(compiled.marks.eval(tHead), 0, 1) : 1,
        };

        if (toF.kind === 'dots') Paint.studio.renderSceneAt(p.canvas, ov);
        else Paint.studio.renderBarsAt(p.canvas, ov);

        // Clip for wipe-ab mode
        mctx.save();
        if (p.wipe) {
          const wipeU = isTrans ? compiled.marks.eval(tHead) : (seg.toIdx % 2 === 0 ? 0.5 : 0.5);
          const splitX = Math.round(width * (isTrans ? lerp(0.18, 0.82, 0.5 + 0.5 * Math.sin((tSec / Math.max(0.5, tl.totalSec)) * Math.PI * 2)) : 0.5));
          p._splitX = splitX;
          mctx.beginPath();
          if (p.wipe === 'left') mctx.rect(0, 0, splitX, height);
          else mctx.rect(splitX, 0, width - splitX, height);
          mctx.clip();
        }

        // Fill pane background
        mctx.fillStyle = pal.bg;
        mctx.fillRect(p.rect.x, p.rect.y, p.rect.w, p.rect.h);

        // Crossfade smoothly when transitioning Dots <-> Bars
        if (isTrans && fromF.kind !== toF.kind) {
          const u = clamp(compiled.marks.eval(tHead), 0, 1);
          if (fromF.kind === 'dots') Paint.studio.renderSceneAt(p.canvasAlt, { ...ov, settled: true });
          else Paint.studio.renderBarsAt(p.canvasAlt, { ...ov, settled: true });
          mctx.save();
          mctx.globalAlpha = 1 - u;
          mctx.drawImage(p.canvasAlt, p.rect.x, p.rect.y + p.topH, p.rect.w, p.chartH);
          mctx.globalAlpha = u;
          mctx.drawImage(p.canvas, p.rect.x, p.rect.y + p.topH, p.rect.w, p.chartH);
          mctx.restore();
        } else {
          mctx.drawImage(p.canvas, p.rect.x, p.rect.y + p.topH, p.rect.w, p.chartH);
        }

        // Draw crisp Canvas HUD & Animated Setting Toggles
        const hudU = isTrans ? compiled.hud.eval(tHead) : 1;
        const rawU = isTrans ? clamp(tHead / seg.dur, 0, 1) : 1;
        const diff = B.describeDiff(fromSnap, toSnap);
        const cap = seg.step.caption || (isTrans ? diff.summary : '');
        drawPaneHUD(mctx, p.rect, {
          fromSnap, toSnap, fromFrame: fromF, toFrame: toF,
          hudU, rawU, isTrans, changedToggles, pal, dark,
          paneBadge: p.label, caption: cap,
          compiledCurve: compiled, traceU: rawU, tracerLabel: p.tracerLabel || p.label,
        }, { overlays: st.overlays });
        mctx.restore();
      }

      // Draw crisp pane dividers
      if (builtPanes.length > 1) {
        mctx.save();
        mctx.fillStyle = pal.accent;
        if (mode === 'wipe-ab') {
          const sx = builtPanes[0]._splitX ?? Math.round(width / 2);
          mctx.fillRect(sx - 1, 0, 2, height);
          mctx.beginPath();
          mctx.arc(sx, height / 2, 11, 0, Math.PI * 2);
          mctx.fill();
          mctx.fillStyle = pal.bg;
          mctx.font = `700 11px ${pal.family}`;
          mctx.textAlign = 'center';
          mctx.textBaseline = 'middle';
          mctx.fillText('⇄', sx, height / 2 + 0.5);
        } else {
          mctx.fillStyle = pal.line;
          for (let i = 1; i < builtPanes.length; i++) mctx.fillRect(builtPanes[i].rect.x, 0, 1, height);
        }
        mctx.restore();
      }

      return master;
    }

    function dispose() {
      for (const p of builtPanes) {
        Paint.studio.disposeCanvas(p.canvas);
        Paint.studio.disposeCanvas(p.canvasAlt);
      }
    }

    return { master, mctx, tl, pal, dark, renderAt, dispose };
  }

  // =========================================================================
  // PURE-JS STREAMING ENCODERS (MP4 H.264, WebM VP9/AV1, Animated WebP, GIF89a)
  // =========================================================================

  // ---- 1) Pure-JS Fast-Start ISO-BMFF MP4 Muxer (ftyp + moov + mdat) ----
  function buildMP4(samples, { width, height, timescale, avcC }) {
    const u32 = v => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
    const u16 = v => new Uint8Array([(v >>> 8) & 255, v & 255]);
    const str = s => new Uint8Array([...s].map(c => c.charCodeAt(0)));
    const cat = (...arrs) => {
      let n = 0; for (const a of arrs) n += a.length;
      const out = new Uint8Array(n); let o = 0;
      for (const a of arrs) { out.set(a, o); o += a.length; }
      return out;
    };
    const box = (type, ...parts) => {
      const body = cat(...parts);
      return cat(u32(body.length + 8), str(type), body);
    };
    const fullBox = (type, ver, flags, ...parts) => box(type, new Uint8Array([ver, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255]), ...parts);

    const totalDur = samples.reduce((s, x) => s + x.dur, 0) || 1;
    const ftyp = box('ftyp', str('isom'), u32(0x200), str('isomiso2avc1mp41'));

    // Build stts (RLE durations), stss (sync/key frames), stsz (sample sizes)
    const sttsRuns = [];
    for (const s of samples) {
      const d = Math.max(1, Math.round(s.dur));
      if (sttsRuns.length && sttsRuns[sttsRuns.length - 1].d === d) sttsRuns[sttsRuns.length - 1].n++;
      else sttsRuns.push({ n: 1, d });
    }
    const sttsData = new Uint8Array(4 + sttsRuns.length * 8);
    const sttsV = new DataView(sttsData.buffer);
    sttsV.setUint32(0, sttsRuns.length);
    sttsRuns.forEach((r, i) => { sttsV.setUint32(4 + i * 8, r.n); sttsV.setUint32(8 + i * 8, r.d); });

    const syncs = [];
    samples.forEach((s, i) => { if (s.key) syncs.push(i + 1); });
    const stssData = new Uint8Array(4 + syncs.length * 4);
    const stssV = new DataView(stssData.buffer);
    stssV.setUint32(0, syncs.length);
    syncs.forEach((idx, i) => stssV.setUint32(4 + i * 4, idx));

    const stszData = new Uint8Array(8 + samples.length * 4);
    const stszV = new DataView(stszData.buffer);
    stszV.setUint32(0, 0);
    stszV.setUint32(4, samples.length);
    samples.forEach((s, i) => stszV.setUint32(8 + i * 4, s.data.length));

    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1));
    const colr = box('colr', str('nclx'), u16(1), u16(1), u16(1), new Uint8Array([0x00])); // BT.709
    const avcCBox = box('avcC', avcC);
    const avc1 = box('avc1',
      new Uint8Array(6), u16(1), new Uint8Array(16),
      u16(width), u16(height),
      u32(0x00480000), u32(0x00480000), u32(0), u16(1),
      new Uint8Array(32), u16(0x0018), u16(0xffff),
      avcCBox, colr
    );
    const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

    const makeMoov = mdatDataOffset => {
      const stco = fullBox('stco', 0, 0, u32(1), u32(mdatDataOffset));
      const stbl = box('stbl', stsd, fullBox('stts', 0, 0, sttsData), fullBox('stss', 0, 0, stssData), stsc, fullBox('stsz', 0, 0, stszData), stco);
      const dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1));
      const dinf = box('dinf', dref);
      const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));
      const minf = box('minf', vmhd, dinf, stbl);
      const hdlr = fullBox('hdlr', 0, 0, u32(0), str('vide'), new Uint8Array(12), str('VideoHandler\0'));
      const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(totalDur), u16(0x55c4), u16(0));
      const mdia = box('mdia', mdhd, hdlr, minf);
      const mat = cat(u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000));
      const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(totalDur), new Uint8Array(8), u16(0), u16(0), u16(0), u16(0), mat, u32(width << 16), u32(height << 16));
      const trak = box('trak', tkhd, mdia);
      const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(timescale), u32(totalDur), u32(0x00010000), u16(0x0100), new Uint8Array(10), mat, new Uint8Array(24), u32(2));
      return box('moov', mvhd, trak);
    };

    // Fast-start: ftyp -> moov -> mdat (compute exact mdat payload offset!)
    const moovProbe = makeMoov(0);
    const mdatOffset = ftyp.length + moovProbe.length + 8;
    const moov = makeMoov(mdatOffset);
    let mdatPayload = 0;
    for (const s of samples) mdatPayload += s.data.length;
    const mdatHead = cat(u32(mdatPayload + 8), str('mdat'));
    return new Blob([ftyp, moov, mdatHead, ...samples.map(s => s.data)], { type: 'video/mp4' });
  }

  // ---- 2) Pure-JS WebM (VP9 / AV1 / VP8) EBML Muxer ----
  function buildWebM(samples, { width, height, codecId, durationMs }) {
    const uBytes = (v, n) => { const a = new Uint8Array(n); for (let i = n - 1; i >= 0; i--) { a[i] = v & 255; v = Math.floor(v / 256); } return a; };
    const vint = len => {
      let n = 1;
      while (len >= Math.pow(2, 7 * n) - 1) n++;
      const a = uBytes(len, n);
      a[0] |= 1 << (8 - n);
      return a;
    };
    const cat = (...arrs) => {
      let n = 0; for (const a of arrs) n += a.length;
      const out = new Uint8Array(n); let o = 0;
      for (const a of arrs) { out.set(a, o); o += a.length; }
      return out;
    };
    const idB = id => {
      const b = [];
      for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v & 255);
      return new Uint8Array(b);
    };
    const el = (id, data) => cat(idB(id), vint(data.length), data);
    const elU = (id, v) => {
      let n = 1; while (v >= Math.pow(2, 8 * n)) n++;
      return el(id, uBytes(v, n));
    };
    const elS = (id, s) => el(id, new Uint8Array([...s].map(c => c.charCodeAt(0))));
    const elF64 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return el(id, b); };

    // TimecodeScale = 100,000 ns (0.1 ms) -> exact sub-ms 240 FPS timestamps!
    const TC_SCALE = 100000;
    const ebml = el(0x1A45DFA3, cat(
      elU(0x4286, 1), elU(0x42F7, 1), elU(0x42F2, 4), elU(0x42F3, 8),
      elS(0x4282, 'webm'), elU(0x4287, 4), elU(0x4285, 2)
    ));
    const info = el(0x1549A966, cat(
      elU(0x2AD7B1, TC_SCALE),
      elF64(0x4489, Math.max(1, durationMs * 10)),
      elS(0x4D80, 'BenchHub'), elS(0x5741, 'BenchHub Studio')
    ));
    const video = el(0xE0, cat(elU(0xB0, width), elU(0xBA, height)));
    const trackEntry = el(0xAE, cat(
      elU(0xD7, 1), elU(0x73C5, 1), elU(0x83, 1),
      elS(0x86, codecId), video
    ));
    const tracks = el(0x1654AE6B, trackEntry);

    // Group into <= 2.5s clusters (max signed int16 = 32767 * 0.1ms = 3.27s)
    const clusters = [];
    let cBlocks = [], cStart = 0;
    const flushCluster = () => {
      if (!cBlocks.length) return;
      clusters.push(el(0x1F43B675, cat(elU(0xE7, cStart), ...cBlocks)));
      cBlocks = [];
    };
    for (const s of samples) {
      const tc = Math.round(s.tsMs * 10);
      if (cBlocks.length && (tc - cStart > 25000 || (s.key && tc - cStart > 10000))) flushCluster();
      if (!cBlocks.length) cStart = tc;
      const rel = clamp(tc - cStart, -32768, 32767);
      const hdr = new Uint8Array([0x81, (rel >> 8) & 255, rel & 255, s.key ? 0x80 : 0x00]);
      cBlocks.push(el(0xA3, cat(hdr, s.data)));
    }
    flushCluster();
    const segBody = cat(info, tracks, ...clusters);
    const segment = cat(idB(0x18538067), vint(segBody.length), segBody);
    return new Blob([ebml, segment], { type: 'video/webm' });
  }

  // ---- 3) Pure-JS Animated WebP RIFF (VP8X + ANIM + ANMF) Muxer ----
  function extractWebPFramePayload(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    const chunks = [];
    let off = 12; // skip RIFF + size + WEBP
    while (off + 8 <= u8.length) {
      const fourcc = String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
      const sz = dv.getUint32(off + 4, true);
      const end = off + 8 + sz + (sz & 1);
      if (fourcc === 'VP8 ' || fourcc === 'VP8L' || fourcc === 'ALPH') chunks.push(u8.subarray(off, Math.min(u8.length, end)));
      off = end;
    }
    return chunks;
  }

  function buildAnimatedWebP(frames, width, height) {
    const u24 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255];
    const chunk = (fourcc, body) => {
      const pad = body.length & 1;
      const out = new Uint8Array(8 + body.length + pad);
      for (let i = 0; i < 4; i++) out[i] = fourcc.charCodeAt(i);
      new DataView(out.buffer).setUint32(4, body.length, true);
      out.set(body, 8);
      return out;
    };
    // VP8X: animation flag (0x02) + alpha flag (0x10)
    const vp8x = chunk('VP8X', new Uint8Array([0x12, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]));
    const anim = chunk('ANIM', new Uint8Array([0, 0, 0, 255, 0, 0])); // BGRA + infinite loop (0)
    const anmfs = frames.map(f => {
      let pLen = 0; for (const c of f.payload) pLen += c.length;
      const body = new Uint8Array(16 + pLen);
      body.set([
        ...u24(f.x >> 1), ...u24(f.y >> 1),
        ...u24(f.w - 1), ...u24(f.h - 1),
        ...u24(Math.max(10, Math.round(f.durMs))),
        f.blend ? 0x00 : 0x02, // bit1=1 -> do not blend (overwrite rect cleanly), bit0=0 -> keep canvas
      ], 0);
      let o = 16;
      for (const c of f.payload) { body.set(c, o); o += c.length; }
      return chunk('ANMF', body);
    });
    let total = 4 + vp8x.length + anim.length;
    for (const a of anmfs) total += a.length;
    const hdr = new Uint8Array(12);
    hdr.set([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]); // RIFF....WEBP
    new DataView(hdr.buffer).setUint32(4, total, true);
    return new Blob([hdr, vp8x, anim, ...anmfs], { type: 'image/webp' });
  }

  // ---- 4) Streaming Optimized GIF89a Web Worker (Locked Palette + Dirty-Rect + Hold Compression + LZW) ----
  const GIF_WORKER_SRC = `
    let W = 0, H = 0, quality = 'crisp', pal = null, lut = null;
    let prevIdx = null, outChunks = [], pending = null;
    const TRANS = 255;

    function buildPalette(seedRGB, sampleRGBA) {
      // Reserve index 255 for transparency; fill 0..254 with BenchHub seeds + sampled frame histogram
      const cols = [];
      const seen = new Set();
      const pushCol = (r, g, b) => {
        if (cols.length >= 255) return;
        const k = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
        if (seen.has(k)) return;
        seen.add(k);
        cols.push([r, g, b]);
      };
      for (const c of seedRGB) pushCol(c[0], c[1], c[2]);
      // Count 5-bit RGB histogram from sample frame to fill remaining slots with exact dominant colors
      const hist = new Uint32Array(32768);
      for (let i = 0; i < sampleRGBA.length; i += 4) {
        const k = ((sampleRGBA[i] >> 3) << 10) | ((sampleRGBA[i + 1] >> 3) << 5) | (sampleRGBA[i + 2] >> 3);
        hist[k]++;
      }
      const buckets = [];
      for (let k = 0; k < 32768; k++) if (hist[k] > 0) buckets.push([hist[k], k]);
      buckets.sort((a, b) => b[0] - a[0]);
      for (let i = 0; i < buckets.length && cols.length < 255; i++) {
        const k = buckets[i][1];
        pushCol(((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4);
      }
      while (cols.length < 256) cols.push([0, 0, 0]);
      pal = new Uint8Array(768);
      for (let i = 0; i < 256; i++) { pal[i * 3] = cols[i][0]; pal[i * 3 + 1] = cols[i][1]; pal[i * 3 + 2] = cols[i][2]; }
      // Build O(1) 32x32x32 RGB -> palette index lookup table
      lut = new Uint8Array(32768);
      const nPal = Math.min(255, cols.length);
      for (let r = 0; r < 32; r++) {
        const R = r * 8 + 4;
        for (let g = 0; g < 32; g++) {
          const G = g * 8 + 4;
          for (let b = 0; b < 32; b++) {
            const B = b * 8 + 4;
            let best = 0, bestD = 1e9;
            for (let i = 0; i < nPal; i++) {
              const dr = R - pal[i * 3], dg = G - pal[i * 3 + 1], db = B - pal[i * 3 + 2];
              const d = dr * dr * 2 + dg * dg * 4 + db * db;
              if (d < bestD) { bestD = d; best = i; if (d === 0) break; }
            }
            lut[(r << 10) | (g << 5) | b] = best;
          }
        }
      }
    }

    function lzwEncode(indices) {
      const minCode = 8, clearCode = 256, eoiCode = 257;
      const out = [minCode];
      let sub = new Uint8Array(256), subLen = 0;
      let bitBuf = 0, bitCnt = 0;
      const emitByte = b => {
        sub[subLen++] = b;
        if (subLen === 255) { out.push(255); for (let i = 0; i < 255; i++) out.push(sub[i]); subLen = 0; }
      };
      const emitCode = (code, bits) => {
        bitBuf |= code << bitCnt;
        bitCnt += bits;
        while (bitCnt >= 8) { emitByte(bitBuf & 255); bitBuf >>>= 8; bitCnt -= 8; }
      };
      // Open-addressing hash table for super-fast LZW (8192 slots)
      const HSIZE = 8192, HMASK = 8191;
      const hKey = new Int32Array(HSIZE), hVal = new Int16Array(HSIZE);
      let codeBits = 9, nextCode = 258;
      const reset = () => { hKey.fill(-1); codeBits = 9; nextCode = 258; };
      reset();
      emitCode(clearCode, codeBits);
      if (!indices.length) {
        emitCode(eoiCode, codeBits);
        if (bitCnt > 0) emitByte(bitBuf & 255);
        if (subLen > 0) { out.push(subLen); for (let i = 0; i < subLen; i++) out.push(sub[i]); }
        out.push(0);
        return new Uint8Array(out);
      }
      let prefix = indices[0];
      for (let i = 1; i < indices.length; i++) {
        const k = indices[i];
        const key = (prefix << 8) | k;
        let slot = ((prefix << 5) ^ k) & HMASK;
        let found = -1;
        while (hKey[slot] !== -1) {
          if (hKey[slot] === key) { found = hVal[slot]; break; }
          slot = (slot + 1) & HMASK;
        }
        if (found !== -1) {
          prefix = found;
        } else {
          emitCode(prefix, codeBits);
          if (nextCode < 4096) {
            hKey[slot] = key;
            hVal[slot] = nextCode++;
            if (nextCode > (1 << codeBits) && codeBits < 12) codeBits++;
          } else {
            emitCode(clearCode, codeBits);
            reset();
          }
          prefix = k;
        }
      }
      emitCode(prefix, codeBits);
      emitCode(eoiCode, codeBits);
      if (bitCnt > 0) emitByte(bitBuf & 255);
      if (subLen > 0) { out.push(subLen); for (let i = 0; i < subLen; i++) out.push(sub[i]); }
      out.push(0);
      return new Uint8Array(out);
    }

    function flushPending() {
      if (!pending) return;
      const { x, y, w, h, pixels, delayCs, hasTrans } = pending;
      const d = Math.max(2, Math.min(65535, Math.round(delayCs)));
      // Graphic Control Extension (disposal=1 keep previous, transparent flag if diff frame)
      const gce = new Uint8Array([0x21, 0xF9, 0x04, hasTrans ? 0x05 : 0x04, d & 255, (d >> 8) & 255, TRANS, 0x00]);
      const idesc = new Uint8Array([0x2C, x & 255, (x >> 8) & 255, y & 255, (y >> 8) & 255, w & 255, (w >> 8) & 255, h & 255, (h >> 8) & 255, 0x00]);
      const lzw = lzwEncode(pixels);
      outChunks.push(gce, idesc, lzw);
      pending = null;
    }

    onmessage = e => {
      const msg = e.data;
      if (msg.cmd === 'init') {
        W = msg.w; H = msg.h; quality = msg.quality || 'crisp';
        pal = null; lut = null; prevIdx = null; outChunks = []; pending = null;
        postMessage({ ok: true });
      } else if (msg.cmd === 'frame') {
        const rgba = new Uint8Array(msg.rgba);
        const delayCs = msg.delayCs;
        if (!pal) {
          buildPalette(msg.seedRGB, rgba);
          // GIF89a header + Logical Screen Descriptor + Global Color Table + NETSCAPE2.0 loop
          const hdr = new Uint8Array([
            0x47,0x49,0x46,0x38,0x39,0x61,
            W & 255, (W >> 8) & 255, H & 255, (H >> 8) & 255,
            0xF7, 0x00, 0x00,
          ]);
          const netscape = new Uint8Array([0x21,0xFF,0x0B, 0x4E,0x45,0x54,0x53,0x43,0x41,0x50,0x45,0x32,0x2E,0x30, 0x03,0x01,0x00,0x00,0x00]);
          outChunks.push(hdr, pal, netscape);
        }
        const total = W * H;
        const cur = new Uint8Array(total);
        // Quantize frame via O(1) 5-bit RGB LUT (with optional ordered gentle dither on compact mode)
        if (quality === 'compact') {
          for (let y = 0, p = 0; y < H; y++) {
            for (let x = 0; x < W; x++, p++) {
              const o = p * 4;
              const bayer = (((x & 1) << 1) | (y & 1)) * 2 - 3;
              const r = rgba[o] + bayer, g = rgba[o + 1] + bayer, b = rgba[o + 2] + bayer;
              const cr = r < 0 ? 0 : r > 255 ? 255 : r;
              const cg = g < 0 ? 0 : g > 255 ? 255 : g;
              const cb = b < 0 ? 0 : b > 255 ? 255 : b;
              cur[p] = lut[((cr >> 3) << 10) | ((cg >> 3) << 5) | (cb >> 3)];
            }
          }
        } else {
          for (let p = 0, o = 0; p < total; p++, o += 4) {
            cur[p] = lut[((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3)];
          }
        }

        if (!prevIdx) {
          prevIdx = cur;
          pending = { x: 0, y: 0, w: W, h: H, pixels: cur.slice(), delayCs, hasTrans: false };
        } else {
          // Dirty-rect bounding box + transparency diffing
          let minX = W, minY = H, maxX = -1, maxY = -1;
          for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < W; x++) {
              const p = row + x;
              if (cur[p] !== prevIdx[p]) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
          }
          if (maxX < minX) {
            // Identical frame (hold!) -> merge delay directly into previous frame (0 extra bytes!)
            if (pending) pending.delayCs += delayCs;
          } else {
            flushPending();
            const dw = maxX - minX + 1, dh = maxY - minY + 1;
            const sub = new Uint8Array(dw * dh);
            let k = 0;
            for (let y = minY; y <= maxY; y++) {
              const row = y * W;
              for (let x = minX; x <= maxX; x++, k++) {
                const p = row + x;
                sub[k] = cur[p] === prevIdx[p] ? TRANS : cur[p];
              }
            }
            prevIdx = cur;
            pending = { x: minX, y: minY, w: dw, h: dh, pixels: sub, delayCs, hasTrans: true };
          }
        }
        postMessage({ frameDone: true });
      } else if (msg.cmd === 'finish') {
        flushPending();
        outChunks.push(new Uint8Array([0x3B])); // GIF Trailer
        const blob = new Blob(outChunks, { type: 'image/gif' });
        outChunks = []; prevIdx = null;
        postMessage({ done: true, blob });
      }
    };
  `;

  function buildGifSeedColors(pal, dark) {
    const parseCss = css => {
      const m = /#([0-9a-f]{6})/i.exec(css);
      if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
      const n = String(css).match(/\d+/g);
      return n && n.length >= 3 ? [+n[0], +n[1], +n[2]] : [128, 128, 128];
    };
    const bg = parseCss(pal.bg), tx = parseCss(pal.text), dm = parseCss(pal.dim), gr = parseCss(pal.grid), ac = parseCss(pal.accent);
    const out = [bg, tx, dm, gr, ac, [255, 255, 255], [0, 0, 0]];
    // Add smooth 8-step anti-alias ramps between bg and text / dim / accent so UI text NEVER dithers!
    for (const target of [tx, dm, ac]) {
      for (let i = 1; i <= 7; i++) {
        const f = i / 8;
        out.push([Math.round(lerp(bg[0], target[0], f)), Math.round(lerp(bg[1], target[1], f)), Math.round(lerp(bg[2], target[2], f))]);
      }
    }
    for (const css of B.allColors()) out.push(parseCss(css));
    return out;
  }

  // ---- Build Schedule of Frames (with Smart Hold Deduplication!) ----
  function buildFrameSchedule(tl, fps, compressHolds) {
    const dt = 1 / fps;
    const frames = [];
    for (const seg of tl.segs) {
      if (seg.kind === 'hold' && compressHolds) {
        // Single hold frame covering the full pause duration (zero duplicate frames for GIF/WebP!)
        frames.push({ tSec: seg.start, durSec: seg.dur, key: true, reuse: false });
      } else {
        const n = Math.max(1, Math.round(seg.dur * fps));
        for (let i = 0; i < n; i++) {
          // For MP4/WebM holds: render WebGL2 ONCE on i===0, reuse identical master canvas on i>0 (100x faster!)
          frames.push({ tSec: seg.start + i * dt, durSec: dt, key: i === 0, reuse: seg.kind === 'hold' && i > 0 });
        }
      }
    }
    return frames;
  }

  // ---- Main Streaming Export Pipeline ----
  async function runExport(onProgress) {
    if (!st.steps.length) throw new Error('Add at least one keyframe first.');
    const [rawW, rawH] = st.res.split('x').map(Number);
    // H.264 / VP9 require even dimensions
    const width = rawW & ~1, height = rawH & ~1;
    const fmt = st.format;
    const slowFactor = (st.mode === 'cmp-fps' || (fmt === 'gif' && st.gifMode === 'slowmo')) ? (fmt === 'gif' && st.gifMode === 'slowmo' ? 50 / st.fps : st.slowMo) : 1;
    const sampleFps = fmt === 'gif' && st.gifMode === 'realtime' ? 50 : st.fps;
    const session = createRenderSession(width, height, { willReadFrequently: fmt === 'gif' || fmt === 'webp' });
    const t0 = performance.now();

    try {
      // 1) MP4 (H.264) or WebM (VP9 / AV1) via WebCodecs VideoEncoder
      if (fmt === 'mp4' || fmt === 'webm') {
        if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
          throw new Error('WebCodecs VideoEncoder is unavailable in this browser. Switch to WebP or GIF.');
        }
        const candidates = fmt === 'mp4'
          ? ['avc1.64003c', 'avc1.640034', 'avc1.640033', 'avc1.640032', 'avc1.64002a', 'avc1.4d0033', 'avc1.4d002a', 'avc1.42002a']
          : ['vp09.00.51.08', 'vp09.00.41.08', 'vp09.00.31.08', 'vp8'];
        const pxPerSec = width * height * sampleFps;
        const brMult = st.bitrate === 'high' ? 0.16 : st.bitrate === 'compact' ? 0.055 : 0.095;
        const bitrate = clamp(Math.round(pxPerSec * brMult), 800_000, 18_000_000);

        let chosen = null;
        for (const codec of candidates) {
          const cfg = {
            codec, width, height, framerate: sampleFps, bitrate,
            bitrateMode: 'variable',
            ...(fmt === 'mp4' ? { avc: { format: 'avc' } } : {}),
          };
          try {
            const sup = await VideoEncoder.isConfigSupported(cfg);
            if (sup.supported) { chosen = cfg; break; }
          } catch {}
        }
        if (!chosen) throw new Error(`No supported ${fmt.toUpperCase()} VideoEncoder codec at ${width}×${height} @ ${sampleFps} FPS.`);

        const frames = buildFrameSchedule(session.tl, sampleFps, false);
        const samples = [];
        let avcC = null;
        const timescale = 240000; // divides 50, 60, 120, 240 cleanly with zero drift!
        let encErr = null;

        const encoder = new VideoEncoder({
          output: (chunk, meta) => {
            if (meta?.decoderConfig?.description && !avcC) avcC = new Uint8Array(meta.decoderConfig.description);
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            samples.push({
              data,
              key: chunk.type === 'key',
              tsMs: chunk.timestamp / 1000,
              dur: Math.max(1, Math.round(((chunk.duration || (1e6 / sampleFps)) / 1e6) * timescale)),
            });
          },
          error: e => { encErr = e; },
        });
        encoder.configure(chosen);

        let tsUs = 0;
        const outDtUs = Math.round(1e6 / (sampleFps * slowFactor));
        for (let i = 0; i < frames.length; i++) {
          if (st.cancelExport) { encoder.close(); return null; }
          if (encErr) throw encErr;
          const f = frames[i];
          if (!f.reuse) session.renderAt(f.tSec, st.fps);
          const vf = new VideoFrame(session.master, { timestamp: tsUs, duration: outDtUs });
          const isKey = i === 0 || (i % Math.max(sampleFps * 2, 60) === 0);
          encoder.encode(vf, { keyFrame: isKey });
          vf.close();
          tsUs += outDtUs;
          while (encoder.encodeQueueSize > 8 && !encErr && !st.cancelExport) {
            await new Promise(r => setTimeout(r, 4));
          }
          if (i % 6 === 0 || i === frames.length - 1) {
            onProgress((i + 1) / frames.length, `Encoding ${fmt.toUpperCase()} · frame ${i + 1}/${frames.length}`);
            await new Promise(r => setTimeout(r, 0));
          }
        }
        await encoder.flush();
        encoder.close();
        if (encErr) throw encErr;

        let blob;
        if (fmt === 'mp4') {
          if (!avcC) throw new Error('Encoder did not emit avcC decoder config.');
          blob = buildMP4(samples, { width, height, timescale, avcC });
        } else {
          const codecId = chosen.codec.startsWith('av01') ? 'V_AV1' : chosen.codec.startsWith('vp09') ? 'V_VP9' : 'V_VP8';
          blob = buildWebM(samples, { width, height, codecId, durationMs: tsUs / 1000 });
        }
        return { blob, ext: fmt, mime: blob.type, width, height, fps: Math.round(sampleFps * slowFactor), frames: samples.length, elapsedMs: performance.now() - t0 };
      }

      // 2) Animated WebP (dirty-rect cropped RIFF ANIM/ANMF)
      if (fmt === 'webp') {
        const frames = buildFrameSchedule(session.tl, sampleFps, true);
        const webpFrames = [];
        const q = st.bitrate === 'high' ? 0.94 : st.bitrate === 'compact' ? 0.78 : 0.88;
        const cropCanvas = document.createElement('canvas');
        const cropCtx = cropCanvas.getContext('2d', { alpha: false });
        let prevData = null;

        for (let i = 0; i < frames.length; i++) {
          if (st.cancelExport) return null;
          const f = frames[i];
          session.renderAt(f.tSec, st.fps);
          const curData = session.mctx.getImageData(0, 0, width, height).data;
          let rx = 0, ry = 0, rw = width, rh = height;
          if (prevData) {
            let minX = width, minY = height, maxX = -1, maxY = -1;
            for (let y = 0; y < height; y++) {
              const row = y * width * 4;
              for (let x = 0; x < width; x++) {
                const o = row + x * 4;
                if (curData[o] !== prevData[o] || curData[o + 1] !== prevData[o + 1] || curData[o + 2] !== prevData[o + 2]) {
                  if (x < minX) minX = x; if (x > maxX) maxX = x;
                  if (y < minY) minY = y; if (y > maxY) maxY = y;
                }
              }
            }
            if (maxX < minX) {
              // Identical frame -> merge duration!
              webpFrames[webpFrames.length - 1].durMs += (f.durSec / slowFactor) * 1000;
              continue;
            }
            // WebP ANMF x, y MUST be even
            rx = minX & ~1; ry = minY & ~1;
            rw = Math.min(width - rx, maxX - rx + 1);
            rh = Math.min(height - ry, maxY - ry + 1);
          }
          prevData = new Uint8ClampedArray(curData);
          if (cropCanvas.width !== rw || cropCanvas.height !== rh) { cropCanvas.width = rw; cropCanvas.height = rh; }
          cropCtx.drawImage(session.master, rx, ry, rw, rh, 0, 0, rw, rh);
          const singleBlob = await new Promise(res => cropCanvas.toBlob(res, 'image/webp', q));
          const payload = extractWebPFramePayload(await singleBlob.arrayBuffer());
          webpFrames.push({ x: rx, y: ry, w: rw, h: rh, durMs: (f.durSec / slowFactor) * 1000, blend: false, payload });
          if (i % 3 === 0 || i === frames.length - 1) {
            onProgress((i + 1) / frames.length, `Encoding Animated WebP · frame ${i + 1}/${frames.length}`);
            await new Promise(r => setTimeout(r, 0));
          }
        }
        const blob = buildAnimatedWebP(webpFrames, width, height);
        return { blob, ext: 'webp', mime: 'image/webp', width, height, fps: sampleFps, frames: webpFrames.length, elapsedMs: performance.now() - t0 };
      }

      // 3) Streaming Optimized GIF89a in inline Web Worker
      const frames = buildFrameSchedule(session.tl, sampleFps, true);
      const workerBlob = new Blob([GIF_WORKER_SRC], { type: 'application/javascript' });
      const workerUrl = URL.createObjectURL(workerBlob);
      const worker = new Worker(workerUrl);
      const sendW = (msg, transfer = []) => new Promise((resolve, reject) => {
        worker.onmessage = e => resolve(e.data);
        worker.onerror = reject;
        worker.postMessage(msg, transfer);
      });
      try {
        await sendW({ cmd: 'init', w: width, h: height, quality: st.gifQuality });
        const seedRGB = buildGifSeedColors(session.pal, session.dark);
        for (let i = 0; i < frames.length; i++) {
          if (st.cancelExport) { worker.terminate(); URL.revokeObjectURL(workerUrl); return null; }
          const f = frames[i];
          session.renderAt(f.tSec, st.fps);
          const img = session.mctx.getImageData(0, 0, width, height);
          const delayCs = Math.max(2, Math.round((f.durSec / slowFactor) * 100));
          await sendW({ cmd: 'frame', rgba: img.data.buffer, delayCs, seedRGB: i === 0 ? seedRGB : null }, [img.data.buffer]);
          if (i % 2 === 0 || i === frames.length - 1) {
            onProgress((i + 1) / frames.length, `Encoding GIF89a · frame ${i + 1}/${frames.length}`);
            await new Promise(r => setTimeout(r, 0));
          }
        }
        const res = await sendW({ cmd: 'finish' });
        worker.terminate();
        URL.revokeObjectURL(workerUrl);
        return { blob: res.blob, ext: 'gif', mime: 'image/gif', width, height, fps: st.gifMode === 'slowmo' ? st.fps : 50, frames: frames.length, elapsedMs: performance.now() - t0 };
      } catch (err) {
        worker.terminate();
        URL.revokeObjectURL(workerUrl);
        throw err;
      }
    } finally {
      session.dispose();
    }
  }

  // =========================================================================
  // INTERACTIVE STUDIO UI, LIVE RECORDING PILL, CURVE EDITOR & PREVIEW PLAYER
  // =========================================================================

  function injectStyles() {
    if (document.getElementById('studio-css')) return;
    const style = document.createElement('style');
    style.id = 'studio-css';
    style.textContent = `
      #studio-backdrop { position:fixed; inset:0; z-index:40; background:rgba(0,0,0,.55); backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center; padding:16px; }
      #studio-backdrop[hidden] { display:none !important; }
      #studio-modal { width:min(1260px, 96vw); height:min(820px, 92vh); background:Canvas; color:CanvasText; border:1px solid var(--edge); border-radius:12px; box-shadow:0 24px 70px #0009; display:flex; flex-direction:column; overflow:hidden; font:12.5px/1.4 system-ui,sans-serif; }
      .st-head { display:flex; align-items:center; gap:8px; padding:9px 14px; border-bottom:1px solid var(--line); flex:none; }
      .st-head h2 { margin:0; font-size:14px; font-weight:700; display:flex; align-items:center; gap:7px; }
      .st-badge { font-size:10px; font-weight:700; padding:1px 6px; border-radius:99px; background:color-mix(in srgb,var(--accent) 18%,transparent); color:var(--accent); text-transform:uppercase; letter-spacing:.05em; }
      .st-body { flex:1; min-height:0; display:grid; grid-template-columns:minmax(0, 1.35fr) 390px; }
      @media (max-width:960px) { .st-body { grid-template-columns:1fr; overflow:auto; } }
      .st-left { display:flex; flex-direction:column; min-width:0; min-height:0; border-right:1px solid var(--line); }
      .st-stage { flex:1; min-height:220px; background:color-mix(in srgb,var(--line) 45%,Canvas); display:flex; align-items:center; justify-content:center; position:relative; overflow:hidden; padding:12px; }
      #st-preview { max-width:100%; max-height:100%; border-radius:6px; box-shadow:0 6px 26px #0005; border:1px solid var(--line); background:Canvas; }
      .st-transport { display:flex; align-items:center; gap:8px; padding:7px 12px; border-top:1px solid var(--line); border-bottom:1px solid var(--line); background:Canvas; flex:none; }
      .st-transport input[type=range] { flex:1; accent-color:var(--accent); cursor:pointer; }
      .st-time { font-variant-numeric:tabular-nums; color:var(--dim); font-size:11.5px; min-width:86px; text-align:right; }
      .st-rail-wrap { padding:8px 12px 10px; background:Canvas; flex:none; max-height:190px; overflow:auto; }
      .st-rail-head { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:7px; }
      .st-steps { display:flex; gap:6px; overflow-x:auto; padding-bottom:4px; }
      .st-card { flex:none; width:152px; border:1px solid var(--line); border-radius:7px; padding:6px 8px; background:Canvas; cursor:pointer; transition:border-color 80ms, background-color 80ms; }
      .st-card:hover { border-color:var(--dim); }
      .st-card.on { border-color:var(--accent); background:color-mix(in srgb,var(--accent) 10%,Canvas); }
      .st-card-top { display:flex; align-items:center; justify-content:space-between; gap:4px; font-weight:600; font-size:11.5px; }
      .st-card-top span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .st-card-meta { font-size:10.5px; color:var(--dim); margin-top:2px; display:flex; justify-content:space-between; }
      .st-card-acts { display:flex; gap:3px; margin-top:5px; }
      .st-card-acts button { font-size:10.5px; padding:0 5px; border:1px solid var(--line); border-radius:4px; background:Canvas; cursor:pointer; }
      .st-card-acts button:hover { background:var(--hover); }
      .st-right { display:flex; flex-direction:column; min-height:0; overflow:auto; padding:10px 13px; gap:10px; }
      .st-sec { border:1px solid var(--line); border-radius:8px; padding:8px 10px; display:flex; flex-direction:column; gap:7px; }
      .st-sec-title { font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.06em; color:var(--dim); display:flex; align-items:center; justify-content:space-between; }
      .st-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .st-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .st-field { display:flex; flex-direction:column; gap:2px; font-size:11px; color:var(--dim); }
      .st-field input, .st-field select { width:100%; box-sizing:border-box; color:CanvasText; padding:3px 6px; border-radius:5px; }
      .st-pills { display:flex; flex-wrap:wrap; gap:4px; }
      .st-pill { all:unset; cursor:pointer; font-size:11px; padding:2px 8px; border:1px solid var(--edge); border-radius:5px; background:Canvas; color:var(--dim); white-space:nowrap; }
      .st-pill:hover { color:CanvasText; border-color:var(--dim); }
      .st-pill.on { background:var(--accent); border-color:var(--accent); color:Canvas; font-weight:600; }
      #st-curve-canvas { width:100%; height:152px; border:1px solid var(--line); border-radius:6px; cursor:crosshair; display:block; background:Canvas; }
      .st-checks { display:grid; grid-template-columns:1fr 1fr; gap:4px 8px; font-size:11.5px; }
      .st-checks label { display:flex; align-items:center; gap:5px; cursor:pointer; }
      .st-export-bar { display:flex; align-items:center; gap:8px; padding:9px 14px; border-top:1px solid var(--line); background:Canvas; flex:none; flex-wrap:wrap; }
      .st-primary { all:unset; cursor:pointer; padding:6px 14px; border-radius:6px; background:var(--accent); color:Canvas; font-weight:700; font-size:12.5px; }
      .st-primary:hover { filter:brightness(1.08); }
      .st-primary:disabled { opacity:.5; cursor:default; }
      .st-prog { flex:1; min-width:140px; display:flex; flex-direction:column; gap:3px; }
      .st-prog-track { height:6px; border-radius:99px; background:var(--line); overflow:hidden; }
      .st-prog-fill { height:100%; width:0%; background:var(--accent); transition:width 60ms linear; }
      .st-result { display:flex; align-items:center; gap:8px; font-size:11.5px; flex-wrap:wrap; }
      .st-ok { color:#1baf7a; font-weight:600; }
      .st-warn { color:#eda100; font-weight:600; }
      #studio-rec-pill { position:fixed; top:10px; right:14px; z-index:50; display:flex; align-items:center; gap:8px; padding:6px 11px; border-radius:99px; background:Canvas; color:CanvasText; border:1.5px solid #e34948; box-shadow:0 8px 26px #0006; font:600 12px system-ui,sans-serif; }
      #studio-rec-pill[hidden] { display:none !important; }
      .st-rec-dot { width:9px; height:9px; border-radius:50%; background:#e34948; animation:st-pulse 1s infinite; }
      @keyframes st-pulse { 0%,100% { opacity:1; } 50% { opacity:.25; } }
    `;
    document.head.append(style);
  }

  let modalEl = null, recPillEl = null;
  let previewSession = null, previewRaf = 0, previewLast = 0;

  function ensureDOM() {
    if (modalEl) return;
    injectStyles();
    const wrap = document.createElement('div');
    wrap.id = 'studio-backdrop';
    wrap.hidden = true;
    wrap.innerHTML = `
      <div id="studio-modal" role="dialog" aria-label="BenchHub Animation & Video Export Studio">
        <div class="st-head">
          <h2>Animation &amp; Video Studio <span class="st-badge">60 · 120 · 240 FPS</span></h2>
          <div class="st-pills" id="st-share-presets" style="margin-left:8px"></div>
          <button class="b boxed" id="st-close" style="margin-left:auto" title="Close Studio (Esc)">✕ Close</button>
        </div>
        <div class="st-body">
          <div class="st-left">
            <div class="st-stage">
              <canvas id="st-preview"></canvas>
            </div>
            <div class="st-transport">
              <button class="b boxed" id="st-play" style="min-width:62px">▶ Play</button>
              <input id="st-scrub" type="range" min="0" max="1" step="0.001" value="0" aria-label="Timeline position">
              <span class="st-time" id="st-time">0.00 / 0.00s</span>
              <select id="st-loop" title="Loop behavior">
                <option value="cycle">Loop Cycle</option>
                <option value="pingpong">Ping-Pong</option>
                <option value="once">One-Shot</option>
              </select>
            </div>
            <div class="st-rail-wrap">
              <div class="st-rail-head">
                <button class="b boxed" id="st-add-step">+ Capture Current View</button>
                <button class="b boxed" id="st-rec-btn" style="border-color:#e34948;color:#e34948">● Record Clicks</button>
                <select id="st-preset-pick" aria-label="Load preset storyboard">
                  <option value="">Smart Presets…</option>
                  <option value="scales">Scale Tour: LIN → TOE → LOG</option>
                  <option value="pricing">Pricing: Sub $200 → $100 → $20 → API $</option>
                  <option value="local">Local GPU Pricing: Off ↔ On</option>
                  <option value="bars">View Shift: Dots ↔ Vertical Bars</option>
                  <option value="axes">Axis Tour: Sub $ → API $ → Speed → Date</option>
                  <option value="frontier">Build-Up: Dots → +Frontier → +Effort</option>
                  <option value="benchmarks">Top Benchmarks Reel</option>
                </select>
                <span style="color:var(--dim);font-size:11px;margin-left:auto" id="st-step-hint">Click any step to edit its spline &amp; timing</span>
              </div>
              <div class="st-steps" id="st-steps"></div>
            </div>
          </div>
          <div class="st-right">
            <div class="st-sec">
              <div class="st-sec-title"><span>Comparison Layout</span><span id="st-mode-note" style="font-weight:500"></span></div>
              <div class="st-pills" id="st-modes">
                <button class="st-pill on" data-mode="single">Single</button>
                <button class="st-pill" data-mode="split-ab">Split A/B</button>
                <button class="st-pill" data-mode="wipe-ab">Wipe A/B</button>
                <button class="st-pill" data-mode="cmp-fps">60/120/240 FPS</button>
                <button class="st-pill" data-mode="cmp-spline">Spline A/B/C</button>
                <button class="st-pill" data-mode="cmp-blur">Blur 0/1/2×</button>
              </div>
              <div id="st-mode-extra" class="st-row" style="display:none"></div>
            </div>

            <div class="st-sec">
              <div class="st-sec-title">
                <span>Spline &amp; Interpolation</span>
                <label style="font-weight:500;text-transform:none;letter-spacing:0;cursor:pointer"><input type="checkbox" id="st-split-ch"> Split channels</label>
              </div>
              <div class="st-pills" id="st-ch-tabs" style="display:none">
                <button class="st-pill on" data-ch="marks">Marks</button>
                <button class="st-pill" data-ch="axes">Axes</button>
                <button class="st-pill" data-ch="fades">Fades</button>
                <button class="st-pill" data-ch="hud">Toggles</button>
              </div>
              <div class="st-row">
                <div class="st-pills" id="st-curve-types">
                  <button class="st-pill on" data-ct="spring">Spring</button>
                  <button class="st-pill" data-ct="bezier">Bézier</button>
                  <button class="st-pill" data-ct="spline">Multi-Knot</button>
                  <button class="st-pill" data-ct="linear">Linear</button>
                </div>
                <select id="st-curve-preset" aria-label="Curve preset" style="font-size:11px">
                  <option value="">Presets…</option>
                  ${Object.entries(CURVE_PRESETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}
                </select>
              </div>
              <canvas id="st-curve-canvas" title="Drag handles or knots · Double-click to add knot · Right-click knot to remove"></canvas>
              <div id="st-curve-params" class="st-grid2"></div>
              <div class="st-grid2">
                <label class="st-field">Hold (s)<input id="st-hold" type="number" min="0.1" max="10" step="0.1" value="1.0"></label>
                <label class="st-field">Transition (s)<input id="st-trans" type="number" min="0.1" max="5" step="0.05" value="0.65"></label>
              </div>
              <label class="st-field">Step Caption (optional)<input id="st-caption" type="text" placeholder="Auto from changed toggles…"></label>
            </div>

            <div class="st-sec">
              <div class="st-sec-title"><span>Animated Toggles &amp; Legibility</span></div>
              <div class="st-row">
                <span style="font-size:11.5px">Setting pills</span>
                <div class="st-pills" id="st-toggles-mode">
                  <button class="st-pill on" data-tm="auto">Auto (Changed)</button>
                  <button class="st-pill" data-tm="all">All</button>
                  <button class="st-pill" data-tm="none">Off</button>
                </div>
              </div>
              <div class="st-checks">
                <label><input type="checkbox" data-ov="caption" checked> Step captions</label>
                <label><input type="checkbox" data-ov="axes" checked> Axis headers</label>
                <label><input type="checkbox" data-ov="ramps" checked> Scale strips</label>
                <label><input type="checkbox" data-ov="legend" checked> Lab legend</label>
                <label><input type="checkbox" data-ov="cursor" checked> Tap pulse</label>
                <label><input type="checkbox" data-ov="labelBoost"> Label boost +14%</label>
              </div>
            </div>

            <div class="st-sec">
              <div class="st-sec-title"><span>Output Format, FPS &amp; Storage</span></div>
              <div class="st-pills" id="st-formats">
                <button class="st-pill on" data-fmt="mp4">MP4 (H.264)</button>
                <button class="st-pill" data-fmt="webm">WebM (VP9)</button>
                <button class="st-pill" data-fmt="webp">Anim WebP</button>
                <button class="st-pill" data-fmt="gif">GIF89a</button>
              </div>
              <div class="st-grid2">
                <label class="st-field">Frame Rate
                  <select id="st-fps">
                    <option value="60">60 FPS</option>
                    <option value="120">120 FPS</option>
                    <option value="240">240 FPS</option>
                  </select>
                </label>
                <label class="st-field">Resolution
                  <select id="st-res">
                    <option value="960x540">960×540 (Compact)</option>
                    <option value="1280x720" selected>1280×720 (HD 16:9)</option>
                    <option value="1920x1080">1920×1080 (Full HD)</option>
                    <option value="1080x1080">1080×1080 (Square 1:1)</option>
                    <option value="1080x1350">1080×1350 (Feed 4:5)</option>
                  </select>
                </label>
                <label class="st-field">Motion Blur
                  <select id="st-blur">
                    <option value="0">0× (Crisp)</option>
                    <option value="0.5">0.5× (180° Cinema)</option>
                    <option value="1" selected>1× (Physical Shutter)</option>
                    <option value="2">2× (Long Trail)</option>
                  </select>
                </label>
                <label class="st-field">Theme
                  <select id="st-theme">
                    <option value="auto">Match Page</option>
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                </label>
                <label class="st-field">Storage / Quality
                  <select id="st-bitrate">
                    <option value="compact">Compact (Smallest)</option>
                    <option value="auto" selected>Balanced (Crisp)</option>
                    <option value="high">Master (High)</option>
                  </select>
                </label>
                <label class="st-field" id="st-gifmode-wrap" style="display:none">GIF Timing
                  <select id="st-gifmode">
                    <option value="realtime">50 FPS Real-Time (Super-Sampled)</option>
                    <option value="slowmo">Slow-Mo (Every 60/120/240Hz Frame)</option>
                  </select>
                </label>
              </div>
              <small id="st-fmt-hint" style="color:var(--dim);font-size:11px"></small>
            </div>
          </div>
        </div>
        <div class="st-export-bar">
          <button class="st-primary" id="st-export-btn">Render &amp; Download</button>
          <button class="b boxed" id="st-cancel-btn" hidden>Cancel</button>
          <div class="st-prog" id="st-prog" hidden>
            <span id="st-prog-txt" style="font-size:11px;color:var(--dim)">Rendering…</span>
            <div class="st-prog-track"><div class="st-prog-fill" id="st-prog-fill"></div></div>
          </div>
          <div class="st-result" id="st-result"></div>
        </div>
      </div>
    `;
    document.body.append(wrap);
    modalEl = wrap;

    recPillEl = document.createElement('div');
    recPillEl.id = 'studio-rec-pill';
    recPillEl.hidden = true;
    recPillEl.innerHTML = `
      <span class="st-rec-dot"></span>
      <span id="st-rec-count">Recording · 0 steps</span>
      <button class="b boxed" id="st-rec-pause">Pause</button>
      <button class="st-primary" id="st-rec-stop" style="padding:3px 10px;font-size:11.5px">Finish &amp; Edit</button>
    `;
    document.body.append(recPillEl);

    bindUI();
  }

  const $s = id => document.getElementById(id);

  function getActiveCurveTarget() {
    const step = st.steps[st.selectedStep];
    if (!step) return null;
    if (!step.curve.splitChannels || st.activeChannel === 'marks') return step.curve;
    step.curve.channels[st.activeChannel] ||= defaultCurve('bezier');
    return step.curve.channels[st.activeChannel];
  }

  function rebuildPreviewSession() {
    if (previewSession) { previewSession.dispose(); previewSession = null; }
    if (!st.open || !st.steps.length) return;
    const [rawW, rawH] = st.res.split('x').map(Number);
    // Render preview at the EXACT export resolution so dot density, ticks, and label layout match 1:1!
    const pw = rawW & ~1, ph = rawH & ~1;
    previewSession = createRenderSession(pw, ph);
    const pv = $s('st-preview');
    pv.width = pw; pv.height = ph;
    drawPreviewFrame();
  }

  function drawPreviewFrame() {
    if (!previewSession) return;
    const pv = $s('st-preview');
    const total = previewSession.tl.totalSec;
    const t = total > 0 ? clamp(st.playTime, 0, total) : 0;
    previewSession.renderAt(t, st.fps);
    const pctx = pv.getContext('2d');
    pctx.drawImage(previewSession.master, 0, 0);
    $s('st-scrub').value = total > 0 ? (t / total).toFixed(4) : '0';
    $s('st-time').textContent = `${t.toFixed(2)} / ${total.toFixed(2)}s`;
    drawCurveEditor();
  }

  function tickPreview(now) {
    if (!st.playing || !st.open) { previewRaf = 0; return; }
    const dt = previewLast ? Math.min(0.05, (now - previewLast) / 1000) : 0;
    previewLast = now;
    const total = previewSession?.tl.totalSec || 1;
    st.playTime += dt * (st.mode === 'cmp-fps' ? st.slowMo : 1);
    if (st.playTime >= total) {
      if (st.loop === 'once') { st.playTime = total; setPlaying(false); }
      else st.playTime %= total;
    }
    drawPreviewFrame();
    if (st.playing) previewRaf = requestAnimationFrame(tickPreview);
  }

  function setPlaying(on) {
    st.playing = !!on;
    $s('st-play').textContent = st.playing ? '❚❚ Pause' : '▶ Play';
    if (st.playing) {
      previewLast = performance.now();
      previewRaf ||= requestAnimationFrame(tickPreview);
    } else if (previewRaf) {
      cancelAnimationFrame(previewRaf);
      previewRaf = 0;
    }
  }

  // ---- Interactive Canvas Spline Editor ----
  let curveDrag = null;
  function curveGeom(cv) {
    const w = cv.clientWidth || 340, h = cv.clientHeight || 152;
    const padL = 26, padR = 14, padT = 18, padB = 18;
    const gw = w - padL - padR, gh = h - padT - padB;
    const toX = t => padL + t * gw;
    const toY = v => padT + gh * (1 - (v + 0.25) / 1.55); // shows [-0.25 .. +1.30]
    const fromX = x => clamp((x - padL) / gw, 0, 1);
    const fromY = y => clamp((1 - (y - padT) / gh) * 1.55 - 0.25, -0.35, 1.45);
    return { w, h, padL, padR, padT, padB, gw, gh, toX, toY, fromX, fromY };
  }

  function drawCurveEditor() {
    const cv = $s('st-curve-canvas');
    if (!cv || !st.open) return;
    const target = getActiveCurveTarget();
    const step = st.steps[st.selectedStep];
    if (!target || !step) return;
    const dpr = devicePixelRatio || 1;
    const g = curveGeom(cv);
    if (cv.width !== Math.round(g.w * dpr) || cv.height !== Math.round(g.h * dpr)) {
      cv.width = Math.round(g.w * dpr);
      cv.height = Math.round(g.h * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dark = B.darkNow(), pal = Paint.studio.palette(dark);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, g.w, g.h);

    // Grid lines (0, 0.25, 0.5, 0.75, 1.0)
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const v of [0, 0.5, 1]) {
      const y = Math.round(g.toY(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(g.padL, y); ctx.lineTo(g.w - g.padR, y); ctx.stroke();
    }
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const x = Math.round(g.toX(t)) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, g.padT); ctx.lineTo(x, g.h - g.padB); ctx.stroke();
    }
    ctx.font = `10px ${pal.family}`;
    ctx.fillStyle = pal.dim;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText('1', g.padL - 5, g.toY(1));
    ctx.fillText('0', g.padL - 5, g.toY(0));

    const compiled = Paint.studio.compileCurve({ ...target, dur: 1 });
    // Velocity curve fill (shows exact motion-blur speed profile!)
    ctx.beginPath();
    const N = 80;
    let maxV = 0.01;
    const vels = [];
    for (let i = 0; i <= N; i++) { const v = Math.abs(compiled.marks.vel(i / N)); vels.push(v); if (v > maxV) maxV = v; }
    ctx.moveTo(g.toX(0), g.toY(0));
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      ctx.lineTo(g.toX(f), lerp(g.toY(0), g.toY(0.85), clamp(vels[i] / Math.max(2.5, maxV), 0, 1)));
    }
    ctx.lineTo(g.toX(1), g.toY(0));
    ctx.closePath();
    ctx.fillStyle = dark ? 'rgba(91,159,240,0.12)' : 'rgba(28,102,201,0.10)';
    ctx.fill();

    // Main spline curve
    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const f = i / N, v = compiled.marks.eval(f);
      const x = g.toX(f), y = g.toY(v);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Interactive handles
    if (target.type === 'bezier') {
      const [x1, y1, x2, y2] = target.p;
      const pts = [[0, 0, x1, y1], [1, 1, x2, y2]];
      for (const [ax, ay, hx, hy] of pts) {
        ctx.strokeStyle = pal.dim; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(g.toX(ax), g.toY(ay)); ctx.lineTo(g.toX(hx), g.toY(hy)); ctx.stroke();
        ctx.beginPath(); ctx.arc(g.toX(hx), g.toY(hy), 5.5, 0, Math.PI * 2);
        ctx.fillStyle = pal.accent; ctx.fill();
        ctx.strokeStyle = pal.bg; ctx.lineWidth = 1.5; ctx.stroke();
      }
    } else if (target.type === 'spline') {
      for (let i = 0; i < target.knots.length; i++) {
        const k = target.knots[i];
        const kx = g.toX(k.t), ky = g.toY(k.v);
        ctx.beginPath(); ctx.arc(kx, ky, 5, 0, Math.PI * 2);
        ctx.fillStyle = (i === 0 || i === target.knots.length - 1) ? pal.text : pal.accent;
        ctx.fill();
        ctx.strokeStyle = pal.bg; ctx.lineWidth = 1.5; ctx.stroke();
      }
    }

    // Live playhead dot when previewing this transition
    if (previewSession) {
      const hit = segAtTime(previewSession.tl, st.playTime);
      if (hit && hit.seg.kind === 'trans') {
        const u = clamp(hit.localT / hit.seg.dur, 0, 1);
        const v = compiled.marks.eval(u);
        ctx.beginPath(); ctx.arc(g.toX(u), g.toY(v), 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#eb6834'; ctx.fill();
      }
    }
  }

  function renderCurveParams() {
    const target = getActiveCurveTarget();
    const box = $s('st-curve-params');
    if (!target) { box.innerHTML = ''; return; }
    for (const b of $s('st-curve-types').children) b.classList.toggle('on', b.dataset.ct === target.type);
    if (target.type === 'spring') {
      box.innerHTML = `
        <label class="st-field">Stiffness ω (${target.omega})<input id="st-cp-w" type="range" min="6" max="55" step="1" value="${target.omega}"></label>
        <label class="st-field">Damping ζ (${target.zeta.toFixed(2)})<input id="st-cp-z" type="range" min="0.3" max="1.4" step="0.02" value="${target.zeta}"></label>
      `;
      $s('st-cp-w').oninput = e => { target.omega = +e.target.value; renderCurveParams(); drawCurveEditor(); drawPreviewFrame(); };
      $s('st-cp-z').oninput = e => { target.zeta = +e.target.value; renderCurveParams(); drawCurveEditor(); drawPreviewFrame(); };
    } else if (target.type === 'bezier') {
      const [x1, y1, x2, y2] = target.p;
      box.innerHTML = `<div style="grid-column:1/-1;font-size:11px;color:var(--dim)">cubic-bezier(${x1.toFixed(2)}, ${y1.toFixed(2)}, ${x2.toFixed(2)}, ${y2.toFixed(2)}) · drag blue handles above</div>`;
    } else if (target.type === 'spline') {
      box.innerHTML = `
        <label style="font-size:11px;display:flex;align-items:center;gap:5px;cursor:pointer"><input type="checkbox" id="st-cp-mono" ${target.monotone ? 'checked' : ''}> Monotone (no overshoot)</label>
        <span style="font-size:10.5px;color:var(--dim);text-align:right">${target.knots.length} knots · dbl-click add · r-click del</span>
      `;
      $s('st-cp-mono').onchange = e => { target.monotone = e.target.checked; drawCurveEditor(); drawPreviewFrame(); };
    } else {
      box.innerHTML = `<div style="grid-column:1/-1;font-size:11px;color:var(--dim)">Constant linear speed (ideal for comparing against splines)</div>`;
    }
  }

  function renderStepsUI() {
    const rail = $s('st-steps');
    rail.innerHTML = '';
    st.steps.forEach((step, idx) => {
      const card = document.createElement('div');
      card.className = 'st-card' + (idx === st.selectedStep ? ' on' : '');
      const prev = idx > 0 ? st.steps[idx - 1] : null;
      const diff = prev ? B.describeDiff(prev.snap, step.snap).summary : 'Start';
      card.innerHTML = `
        <div class="st-card-top"><span>${stepLabel(step, idx)}</span></div>
        <div class="st-card-meta"><span>${diff.slice(0, 22)}</span><span>${step.holdSec}s / ${step.transSec}s</span></div>
        <div class="st-card-acts">
          <button data-a="load" title="Load this state onto BenchHub">View</button>
          <button data-a="left" ${idx === 0 ? 'disabled' : ''}>←</button>
          <button data-a="right" ${idx === st.steps.length - 1 ? 'disabled' : ''}>→</button>
          <button data-a="dup" title="Duplicate">⧉</button>
          <button data-a="del" ${st.steps.length <= 1 ? 'disabled' : ''} title="Delete">✕</button>
        </div>
      `;
      card.onclick = e => {
        const act = e.target.dataset?.a;
        if (act === 'load') { B.applyState(step.snap); return; }
        if (act === 'left' && idx > 0) { [st.steps[idx - 1], st.steps[idx]] = [st.steps[idx], st.steps[idx - 1]]; st.selectedStep = idx - 1; syncAll(); return; }
        if (act === 'right' && idx < st.steps.length - 1) { [st.steps[idx + 1], st.steps[idx]] = [st.steps[idx], st.steps[idx + 1]]; st.selectedStep = idx + 1; syncAll(); return; }
        if (act === 'dup') { st.steps.splice(idx + 1, 0, makeStep(step.snap, { holdSec: step.holdSec, transSec: step.transSec, curve: step.curve, caption: step.caption })); st.selectedStep = idx + 1; syncAll(); return; }
        if (act === 'del' && st.steps.length > 1) { st.steps.splice(idx, 1); st.selectedStep = Math.min(st.selectedStep, st.steps.length - 1); syncAll(); return; }
        st.selectedStep = idx;
        syncStepInspector();
        renderStepsUI();
      };
      rail.append(card);
    });
  }

  function syncStepInspector() {
    const step = st.steps[st.selectedStep];
    if (!step) return;
    $s('st-hold').value = step.holdSec;
    $s('st-trans').value = step.transSec;
    $s('st-caption').value = step.caption || '';
    $s('st-split-ch').checked = !!step.curve.splitChannels;
    $s('st-ch-tabs').style.display = step.curve.splitChannels ? 'flex' : 'none';
    for (const b of $s('st-ch-tabs').children) b.classList.toggle('on', b.dataset.ch === st.activeChannel);
    renderCurveParams();
    drawCurveEditor();
  }

  function renderModeExtra() {
    const box = $s('st-mode-extra');
    for (const b of $s('st-modes').children) b.classList.toggle('on', b.dataset.mode === st.mode);
    if (st.mode === 'split-ab' || st.mode === 'wipe-ab') {
      box.style.display = 'flex';
      box.innerHTML = `
        <span style="font-size:11px;color:var(--dim)">Pane B:</span>
        <select id="st-paneb-sel" style="flex:1;font-size:11px">
          <option value="api" ${st.paneBKind === 'api' ? 'selected' : ''}>API $/task (vs Sub $)</option>
          <option value="local" ${st.paneBKind === 'local' ? 'selected' : ''}>Toggle Local GPU Pricing</option>
          <option value="toe" ${st.paneBKind === 'toe' ? 'selected' : ''}>Toggle TOE / LIN Scale</option>
          <option value="bars" ${st.paneBKind === 'bars' ? 'selected' : ''}>Vertical Bars (vs Dots)</option>
          <option value="custom" ${st.paneBKind === 'custom' ? 'selected' : ''}>Custom Captured View B</option>
        </select>
        <button class="b boxed" id="st-cap-b" style="font-size:11px" title="Use current BenchHub chart as Pane B">Capture B</button>
      `;
      $s('st-paneb-sel').onchange = e => { st.paneBKind = e.target.value; rebuildPreviewSession(); };
      $s('st-cap-b').onclick = () => { st.paneBKind = 'custom'; st.paneBSnap = B.captureState(); st.paneBLabel = B.colLabel(st.paneBSnap.S.y).slice(0, 16); renderModeExtra(); rebuildPreviewSession(); };
    } else if (st.mode === 'cmp-fps') {
      box.style.display = 'flex';
      box.innerHTML = `
        <span style="font-size:11px;color:var(--dim)">Playback speed:</span>
        <div class="st-pills" id="st-slowmo">
          <button class="st-pill ${st.slowMo === 1 ? 'on' : ''}" data-sm="1">1× Real-Time</button>
          <button class="st-pill ${st.slowMo === 0.5 ? 'on' : ''}" data-sm="0.5">0.5× Slow-Mo</button>
          <button class="st-pill ${st.slowMo === 0.25 ? 'on' : ''}" data-sm="0.25">0.25× Inspect</button>
        </div>
      `;
      $s('st-slowmo').onclick = e => { const v = +e.target.dataset?.sm; if (!v) return; st.slowMo = v; renderModeExtra(); rebuildPreviewSession(); };
    } else {
      box.style.display = 'none';
      box.innerHTML = '';
    }
  }

  function syncFormatUI() {
    for (const b of $s('st-formats').children) b.classList.toggle('on', b.dataset.fmt === st.format);
    $s('st-fps').value = String(st.fps);
    $s('st-res').value = st.res;
    $s('st-blur').value = String(st.blur);
    $s('st-theme').value = st.theme;
    $s('st-bitrate').value = st.bitrate;
    $s('st-gifmode-wrap').style.display = st.format === 'gif' ? 'flex' : 'none';
    $s('st-gifmode').value = st.gifMode;
    const hints = {
      mp4: st.fps === 60
        ? '✓ Auto-plays & loops everywhere (X.com, Discord, Slack, Safari, Chrome). Tiny H.264 file.'
        : `✓ True ${st.fps} FPS H.264 MP4 — plays at full ${st.fps} FPS in Discord & browsers (use 60 FPS for X.com).`,
      webm: `✓ True ${st.fps} FPS VP9 WebM — smallest possible storage & crisp UI text on Discord & web.`,
      webp: '✓ 24-bit Animated WebP (no 256-color banding), 60 FPS, hold-frame compressed, auto-loops on Discord.',
      gif: st.gifMode === 'realtime'
        ? '✓ Real-time 50 FPS GIF (browsers clamp <20ms delays to 10 FPS) with super-sampled shutter blur + dirty-rect compression.'
        : `✓ Slow-Mo GIF: encodes every exact ${st.fps}Hz frame at 20ms playback (${(50 / st.fps).toFixed(2)}× speed) so ${st.fps} FPS smoothness is visible anywhere.`,
    };
    $s('st-fmt-hint').textContent = hints[st.format] || '';
  }

  function syncAll() {
    renderStepsUI();
    syncStepInspector();
    renderModeExtra();
    syncFormatUI();
    rebuildPreviewSession();
  }

  function bindUI() {
    // Share quick presets in header
    const spBox = $s('st-share-presets');
    for (const p of SHARE_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'st-pill';
      btn.textContent = p.name;
      btn.title = p.note;
      btn.onclick = () => {
        st.format = p.format; st.fps = p.fps; st.res = p.res; st.blur = p.blur;
        st.bitrate = p.bitrate; st.gifMode = p.gifMode;
        for (const el of spBox.children) el.classList.toggle('on', el === btn);
        syncFormatUI();
        rebuildPreviewSession();
      };
      spBox.append(btn);
    }

    $s('st-close').onclick = close;
    modalEl.addEventListener('click', e => { if (e.target === modalEl) close(); });
    $s('st-play').onclick = () => setPlaying(!st.playing);
    $s('st-scrub').oninput = e => {
      setPlaying(false);
      if (previewSession) { st.playTime = +e.target.value * previewSession.tl.totalSec; drawPreviewFrame(); }
    };
    $s('st-loop').onchange = e => { st.loop = e.target.value; rebuildPreviewSession(); };

    $s('st-add-step').onclick = () => {
      st.customStoryboard = true;
      st.steps.push(makeStep(B.captureState()));
      st.selectedStep = st.steps.length - 1;
      syncAll();
    };
    $s('st-preset-pick').onchange = e => {
      if (!e.target.value) return;
      st.customStoryboard = true;
      st.steps = buildPreset(e.target.value);
      st.selectedStep = 0;
      st.playTime = 0;
      e.target.value = '';
      syncAll();
      setPlaying(true);
    };

    // Live "Record Clicks" Mode
    $s('st-rec-btn').onclick = startRecording;
    $s('st-rec-pause').onclick = () => {
      st.recPaused = !st.recPaused;
      $s('st-rec-pause').textContent = st.recPaused ? 'Resume' : 'Pause';
    };
    $s('st-rec-stop').onclick = stopRecording;

    $s('st-modes').onclick = e => {
      const m = e.target.dataset?.mode;
      if (!m) return;
      st.mode = m;
      renderModeExtra();
      rebuildPreviewSession();
    };

    $s('st-split-ch').onchange = e => {
      const step = st.steps[st.selectedStep];
      if (!step) return;
      step.curve.splitChannels = e.target.checked;
      syncStepInspector();
      drawPreviewFrame();
    };
    $s('st-ch-tabs').onclick = e => {
      const ch = e.target.dataset?.ch;
      if (!ch) return;
      st.activeChannel = ch;
      syncStepInspector();
    };
    $s('st-curve-types').onclick = e => {
      const ct = e.target.dataset?.ct;
      const target = getActiveCurveTarget();
      if (!ct || !target) return;
      target.type = ct;
      renderCurveParams();
      drawCurveEditor();
      drawPreviewFrame();
    };
    $s('st-curve-preset').onchange = e => {
      const k = e.target.value;
      const target = getActiveCurveTarget();
      if (!k || !target) return;
      const p = defaultCurve(k);
      Object.assign(target, { type: p.type, omega: p.omega, zeta: p.zeta, p: p.p, knots: p.knots, monotone: p.monotone });
      e.target.value = '';
      renderCurveParams();
      drawCurveEditor();
      drawPreviewFrame();
    };

    // Interactive Curve Canvas Pointer Dragging
    const cv = $s('st-curve-canvas');
    cv.addEventListener('pointerdown', e => {
      const target = getActiveCurveTarget();
      if (!target) return;
      const rect = cv.getBoundingClientRect(), mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const g = curveGeom(cv);
      if (target.type === 'bezier') {
        const [x1, y1, x2, y2] = target.p;
        const d1 = Math.hypot(mx - g.toX(x1), my - g.toY(y1));
        const d2 = Math.hypot(mx - g.toX(x2), my - g.toY(y2));
        if (d1 < 18 || d2 < 18) {
          curveDrag = { kind: 'bezier', which: d1 <= d2 ? 0 : 1 };
          cv.setPointerCapture(e.pointerId);
        }
      } else if (target.type === 'spline') {
        let best = -1, bestD = 16;
        target.knots.forEach((k, i) => {
          const d = Math.hypot(mx - g.toX(k.t), my - g.toY(k.v));
          if (d < bestD) { bestD = d; best = i; }
        });
        if (best >= 0) {
          if (e.button === 2 && best > 0 && best < target.knots.length - 1) {
            target.knots.splice(best, 1);
            renderCurveParams(); drawCurveEditor(); drawPreviewFrame();
            return;
          }
          curveDrag = { kind: 'knot', idx: best };
          cv.setPointerCapture(e.pointerId);
        }
      }
    });
    cv.addEventListener('pointermove', e => {
      if (!curveDrag) return;
      const target = getActiveCurveTarget();
      if (!target) return;
      const rect = cv.getBoundingClientRect(), mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const g = curveGeom(cv);
      if (curveDrag.kind === 'bezier') {
        const nx = g.fromX(mx), ny = g.fromY(my);
        if (curveDrag.which === 0) { target.p[0] = nx; target.p[1] = ny; }
        else { target.p[2] = nx; target.p[3] = ny; }
        renderCurveParams(); drawCurveEditor(); drawPreviewFrame();
      } else if (curveDrag.kind === 'knot') {
        const k = target.knots[curveDrag.idx];
        if (!k) return;
        if (curveDrag.idx > 0 && curveDrag.idx < target.knots.length - 1) {
          k.t = clamp(g.fromX(mx), 0.03, 0.97);
          k.v = g.fromY(my);
        } else {
          k.v = clamp(g.fromY(my), 0, 1);
        }
        drawCurveEditor(); drawPreviewFrame();
      }
    });
    const endDrag = () => { curveDrag = null; };
    cv.addEventListener('pointerup', endDrag);
    cv.addEventListener('pointercancel', endDrag);
    cv.addEventListener('dblclick', e => {
      const target = getActiveCurveTarget();
      if (!target || target.type !== 'spline') return;
      const rect = cv.getBoundingClientRect(), g = curveGeom(cv);
      target.knots.push({ t: clamp(g.fromX(e.clientX - rect.left), 0.05, 0.95), v: g.fromY(e.clientY - rect.top), m: null });
      target.knots.sort((a, b) => a.t - b.t);
      renderCurveParams(); drawCurveEditor(); drawPreviewFrame();
    });
    cv.addEventListener('contextmenu', e => e.preventDefault());

    $s('st-hold').oninput = e => { const s = st.steps[st.selectedStep]; if (s) { s.holdSec = Math.max(0.1, +e.target.value || 1); renderStepsUI(); rebuildPreviewSession(); } };
    $s('st-trans').oninput = e => { const s = st.steps[st.selectedStep]; if (s) { s.transSec = Math.max(0.1, +e.target.value || 0.65); renderStepsUI(); rebuildPreviewSession(); } };
    $s('st-caption').oninput = e => { const s = st.steps[st.selectedStep]; if (s) { s.caption = e.target.value; renderStepsUI(); drawPreviewFrame(); } };

    $s('st-toggles-mode').onclick = e => {
      const tm = e.target.dataset?.tm;
      if (!tm) return;
      st.overlays.toggles = tm;
      for (const b of $s('st-toggles-mode').children) b.classList.toggle('on', b.dataset.tm === tm);
      drawPreviewFrame();
    };
    modalEl.querySelectorAll('[data-ov]').forEach(el => {
      el.onchange = () => { st.overlays[el.dataset.ov] = el.checked; drawPreviewFrame(); };
    });

    $s('st-formats').onclick = e => { const f = e.target.dataset?.fmt; if (!f) return; st.format = f; syncFormatUI(); };
    $s('st-fps').onchange = e => { st.fps = +e.target.value; syncFormatUI(); };
    $s('st-res').onchange = e => { st.res = e.target.value; rebuildPreviewSession(); };
    $s('st-blur').onchange = e => { st.blur = +e.target.value; drawPreviewFrame(); };
    $s('st-theme').onchange = e => { st.theme = e.target.value; rebuildPreviewSession(); };
    $s('st-bitrate').onchange = e => { st.bitrate = e.target.value; };
    $s('st-gifmode').onchange = e => { st.gifMode = e.target.value; syncFormatUI(); };

    // Export button
    $s('st-export-btn').onclick = async () => {
      if (st.exporting) return;
      setPlaying(false);
      st.exporting = true;
      st.cancelExport = false;
      $s('st-export-btn').disabled = true;
      $s('st-cancel-btn').hidden = false;
      $s('st-prog').hidden = false;
      $s('st-result').innerHTML = '';
      try {
        const res = await runExport((pct, msg) => {
          $s('st-prog-fill').style.width = `${Math.round(pct * 100)}%`;
          $s('st-prog-txt').textContent = msg;
        });
        if (res && res.blob) {
          if (st.lastBlobUrl) URL.revokeObjectURL(st.lastBlobUrl);
          st.lastBlobUrl = URL.createObjectURL(res.blob);
          st.lastExportInfo = res;
          const fname = `benchhub-${st.mode}-${res.width}x${res.height}-${res.fps}fps.${res.ext}`;
          const a = document.createElement('a');
          a.href = st.lastBlobUrl;
          a.download = fname;
          a.click();
          const sz = res.blob.size;
          const xOk = res.ext === 'mp4' ? (res.fps <= 60 && sz <= 512 * 1048576) : (res.ext === 'gif' && sz <= 5 * 1048576);
          const dOk = sz <= 20 * 1048576;
          $s('st-result').innerHTML = `
            <b>${fmtBytes(sz)}</b> · ${res.frames}f · ${(res.elapsedMs / 1000).toFixed(1)}s
            <span class="${dOk ? 'st-ok' : 'st-warn'}">${dOk ? '✓ Discord' : '⚠ >20MB Discord'}</span>
            <span class="${xOk ? 'st-ok' : 'st-warn'}">${xOk ? '✓ X.com' : (res.ext === 'webm' || res.ext === 'webp' ? 'Discord/Web' : res.fps > 60 && res.ext === 'mp4' ? 'Use 60 FPS for X' : '⚠ >5MB X')}</span>
            <a class="b boxed" href="${st.lastBlobUrl}" download="${fname}">Download again</a>
          `;
        }
      } catch (err) {
        $s('st-result').innerHTML = `<span style="color:#e34948">Error: ${String(err.message || err)}</span>`;
      } finally {
        st.exporting = false;
        $s('st-export-btn').disabled = false;
        $s('st-cancel-btn').hidden = true;
        $s('st-prog').hidden = true;
      }
    };
    $s('st-cancel-btn').onclick = () => { st.cancelExport = true; };

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && st.open && !st.exporting) { e.preventDefault(); close(); }
    });
  }

  function startRecording() {
    st.recording = true;
    st.recPaused = false;
    st.steps = [makeStep(B.captureState(), { holdSec: 0.9, transSec: 0.65 })];
    st.recLastTs = performance.now();
    modalEl.hidden = true;
    st.open = false;
    setPlaying(false);
    recPillEl.hidden = false;
    $s('st-rec-count').textContent = `Recording · 1 step`;
    B.setRecorder(snap => {
      if (!st.recording || st.recPaused) return;
      const last = st.steps[st.steps.length - 1];
      const diff = B.describeDiff(last.snap, snap);
      if (!diff.keys.length) return;
      const now = performance.now();
      const elapsed = clamp((now - st.recLastTs) / 1000, 0.35, 3.0);
      st.recLastTs = now;
      last.holdSec = Math.round(elapsed * 10) / 10;
      st.steps.push(makeStep(snap, { holdSec: 1.0, transSec: 0.65, caption: diff.summary }));
      $s('st-rec-count').textContent = `Recording · ${st.steps.length} steps`;
    });
  }

  function stopRecording() {
    st.recording = false;
    st.customStoryboard = true;
    B.setRecorder(null);
    recPillEl.hidden = true;
    st.selectedStep = 0;
    st.playTime = 0;
    open();
    setPlaying(true);
  }

  function open() {
    ensureDOM();
    if (!st.steps.length || !st.customStoryboard) {
      st.steps = buildFromCurrentScreen();
      st.selectedStep = 0;
      st.playTime = 0;
    }
    st.open = true;
    modalEl.hidden = false;
    syncAll();
    setPlaying(true);
  }

  function close() {
    setPlaying(false);
    st.open = false;
    if (modalEl) modalEl.hidden = true;
    if (previewSession) { previewSession.dispose(); previewSession = null; }
  }

  window.BenchStudio = {
    open, close, state: st,
    loadPreset: k => { st.steps = buildPreset(k); st.selectedStep = 0; st.playTime = 0; if (st.open) syncAll(); },
    runExport,
    buildTimeline,
    createRenderSession,
  };
})();
