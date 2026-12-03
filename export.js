// BenchHub Video & GIF Export Studio (lazy-loaded on demand; zero external dependencies).
// Uses BenchHub's exact native WebGL2 spring & motion-blur engine on a deterministic 60 / 120 / 240 FPS clock,
// paired with crisp animated Canvas setting toggles, effortless A/B comparisons, Live Click Recording,
// and streaming pure-JS MP4 (H.264), WebM (VP9), Animated WebP, and Optimized GIF89a encoders.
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
  // BenchHub's native spring settle window in simulation seconds (exact match to paint.js!)
  const NATIVE_SETTLE = 0.30;

  // ---- Share Presets ----
  const SHARE_PRESETS = [
    { id: 'x60', name: 'X.com 60 FPS MP4', format: 'mp4', fps: 60, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: 'Auto-plays & loops on X (60 FPS H.264)' },
    { id: 'disc120', name: 'Discord 120 FPS MP4', format: 'mp4', fps: 120, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: 'True 120 FPS H.264, tiny file' },
    { id: 'disc240', name: 'Discord 240 FPS WebM', format: 'webm', fps: 240, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: 'True 240 FPS VP9, smallest storage' },
    { id: 'webp60', name: 'Discord 60 FPS WebP', format: 'webp', fps: 60, res: '1280x720', blur: 1, bitrate: 'auto', gifMode: 'realtime', note: '24-bit crisp looping image' },
    { id: 'gif50', name: 'GIF ≤5 MB', format: 'gif', fps: 60, res: '960x540', blur: 1, bitrate: 'compact', gifMode: 'realtime', note: '50 FPS real-time + shutter blur' },
  ];

  // ---- Studio State ----
  const st = {
    open: false,
    recording: false,
    recPaused: false,
    recLastTs: 0,
    customStoryboard: false,
    steps: [],
    selectedStep: 0,
    mode: 'single',       // single (Animated Toggle) | split-ab (Side-by-Side A | B)
    comparePreset: 'sub-api', // sub-api | lin-toe | tiers | local | bars | custom
    paneBSnap: null,
    paneBLabel: 'View B',
    loop: 'cycle',        // cycle | pingpong | once
    speed: 0.75,          // Native BenchHub animation speed multiplier (0.25 .. 2.0)
    blur: 1,              // 0 | 0.5 | 1 | 2
    format: 'mp4',        // mp4 | webm | webp | gif
    fps: 60,              // 60 | 120 | 240
    gifMode: 'realtime',  // realtime (50fps super-sampled) | slowmo
    gifQuality: 'crisp',
    res: '1280x720',
    theme: 'auto',        // auto | dark | light
    bitrate: 'auto',      // compact | auto | high
    overlays: {
      toggles: 'auto',    // auto | all | none
      caption: true,
      axes: true,
      ramps: true,
      legend: true,
      badge: true,
      cursor: true,
      labelBoost: false,
    },
    playing: false,
    playTime: 0,
    exporting: false,
    cancelExport: false,
    lastBlobUrl: '',
  };

  function makeStep(snap, opts = {}) {
    return {
      id: uid(),
      snap: structuredClone(snap),
      holdSec: opts.holdSec ?? 1.2,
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

  // ---- Effortless One-Click Comparisons Grounded 100% In Your Live Screen ----
  function buildComparisonFromScreen(kind = 'sub-api') {
    const base = B.captureState();
    base.S.view = 'graphs';
    base.S.expanded = false;
    const clone = fn => { const c = structuredClone(base); fn(c); return c; };

    if (kind === 'sub-api') {
      const isApi = base.S.x === 'cost';
      const a = clone(c => { c.S.x = isApi ? 'cost' : 'sub_cost'; c.S.priced = false; c.S.apiOnly = false; });
      const b = clone(c => { c.S.x = isApi ? 'sub_cost' : 'cost'; c.S.priced = false; c.S.apiOnly = false; });
      return [
        makeStep(a, { holdSec: 1.2, caption: isApi ? 'API $/task' : `Sub ${base.S.tier ? '$' + base.S.tier : 'Top'}` }),
        makeStep(b, { holdSec: 1.2, caption: isApi ? `Sub ${base.S.tier ? '$' + base.S.tier : 'Top'}` : 'API $/task' }),
      ];
    }
    if (kind === 'lin-toe') {
      const from = base.S.xscale || 'lin';
      const to = from === 'toe' ? 'lin' : 'toe';
      return [
        makeStep(clone(c => { c.S.bars = false; c.S.xscale = from; }), { holdSec: 1.2, caption: `${from.toUpperCase()} Scale` }),
        makeStep(clone(c => { c.S.bars = false; c.S.xscale = to; }), { holdSec: 1.2, caption: `${to.toUpperCase()} Scale` }),
      ];
    }
    if (kind === 'tiers') {
      return [
        makeStep(clone(c => { c.S.x = 'sub_cost'; c.S.priced = false; c.S.apiOnly = false; c.S.tier = 200; }), { holdSec: 1.1, caption: '$200/mo Plans' }),
        makeStep(clone(c => { c.S.x = 'sub_cost'; c.S.priced = false; c.S.apiOnly = false; c.S.tier = 100; }), { holdSec: 1.1, caption: '$100/mo Plans' }),
        makeStep(clone(c => { c.S.x = 'sub_cost'; c.S.priced = false; c.S.apiOnly = false; c.S.tier = 20; }), { holdSec: 1.1, caption: '$20/mo Plans' }),
      ];
    }
    if (kind === 'local') {
      const rig = (base.L?.name || 'Local GPU').split(' (')[0];
      return [
        makeStep(clone(c => { c.L.on = !!base.L.on; }), { holdSec: 1.2, caption: base.L.on ? `Local ${rig}` : 'Cloud Pricing' }),
        makeStep(clone(c => { c.L.on = !base.L.on; }), { holdSec: 1.3, caption: base.L.on ? 'Cloud Pricing' : `Local ${rig}` }),
      ];
    }
    if (kind === 'bars') {
      return [
        makeStep(clone(c => { c.S.bars = !!base.S.bars; c.S.vert = !!base.S.bars; }), { holdSec: 1.2, caption: base.S.bars ? 'Vertical Bars' : 'Scatter Dots' }),
        makeStep(clone(c => { c.S.bars = !base.S.bars; c.S.vert = !base.S.bars; if (c.S.bars && !c.S.priceBars) c.S.priceBars = 'sub_cost'; }), { holdSec: 1.3, caption: base.S.bars ? 'Scatter Dots' : 'Vertical Bars' }),
      ];
    }
    // Default: exact current screen as a single clean step (ready for user to capture or record more)
    return [makeStep(base, { holdSec: 1.2, caption: 'Current View' })];
  }

  function makePaneBSnap(snapA) {
    if (st.comparePreset === 'custom' && st.paneBSnap) return structuredClone(st.paneBSnap);
    const c = structuredClone(snapA);
    if (st.comparePreset === 'sub-api') { c.S.x = snapA.S.x === 'cost' ? 'sub_cost' : 'cost'; c.S.priced = false; c.S.apiOnly = false; }
    else if (st.comparePreset === 'lin-toe') { c.S.bars = false; c.S.xscale = snapA.S.xscale === 'toe' ? 'lin' : 'toe'; }
    else if (st.comparePreset === 'tiers') { c.S.x = 'sub_cost'; c.S.tier = snapA.S.tier === 200 ? 20 : 200; }
    else if (st.comparePreset === 'local') { c.L.on = !snapA.L.on; }
    else if (st.comparePreset === 'bars') { c.S.bars = !snapA.S.bars; c.S.vert = c.S.bars; }
    return c;
  }

  function paneTitles(snapA, snapB) {
    if (st.comparePreset === 'custom') return ['A · Current View', `B · ${st.paneBLabel || 'View B'}`];
    if (st.comparePreset === 'sub-api') return snapA.S.x === 'cost' ? ['A · API $/task', `B · Sub ${snapB.S.tier ? '$' + snapB.S.tier : 'Top'}`] : [`A · Sub ${snapA.S.tier ? '$' + snapA.S.tier : 'Top'}`, 'B · API $/task'];
    if (st.comparePreset === 'lin-toe') return [`A · ${snapA.S.xscale.toUpperCase()}`, `B · ${snapB.S.xscale.toUpperCase()}`];
    if (st.comparePreset === 'tiers') return [`A · $${snapA.S.tier || 'Top'}`, `B · $${snapB.S.tier || 'Top'}`];
    if (st.comparePreset === 'local') {
      const rig = (snapA.L?.name || 'Local').split(' (')[0];
      return snapA.L.on ? [`A · Local ${rig}`, 'B · Cloud'] : ['A · Cloud', `B · Local ${rig}`];
    }
    if (st.comparePreset === 'bars') return snapA.S.bars ? ['A · Vertical Bars', 'B · Scatter Dots'] : ['A · Scatter Dots', 'B · Vertical Bars'];
    return ['View A', 'View B'];
  }

  // ---- Timeline Construction (Exact Native BenchHub Transition Duration = NATIVE_SETTLE / speed) ----
  function transDurationSec() {
    return NATIVE_SETTLE / clamp(st.speed, 0.2, 2.5);
  }

  function buildTimeline(steps = st.steps, loop = st.loop) {
    if (!steps.length) return { segs: [], totalSec: 0 };
    const order = steps.map((_, i) => i);
    if (loop === 'pingpong' && steps.length >= 2) {
      for (let i = steps.length - 2; i >= 1; i--) order.push(i);
    }
    const transDur = transDurationSec();
    const segs = [];
    let t = 0;
    for (let k = 0; k < order.length; k++) {
      const idx = order[k], step = steps[idx];
      const hold = Math.max(0.1, Number(step.holdSec) || 1.2);
      segs.push({ kind: 'hold', fromIdx: idx, toIdx: idx, start: t, end: t + hold, dur: hold, step });
      t += hold;
      const hasNext = k + 1 < order.length || (loop === 'cycle' && order.length >= 2) || (loop === 'pingpong' && order.length >= 2);
      if (hasNext) {
        const nextIdx = k + 1 < order.length ? order[k + 1] : order[0];
        if (nextIdx !== idx) {
          segs.push({ kind: 'trans', fromIdx: idx, toIdx: nextIdx, start: t, end: t + transDur, dur: transDur, step: steps[nextIdx] });
          t += transDur;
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

  // Native BenchHub spring progress (W_POS = 32) for syncing HUD toggle thumb cleanly with dots & grid!
  function nativeSpringAt(simSec) {
    if (simSec <= 0) return 0;
    if (simSec >= NATIVE_SETTLE) return 1;
    const w = 32, e = Math.exp(-w * simSec);
    return clamp(1 - (1 + w * simSec) * e, 0, 1);
  }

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

  // ---- Crisp Canvas HUD & Animated Setting Toggles Renderer ----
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
    for (const p of rampStr.split(',')) {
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
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = dark ? '#18181d' : '#f4f4f7';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = opts.accentBorder ? pal.accent : pal.line;
    ctx.stroke();

    ctx.save();
    roundRectPath(ctx, x + 1, y + 1, w - 2, h - 2, r - 1);
    ctx.clip();
    const tw = (w - 2) / labels.length;
    ctx.fillStyle = pal.accent;
    ctx.fillRect(x + 1 + pos * tw, y + 1, tw, h - 2);

    if (changed && opts.cursor && opts.rawU > 0 && opts.rawU < 0.5) {
      const rp = opts.rawU / 0.5;
      const cx = x + (toIdx + 0.5) * segW, cy = y + h / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 4 + rp * (segW * 0.65), 0, Math.PI * 2);
      ctx.strokeStyle = dark ? `rgba(255,255,255,${(1 - rp) * 0.7})` : `rgba(28,102,201,${(1 - rp) * 0.7})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();

    ctx.font = `700 ${opts.fontSize ?? 11}px ${pal.family}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < labels.length; i++) {
      const sx = x + i * segW;
      if (i > 0) {
        ctx.fillStyle = opts.accentBorder ? pal.accent : pal.line;
        ctx.fillRect(sx, y + 2, 1, h - 4);
      }
      const activeAmt = clamp(1 - Math.abs(pos - i), 0, 1);
      ctx.fillStyle = activeAmt > 0.5 ? pal.bg : pal.text;
      ctx.fillText(labels[i], sx + segW / 2, y + h / 2 + (opts.ramps ? -1 : 0.5));
      if (opts.ramps?.[i]) {
        const bx = sx + 5, bw = segW - 10, by = y + h - 3.5;
        if (activeAmt > 0.5) { ctx.fillStyle = pal.bg; ctx.fillRect(bx, by, bw, 2); }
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
    ctx.fillStyle = dark ? '#18181d' : '#f4f4f7';
    ctx.fill();
    if (onAmt > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp(onAmt, 0, 1);
      ctx.fillStyle = opts.accentFill ? pal.accent : (dark ? '#23324a' : '#dceaff');
      ctx.fill();
      ctx.restore();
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

  function drawPaneHUD(ctx, rect, info, opts) {
    const { x: rx, y: ry, w: rw, h: rh } = rect;
    const { fromSnap, toSnap, toFrame, hudU, rawU, isTrans, changedToggles, pal, dark, paneBadge, caption } = info;
    const ov = opts.overlays;
    const scale = clamp(rw / 960, 0.75, 1.2);
    const padX = Math.round(14 * scale);
    const topH = Math.round(38 * scale);
    const botH = Math.round(28 * scale);
    const botY = ry + rh - botH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();

    // 1) Plot-edge scale-ramp hairlines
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

    // 2) Top HUD bar: Axis titles (left) + Animated Setting Toggles (right)
    const barY = ry + Math.round(7 * scale);
    const pillH = Math.round(24 * scale);
    const fSz = Math.round(11.5 * scale);
    const sA = fromSnap.S, sB = toSnap.S, lA = fromSnap.L || {}, lB = toSnap.L || {};

    let leftEnd = rx + padX;
    if (ov.axes) {
      const yName = B.colLabel(sB.y), xName = B.colLabel(sB.x);
      const yPrev = B.colLabel(sA.y), xPrev = B.colLabel(sA.x);
      const cy = barY + pillH / 2;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      ctx.fillStyle = pal.accent;
      ctx.font = `800 ${Math.round(10 * scale)}px ${pal.family}`;
      ctx.fillText(sB.bars ? 'BARS' : 'Y', leftEnd, cy);
      leftEnd += Math.round((sB.bars ? 34 : 14) * scale);

      const drawSwapText = (oldT, newT, chg, font) => {
        ctx.font = font;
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
        return Math.min(Math.max(120, rw * 0.42), ctx.measureText(newT).width);
      };
      leftEnd += drawSwapText(yPrev, yName, isTrans && yName !== yPrev, `700 ${Math.round(13.5 * scale)}px ${pal.family}`) + Math.round(8 * scale);

      if (!sB.bars) {
        ctx.fillStyle = pal.dim;
        ctx.font = `500 ${Math.round(11.5 * scale)}px ${pal.family}`;
        ctx.fillText('vs', leftEnd, cy);
        leftEnd += Math.round(18 * scale);
        leftEnd += drawSwapText(xPrev, xName, isTrans && xName !== xPrev, `600 ${Math.round(12.5 * scale)}px ${pal.family}`) + Math.round(10 * scale);
      }
    }

    if (ov.toggles !== 'none') {
      const showAll = ov.toggles === 'all';
      const has = k => showAll || changedToggles.has(k);
      const pills = [];
      const basOf = s => (s.priced ? 0 : s.apiOnly ? 2 : 1);
      const scIdx = v => (v === 'log' ? 1 : v === 'toe' ? 2 : 0);
      const pulse = isTrans && rawU < 0.4 ? 1 - rawU / 0.4 : 0;

      if (has('xscale') && !sB.bars) {
        const ramps = ['lin', 'log', 'toe'].map(m => toFrame?.drawing?.ramps?.x?.[m]);
        pills.push({ kind: 'seg', labels: ['LIN', 'LOG', 'TOE'], from: scIdx(sA.xscale), to: scIdx(sB.xscale), accentBorder: true, ramps, segW: Math.round(36 * scale) });
      }
      if (has('yscale')) {
        const ramps = ['lin', 'log', 'toe'].map(m => toFrame?.drawing?.ramps?.y?.[m]);
        pills.push({ kind: 'seg', labels: ['Y:LIN', 'LOG', 'TOE'], from: scIdx(sA.yscale), to: scIdx(sB.yscale), accentBorder: true, ramps, segW: Math.round(40 * scale) });
      }
      if (has('x') && (sA.x === 'sub_cost' || sA.x === 'cost') && (sB.x === 'sub_cost' || sB.x === 'cost')) {
        pills.push({ kind: 'seg', labels: ['Sub $', 'API $'], from: sA.x === 'cost' ? 1 : 0, to: sB.x === 'cost' ? 1 : 0, accentBorder: true, segW: Math.round(46 * scale) });
      }
      if (has('basis')) {
        pills.push({ kind: 'seg', labels: ['Sub', 'Both', 'API'], from: basOf(sA), to: basOf(sB), segW: Math.round(38 * scale) });
      }
      if (has('tier')) {
        const tLabel = sB.tier ? `$${sB.tier}` : 'Top';
        pills.push({ kind: 'chip', text: tLabel, on: 1, accentFill: true, pulse: sA.tier !== sB.tier ? pulse : 0 });
      }
      if (has('local')) {
        const onA = lA.on ? 1 : 0, onB = lB.on ? 1 : 0;
        const rig = (lB.name || 'Local').split(' (')[0];
        pills.push({ kind: 'chip', text: onB ? `Local · ${rig}` : 'Local Off', on: isTrans ? lerp(onA, onB, hudU) : onB, dot: true, pulse: onA !== onB ? pulse : 0 });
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

      const gap = Math.round(6 * scale);
      let cursorX = rx + rw - padX;
      for (let i = pills.length - 1; i >= 0; i--) {
        const p = pills[i];
        let pw = p.kind === 'seg' ? p.segW * p.labels.length : (() => {
          ctx.font = `600 ${fSz}px ${pal.family}`;
          return Math.ceil(ctx.measureText(p.text).width + 20 + (p.dot ? 12 : 0));
        })();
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

    // 3) Side-by-Side Pane Badge (cleanly tucked in bottom-right above legend so Pareto frontier stays unobstructed)
    if (paneBadge && ov.badge) {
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

    // 4) Bottom strip: Lab legend + Step caption + BenchHub mark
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

  // ---- Deterministic Render Session (Exact Native BenchHub Springs!) ----
  function createRenderSession(width, height, opts = {}) {
    const dark = st.theme === 'auto' ? B.darkNow() : st.theme === 'dark';
    const pal = Paint.studio.palette(dark);
    const tl = buildTimeline(st.steps, st.loop);
    const changedToggles = detectChangedToggles(st.steps);

    const panes = [];
    if (st.mode === 'split-ab') {
      const half = Math.floor(width / 2);
      const stepsB = st.steps.map(s => ({ ...s, snap: makePaneBSnap(s.snap) }));
      const [lblA, lblB] = paneTitles(st.steps[0].snap, stepsB[0].snap);
      panes.push({ id: 'a', rect: { x: 0, y: 0, w: half, h: height }, steps: st.steps, label: lblA });
      panes.push({ id: 'b', rect: { x: half, y: 0, w: width - half, h: height }, steps: stepsB, label: lblB });
    } else {
      panes.push({ id: 'main', rect: { x: 0, y: 0, w: width, h: height }, steps: st.steps, label: '' });
    }

    const builtPanes = panes.map(p => {
      const scale = clamp(p.rect.w / 960, 0.75, 1.2);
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
      const spd = clamp(st.speed, 0.2, 2.5);
      // Convert elapsed transition time into BenchHub's exact native spring time (0 .. NATIVE_SETTLE)
      const simHead = isTrans ? Math.max(0, localT * spd) : NATIVE_SETTLE;
      const shutterSec = isTrans && st.blur > 0 ? (1 / Math.max(10, exportFps)) * st.blur * spd : 0;
      const simTail = isTrans ? Math.max(0, simHead - shutterSec) : NATIVE_SETTLE;
      const settled = !isTrans || simTail >= NATIVE_SETTLE;
      const springU = isTrans ? nativeSpringAt(simHead) : 1;
      const rawU = isTrans ? clamp(localT / seg.dur, 0, 1) : 1;

      for (const p of builtPanes) {
        const fromF = p.frames[seg.fromIdx], toF = p.frames[seg.toIdx];
        const fromSnap = p.steps[seg.fromIdx].snap, toSnap = p.steps[seg.toIdx].snap;
        const mKey = `${seg.kind}|${seg.fromIdx}|${seg.toIdx}`;
        if (p.mountedKey !== mKey) {
          p.mountedKey = mKey;
          if (toF.kind === 'dots') Paint.studio.mountScene(p.canvas, toF.drawing, isTrans && fromF.kind === 'dots' ? fromF.drawing : null);
          else Paint.studio.mountBars(p.canvas, toF.scene, isTrans && fromF.kind === 'bars' ? fromF.scene : null);
          if (isTrans && fromF.kind !== toF.kind) {
            if (fromF.kind === 'dots') Paint.studio.mountScene(p.canvasAlt, fromF.drawing, null);
            else Paint.studio.mountBars(p.canvasAlt, fromF.scene, null);
          }
        }

        const ov = {
          tHead: simHead, tTail: simTail, shutterSec, settled, dpr: 1, dark,
          labelScale: st.overlays.labelBoost ? 1.14 : 1.0,
          propStep: springU,
        };
        if (toF.kind === 'dots') Paint.studio.renderSceneAt(p.canvas, ov);
        else Paint.studio.renderBarsAt(p.canvas, ov);

        mctx.save();
        mctx.fillStyle = pal.bg;
        mctx.fillRect(p.rect.x, p.rect.y, p.rect.w, p.rect.h);
        if (isTrans && fromF.kind !== toF.kind) {
          if (fromF.kind === 'dots') Paint.studio.renderSceneAt(p.canvasAlt, { ...ov, settled: true });
          else Paint.studio.renderBarsAt(p.canvasAlt, { ...ov, settled: true });
          mctx.save();
          mctx.globalAlpha = 1 - springU;
          mctx.drawImage(p.canvasAlt, p.rect.x, p.rect.y + p.topH, p.rect.w, p.chartH);
          mctx.globalAlpha = springU;
          mctx.drawImage(p.canvas, p.rect.x, p.rect.y + p.topH, p.rect.w, p.chartH);
          mctx.restore();
        } else {
          mctx.drawImage(p.canvas, p.rect.x, p.rect.y + p.topH, p.rect.w, p.chartH);
        }

        const diff = B.describeDiff(fromSnap, toSnap);
        const cap = seg.step.caption || (isTrans ? diff.summary : '');
        drawPaneHUD(mctx, p.rect, {
          fromSnap, toSnap, toFrame: toF,
          hudU: springU, rawU, isTrans, changedToggles, pal, dark,
          paneBadge: p.label, caption: cap,
        }, { overlays: st.overlays });
        mctx.restore();
      }

      if (builtPanes.length > 1) {
        mctx.fillStyle = pal.line;
        for (let i = 1; i < builtPanes.length; i++) mctx.fillRect(builtPanes[i].rect.x, 0, 1, height);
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
  // PURE-JS STREAMING ENCODERS (MP4 H.264, WebM VP9, Animated WebP, GIF89a)
  // =========================================================================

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
    const box = (type, ...parts) => { const body = cat(...parts); return cat(u32(body.length + 8), str(type), body); };
    const fullBox = (type, ver, flags, ...parts) => box(type, new Uint8Array([ver, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255]), ...parts);

    const totalDur = samples.reduce((s, x) => s + x.dur, 0) || 1;
    const ftyp = box('ftyp', str('isom'), u32(0x200), str('isomiso2avc1mp41'));

    const sttsRuns = [];
    for (const s of samples) {
      const d = Math.max(1, Math.round(s.dur));
      if (sttsRuns.length && sttsRuns[sttsRuns.length - 1].d === d) sttsRuns[sttsRuns.length - 1].n++;
      else sttsRuns.push({ n: 1, d });
    }
    const sttsData = new Uint8Array(4 + sttsRuns.length * 8), sttsV = new DataView(sttsData.buffer);
    sttsV.setUint32(0, sttsRuns.length);
    sttsRuns.forEach((r, i) => { sttsV.setUint32(4 + i * 8, r.n); sttsV.setUint32(8 + i * 8, r.d); });

    const syncs = [];
    samples.forEach((s, i) => { if (s.key) syncs.push(i + 1); });
    const stssData = new Uint8Array(4 + syncs.length * 4), stssV = new DataView(stssData.buffer);
    stssV.setUint32(0, syncs.length);
    syncs.forEach((idx, i) => stssV.setUint32(4 + i * 4, idx));

    const stszData = new Uint8Array(8 + samples.length * 4), stszV = new DataView(stszData.buffer);
    stszV.setUint32(0, 0); stszV.setUint32(4, samples.length);
    samples.forEach((s, i) => stszV.setUint32(8 + i * 4, s.data.length));

    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1));
    const colr = box('colr', str('nclx'), u16(1), u16(1), u16(1), new Uint8Array([0x00]));
    const avc1 = box('avc1',
      new Uint8Array(6), u16(1), new Uint8Array(16), u16(width), u16(height),
      u32(0x00480000), u32(0x00480000), u32(0), u16(1),
      new Uint8Array(32), u16(0x0018), u16(0xffff),
      box('avcC', avcC), colr
    );
    const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

    const makeMoov = mdatDataOffset => {
      const stco = fullBox('stco', 0, 0, u32(1), u32(mdatDataOffset));
      const stbl = box('stbl', stsd, fullBox('stts', 0, 0, sttsData), fullBox('stss', 0, 0, stssData), stsc, fullBox('stsz', 0, 0, stszData), stco);
      const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
      const minf = box('minf', fullBox('vmhd', 0, 1, new Uint8Array(8)), dinf, stbl);
      const hdlr = fullBox('hdlr', 0, 0, u32(0), str('vide'), new Uint8Array(12), str('VideoHandler\0'));
      const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(totalDur), u16(0x55c4), u16(0));
      const mat = cat(u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000));
      const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(totalDur), new Uint8Array(8), u16(0), u16(0), u16(0), u16(0), mat, u32(width << 16), u32(height << 16));
      const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(timescale), u32(totalDur), u32(0x00010000), u16(0x0100), new Uint8Array(10), mat, new Uint8Array(24), u32(2));
      return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)));
    };

    const mdatOffset = ftyp.length + makeMoov(0).length + 8;
    const moov = makeMoov(mdatOffset);
    let mdatPayload = 0;
    for (const s of samples) mdatPayload += s.data.length;
    return new Blob([ftyp, moov, cat(u32(mdatPayload + 8), str('mdat')), ...samples.map(s => s.data)], { type: 'video/mp4' });
  }

  function buildWebM(samples, { width, height, codecId, durationMs }) {
    const uBytes = (v, n) => { const a = new Uint8Array(n); for (let i = n - 1; i >= 0; i--) { a[i] = v & 255; v = Math.floor(v / 256); } return a; };
    const vint = len => { let n = 1; while (len >= Math.pow(2, 7 * n) - 1) n++; const a = uBytes(len, n); a[0] |= 1 << (8 - n); return a; };
    const cat = (...arrs) => { let n = 0; for (const a of arrs) n += a.length; const out = new Uint8Array(n); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
    const idB = id => { const b = []; for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v & 255); return new Uint8Array(b); };
    const el = (id, data) => cat(idB(id), vint(data.length), data);
    const elU = (id, v) => { let n = 1; while (v >= Math.pow(2, 8 * n)) n++; return el(id, uBytes(v, n)); };
    const elS = (id, s) => el(id, new Uint8Array([...s].map(c => c.charCodeAt(0))));
    const elF64 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return el(id, b); };

    const ebml = el(0x1A45DFA3, cat(elU(0x4286, 1), elU(0x42F7, 1), elU(0x42F2, 4), elU(0x42F3, 8), elS(0x4282, 'webm'), elU(0x4287, 4), elU(0x4285, 2)));
    const info = el(0x1549A966, cat(elU(0x2AD7B1, 100000), elF64(0x4489, Math.max(1, durationMs * 10)), elS(0x4D80, 'BenchHub'), elS(0x5741, 'BenchHub Studio')));
    const tracks = el(0x1654AE6B, el(0xAE, cat(elU(0xD7, 1), elU(0x73C5, 1), elU(0x83, 1), elS(0x86, codecId), el(0xE0, cat(elU(0xB0, width), elU(0xBA, height))))));

    const clusters = [];
    let cBlocks = [], cStart = 0;
    const flushCluster = () => { if (!cBlocks.length) return; clusters.push(el(0x1F43B675, cat(elU(0xE7, cStart), ...cBlocks))); cBlocks = []; };
    for (const s of samples) {
      const tc = Math.round(s.tsMs * 10);
      if (cBlocks.length && (tc - cStart > 25000 || (s.key && tc - cStart > 10000))) flushCluster();
      if (!cBlocks.length) cStart = tc;
      const rel = clamp(tc - cStart, -32768, 32767);
      cBlocks.push(el(0xA3, cat(new Uint8Array([0x81, (rel >> 8) & 255, rel & 255, s.key ? 0x80 : 0x00]), s.data)));
    }
    flushCluster();
    const segBody = cat(info, tracks, ...clusters);
    return new Blob([ebml, cat(idB(0x18538067), vint(segBody.length), segBody)], { type: 'video/webm' });
  }

  function extractWebPFramePayload(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf), chunks = [];
    let off = 12;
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
      const out = new Uint8Array(8 + body.length + (body.length & 1));
      for (let i = 0; i < 4; i++) out[i] = fourcc.charCodeAt(i);
      new DataView(out.buffer).setUint32(4, body.length, true);
      out.set(body, 8);
      return out;
    };
    const vp8x = chunk('VP8X', new Uint8Array([0x12, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]));
    const anim = chunk('ANIM', new Uint8Array([0, 0, 0, 255, 0, 0]));
    const anmfs = frames.map(f => {
      let pLen = 0; for (const c of f.payload) pLen += c.length;
      const body = new Uint8Array(16 + pLen);
      body.set([...u24(f.x >> 1), ...u24(f.y >> 1), ...u24(f.w - 1), ...u24(f.h - 1), ...u24(Math.max(10, Math.round(f.durMs))), 0x02], 0);
      let o = 16; for (const c of f.payload) { body.set(c, o); o += c.length; }
      return chunk('ANMF', body);
    });
    let total = 4 + vp8x.length + anim.length;
    for (const a of anmfs) total += a.length;
    const hdr = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]);
    new DataView(hdr.buffer).setUint32(4, total, true);
    return new Blob([hdr, vp8x, anim, ...anmfs], { type: 'image/webp' });
  }

  const GIF_WORKER_SRC = `
    let W = 0, H = 0, quality = 'crisp', pal = null, lut = null, prevIdx = null, outChunks = [], pending = null;
    const TRANS = 255;
    function buildPalette(seedRGB, sampleRGBA) {
      const cols = [], seen = new Set();
      const pushCol = (r, g, b) => {
        if (cols.length >= 255) return;
        const k = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
        if (seen.has(k)) return; seen.add(k); cols.push([r, g, b]);
      };
      for (const c of seedRGB) pushCol(c[0], c[1], c[2]);
      const hist = new Uint32Array(32768);
      for (let i = 0; i < sampleRGBA.length; i += 4) hist[((sampleRGBA[i] >> 3) << 10) | ((sampleRGBA[i + 1] >> 3) << 5) | (sampleRGBA[i + 2] >> 3)]++;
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
      lut = new Uint8Array(32768);
      for (let r = 0; r < 32; r++) {
        const R = r * 8 + 4;
        for (let g = 0; g < 32; g++) {
          const G = g * 8 + 4;
          for (let b = 0; b < 32; b++) {
            const B = b * 8 + 4;
            let best = 0, bestD = 1e9;
            for (let i = 0; i < 255; i++) {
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
      const out = [8];
      let sub = new Uint8Array(256), subLen = 0, bitBuf = 0, bitCnt = 0;
      const emitByte = b => { sub[subLen++] = b; if (subLen === 255) { out.push(255); for (let i = 0; i < 255; i++) out.push(sub[i]); subLen = 0; } };
      const emitCode = (c, bits) => { bitBuf |= c << bitCnt; bitCnt += bits; while (bitCnt >= 8) { emitByte(bitBuf & 255); bitBuf >>>= 8; bitCnt -= 8; } };
      const hKey = new Int32Array(8192), hVal = new Int16Array(8192);
      let codeBits = 9, nextCode = 258;
      const reset = () => { hKey.fill(-1); codeBits = 9; nextCode = 258; };
      reset(); emitCode(256, codeBits);
      if (indices.length) {
        let prefix = indices[0];
        for (let i = 1; i < indices.length; i++) {
          const k = indices[i], key = (prefix << 8) | k;
          let slot = ((prefix << 5) ^ k) & 8191, found = -1;
          while (hKey[slot] !== -1) { if (hKey[slot] === key) { found = hVal[slot]; break; } slot = (slot + 1) & 8191; }
          if (found !== -1) prefix = found;
          else {
            emitCode(prefix, codeBits);
            if (nextCode < 4096) { hKey[slot] = key; hVal[slot] = nextCode++; if (nextCode > (1 << codeBits) && codeBits < 12) codeBits++; }
            else { emitCode(256, codeBits); reset(); }
            prefix = k;
          }
        }
        emitCode(prefix, codeBits);
      }
      emitCode(257, codeBits);
      if (bitCnt > 0) emitByte(bitBuf & 255);
      if (subLen > 0) { out.push(subLen); for (let i = 0; i < subLen; i++) out.push(sub[i]); }
      out.push(0);
      return new Uint8Array(out);
    }
    function flushPending() {
      if (!pending) return;
      const { x, y, w, h, pixels, delayCs, hasTrans } = pending;
      const d = Math.max(2, Math.min(65535, Math.round(delayCs)));
      outChunks.push(
        new Uint8Array([0x21, 0xF9, 0x04, hasTrans ? 0x05 : 0x04, d & 255, (d >> 8) & 255, TRANS, 0x00]),
        new Uint8Array([0x2C, x & 255, (x >> 8) & 255, y & 255, (y >> 8) & 255, w & 255, (w >> 8) & 255, h & 255, (h >> 8) & 255, 0x00]),
        lzwEncode(pixels)
      );
      pending = null;
    }
    onmessage = e => {
      const m = e.data;
      if (m.cmd === 'init') { W = m.w; H = m.h; quality = m.quality || 'crisp'; pal = lut = prevIdx = pending = null; outChunks = []; postMessage({ ok: true }); }
      else if (m.cmd === 'frame') {
        const rgba = new Uint8Array(m.rgba);
        if (!pal) {
          buildPalette(m.seedRGB, rgba);
          outChunks.push(
            new Uint8Array([0x47,0x49,0x46,0x38,0x39,0x61, W & 255, (W >> 8) & 255, H & 255, (H >> 8) & 255, 0xF7, 0, 0]),
            pal,
            new Uint8Array([0x21,0xFF,0x0B, 0x4E,0x45,0x54,0x53,0x43,0x41,0x50,0x45,0x32,0x2E,0x30, 0x03,0x01,0,0,0])
          );
        }
        const total = W * H, cur = new Uint8Array(total);
        for (let p = 0, o = 0; p < total; p++, o += 4) cur[p] = lut[((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3)];
        if (!prevIdx) {
          prevIdx = cur; pending = { x: 0, y: 0, w: W, h: H, pixels: cur.slice(), delayCs: m.delayCs, hasTrans: false };
        } else {
          let minX = W, minY = H, maxX = -1, maxY = -1;
          for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < W; x++) if (cur[row + x] !== prevIdx[row + x]) {
              if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
          }
          if (maxX < minX) { if (pending) pending.delayCs += m.delayCs; }
          else {
            flushPending();
            const dw = maxX - minX + 1, dh = maxY - minY + 1, sub = new Uint8Array(dw * dh);
            let k = 0;
            for (let y = minY; y <= maxY; y++) { const row = y * W; for (let x = minX; x <= maxX; x++, k++) sub[k] = cur[row + x] === prevIdx[row + x] ? TRANS : cur[row + x]; }
            prevIdx = cur; pending = { x: minX, y: minY, w: dw, h: dh, pixels: sub, delayCs: m.delayCs, hasTrans: true };
          }
        }
        postMessage({ frameDone: true });
      } else if (m.cmd === 'finish') {
        flushPending(); outChunks.push(new Uint8Array([0x3B]));
        const blob = new Blob(outChunks, { type: 'image/gif' });
        outChunks = []; prevIdx = null;
        postMessage({ done: true, blob });
      }
    };
  `;

  function buildGifSeedColors(pal) {
    const parseCss = css => {
      const m = /#([0-9a-f]{6})/i.exec(css);
      if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
      const n = String(css).match(/\d+/g);
      return n && n.length >= 3 ? [+n[0], +n[1], +n[2]] : [128, 128, 128];
    };
    const bg = parseCss(pal.bg), tx = parseCss(pal.text), dm = parseCss(pal.dim), gr = parseCss(pal.grid), ac = parseCss(pal.accent);
    const out = [bg, tx, dm, gr, ac, [255, 255, 255], [0, 0, 0]];
    for (const target of [tx, dm, ac]) {
      for (let i = 1; i <= 7; i++) {
        const f = i / 8;
        out.push([Math.round(lerp(bg[0], target[0], f)), Math.round(lerp(bg[1], target[1], f)), Math.round(lerp(bg[2], target[2], f))]);
      }
    }
    for (const css of B.allColors()) out.push(parseCss(css));
    return out;
  }

  function buildFrameSchedule(tl, fps, compressHolds) {
    const dt = 1 / fps, frames = [];
    for (const seg of tl.segs) {
      if (seg.kind === 'hold' && compressHolds) {
        frames.push({ tSec: seg.start, durSec: seg.dur, key: true, reuse: false });
      } else {
        const n = Math.max(1, Math.round(seg.dur * fps));
        for (let i = 0; i < n; i++) frames.push({ tSec: seg.start + i * dt, durSec: dt, key: i === 0, reuse: seg.kind === 'hold' && i > 0 });
      }
    }
    return frames;
  }

  async function runExport(onProgress) {
    if (!st.steps.length) throw new Error('Add at least one step first.');
    const [rawW, rawH] = st.res.split('x').map(Number);
    const width = rawW & ~1, height = rawH & ~1;
    const fmt = st.format;
    const slowFactor = (fmt === 'gif' && st.gifMode === 'slowmo') ? 50 / st.fps : 1;
    const sampleFps = fmt === 'gif' && st.gifMode === 'realtime' ? 50 : st.fps;
    const session = createRenderSession(width, height, { willReadFrequently: fmt === 'gif' || fmt === 'webp' });
    const t0 = performance.now();

    try {
      if (fmt === 'mp4' || fmt === 'webm') {
        if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
          throw new Error('WebCodecs VideoEncoder is unavailable in this browser. Switch to WebP or GIF.');
        }
        const candidates = fmt === 'mp4'
          ? ['avc1.64003c', 'avc1.640034', 'avc1.640033', 'avc1.640032', 'avc1.64002a', 'avc1.4d0033', 'avc1.4d002a', 'avc1.42002a']
          : ['vp09.00.51.08', 'vp09.00.41.08', 'vp09.00.31.08', 'vp8'];
        const brMult = st.bitrate === 'high' ? 0.16 : st.bitrate === 'compact' ? 0.055 : 0.095;
        const bitrate = clamp(Math.round(width * height * sampleFps * brMult), 800_000, 18_000_000);

        let chosen = null;
        for (const codec of candidates) {
          const cfg = { codec, width, height, framerate: sampleFps, bitrate, bitrateMode: 'variable', ...(fmt === 'mp4' ? { avc: { format: 'avc' } } : {}) };
          try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) { chosen = cfg; break; } } catch {}
        }
        if (!chosen) throw new Error(`No supported ${fmt.toUpperCase()} codec at ${width}×${height} @ ${sampleFps} FPS.`);

        const frames = buildFrameSchedule(session.tl, sampleFps, false);
        const samples = [];
        let avcC = null, encErr = null;
        const timescale = 240000;
        const encoder = new VideoEncoder({
          output: (chunk, meta) => {
            if (meta?.decoderConfig?.description && !avcC) avcC = new Uint8Array(meta.decoderConfig.description);
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            samples.push({ data, key: chunk.type === 'key', tsMs: chunk.timestamp / 1000, dur: Math.max(1, Math.round(((chunk.duration || (1e6 / sampleFps)) / 1e6) * timescale)) });
          },
          error: e => { encErr = e; },
        });
        encoder.configure(chosen);

        let tsUs = 0;
        const outDtUs = Math.round(1e6 / sampleFps);
        for (let i = 0; i < frames.length; i++) {
          if (st.cancelExport) { encoder.close(); return null; }
          if (encErr) throw encErr;
          const f = frames[i];
          if (!f.reuse) session.renderAt(f.tSec, st.fps);
          const vf = new VideoFrame(session.master, { timestamp: tsUs, duration: outDtUs });
          encoder.encode(vf, { keyFrame: i === 0 || (i % Math.max(sampleFps * 2, 60) === 0) });
          vf.close();
          tsUs += outDtUs;
          while (encoder.encodeQueueSize > 8 && !encErr && !st.cancelExport) await new Promise(r => setTimeout(r, 4));
          if (i % 6 === 0 || i === frames.length - 1) {
            onProgress((i + 1) / frames.length, `Encoding ${fmt.toUpperCase()} · frame ${i + 1}/${frames.length}`);
            await new Promise(r => setTimeout(r, 0));
          }
        }
        await encoder.flush();
        encoder.close();
        if (encErr) throw encErr;

        const blob = fmt === 'mp4'
          ? buildMP4(samples, { width, height, timescale, avcC })
          : buildWebM(samples, { width, height, codecId: chosen.codec.startsWith('vp09') ? 'V_VP9' : 'V_VP8', durationMs: tsUs / 1000 });
        return { blob, ext: fmt, mime: blob.type, width, height, fps: sampleFps, frames: samples.length, elapsedMs: performance.now() - t0 };
      }

      if (fmt === 'webp') {
        const frames = buildFrameSchedule(session.tl, sampleFps, true);
        const webpFrames = [], q = st.bitrate === 'high' ? 0.94 : st.bitrate === 'compact' ? 0.78 : 0.88;
        const cropCanvas = document.createElement('canvas'), cropCtx = cropCanvas.getContext('2d', { alpha: false });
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
                  if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
                }
              }
            }
            if (maxX < minX) { webpFrames[webpFrames.length - 1].durMs += f.durSec * 1000; continue; }
            rx = minX & ~1; ry = minY & ~1; rw = Math.min(width - rx, maxX - rx + 1); rh = Math.min(height - ry, maxY - ry + 1);
          }
          prevData = new Uint8ClampedArray(curData);
          if (cropCanvas.width !== rw || cropCanvas.height !== rh) { cropCanvas.width = rw; cropCanvas.height = rh; }
          cropCtx.drawImage(session.master, rx, ry, rw, rh, 0, 0, rw, rh);
          const singleBlob = await new Promise(res => cropCanvas.toBlob(res, 'image/webp', q));
          webpFrames.push({ x: rx, y: ry, w: rw, h: rh, durMs: f.durSec * 1000, payload: extractWebPFramePayload(await singleBlob.arrayBuffer()) });
          if (i % 3 === 0 || i === frames.length - 1) { onProgress((i + 1) / frames.length, `Encoding WebP · frame ${i + 1}/${frames.length}`); await new Promise(r => setTimeout(r, 0)); }
        }
        const blob = buildAnimatedWebP(webpFrames, width, height);
        return { blob, ext: 'webp', mime: 'image/webp', width, height, fps: sampleFps, frames: webpFrames.length, elapsedMs: performance.now() - t0 };
      }

      // GIF89a Worker
      const frames = buildFrameSchedule(session.tl, sampleFps, true);
      const workerUrl = URL.createObjectURL(new Blob([GIF_WORKER_SRC], { type: 'application/javascript' }));
      const worker = new Worker(workerUrl);
      const sendW = (msg, transfer = []) => new Promise((res, rej) => { worker.onmessage = e => res(e.data); worker.onerror = rej; worker.postMessage(msg, transfer); });
      try {
        await sendW({ cmd: 'init', w: width, h: height, quality: st.gifQuality });
        const seedRGB = buildGifSeedColors(session.pal);
        for (let i = 0; i < frames.length; i++) {
          if (st.cancelExport) { worker.terminate(); URL.revokeObjectURL(workerUrl); return null; }
          const f = frames[i];
          session.renderAt(f.tSec, st.fps);
          const img = session.mctx.getImageData(0, 0, width, height);
          await sendW({ cmd: 'frame', rgba: img.data.buffer, delayCs: Math.max(2, Math.round((f.durSec / slowFactor) * 100)), seedRGB: i === 0 ? seedRGB : null }, [img.data.buffer]);
          if (i % 2 === 0 || i === frames.length - 1) { onProgress((i + 1) / frames.length, `Encoding GIF89a · frame ${i + 1}/${frames.length}`); await new Promise(r => setTimeout(r, 0)); }
        }
        const res = await sendW({ cmd: 'finish' });
        worker.terminate(); URL.revokeObjectURL(workerUrl);
        return { blob: res.blob, ext: 'gif', mime: 'image/gif', width, height, fps: st.gifMode === 'slowmo' ? st.fps : 50, frames: frames.length, elapsedMs: performance.now() - t0 };
      } catch (err) {
        worker.terminate(); URL.revokeObjectURL(workerUrl); throw err;
      }
    } finally {
      session.dispose();
    }
  }

  // =========================================================================
  // CLEAN, FOCUSED COMPARISON & EXPORT STUDIO UI
  // =========================================================================

  function injectStyles() {
    if (document.getElementById('studio-css')) return;
    const style = document.createElement('style');
    style.id = 'studio-css';
    style.textContent = `
      #studio-backdrop { position:fixed; inset:0; z-index:40; background:rgba(0,0,0,.55); backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center; padding:16px; }
      #studio-backdrop[hidden] { display:none !important; }
      #studio-modal { width:min(1220px, 96vw); height:min(780px, 92vh); background:Canvas; color:CanvasText; border:1px solid var(--edge); border-radius:12px; box-shadow:0 24px 70px #0009; display:flex; flex-direction:column; overflow:hidden; font:12.5px/1.4 system-ui,sans-serif; }
      .st-head { display:flex; align-items:center; gap:8px; padding:9px 14px; border-bottom:1px solid var(--line); flex:none; flex-wrap:wrap; }
      .st-head h2 { margin:0; font-size:14px; font-weight:700; display:flex; align-items:center; gap:7px; }
      .st-badge { font-size:10px; font-weight:700; padding:1px 6px; border-radius:99px; background:color-mix(in srgb,var(--accent) 18%,transparent); color:var(--accent); text-transform:uppercase; letter-spacing:.05em; }
      .st-body { flex:1; min-height:0; display:grid; grid-template-columns:minmax(0, 1.45fr) 340px; }
      @media (max-width:920px) { .st-body { grid-template-columns:1fr; overflow:auto; } }
      .st-left { display:flex; flex-direction:column; min-width:0; min-height:0; border-right:1px solid var(--line); }
      .st-stage { flex:1; min-height:220px; background:color-mix(in srgb,var(--line) 45%,Canvas); display:flex; align-items:center; justify-content:center; position:relative; overflow:hidden; padding:12px; }
      #st-preview { max-width:100%; max-height:100%; border-radius:6px; box-shadow:0 6px 26px #0005; border:1px solid var(--line); background:Canvas; }
      .st-transport { display:flex; align-items:center; gap:8px; padding:7px 12px; border-top:1px solid var(--line); border-bottom:1px solid var(--line); background:Canvas; flex:none; }
      .st-transport input[type=range] { flex:1; accent-color:var(--accent); cursor:pointer; }
      .st-time { font-variant-numeric:tabular-nums; color:var(--dim); font-size:11.5px; min-width:86px; text-align:right; }
      .st-rail-wrap { padding:8px 12px 10px; background:Canvas; flex:none; max-height:175px; overflow:auto; }
      .st-rail-head { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:7px; }
      .st-steps { display:flex; gap:6px; overflow-x:auto; padding-bottom:4px; }
      .st-card { flex:none; width:156px; border:1px solid var(--line); border-radius:7px; padding:6px 8px; background:Canvas; cursor:pointer; transition:border-color 80ms, background-color 80ms; }
      .st-card:hover { border-color:var(--dim); }
      .st-card.on { border-color:var(--accent); background:color-mix(in srgb,var(--accent) 10%,Canvas); }
      .st-card-top { display:flex; align-items:center; justify-content:space-between; gap:4px; font-weight:600; font-size:11.5px; }
      .st-card-top span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .st-card-meta { font-size:10.5px; color:var(--dim); margin-top:2px; display:flex; justify-content:space-between; }
      .st-card-acts { display:flex; gap:3px; margin-top:5px; }
      .st-card-acts button { font-size:10.5px; padding:0 5px; border:1px solid var(--line); border-radius:4px; background:Canvas; cursor:pointer; }
      .st-card-acts button:hover { background:var(--hover); }
      .st-right { display:flex; flex-direction:column; min-height:0; overflow:auto; padding:10px 13px; gap:10px; }
      .st-sec { border:1px solid var(--line); border-radius:8px; padding:9px 10px; display:flex; flex-direction:column; gap:7px; }
      .st-sec-title { font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.06em; color:var(--dim); display:flex; align-items:center; justify-content:space-between; }
      .st-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .st-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .st-field { display:flex; flex-direction:column; gap:2px; font-size:11px; color:var(--dim); }
      .st-field input, .st-field select { width:100%; box-sizing:border-box; color:CanvasText; padding:3px 6px; border-radius:5px; }
      .st-pills { display:flex; flex-wrap:wrap; gap:4px; }
      .st-pill { all:unset; cursor:pointer; font-size:11px; padding:3px 8px; border:1px solid var(--edge); border-radius:5px; background:Canvas; color:var(--dim); white-space:nowrap; }
      .st-pill:hover { color:CanvasText; border-color:var(--dim); }
      .st-pill.on { background:var(--accent); border-color:var(--accent); color:Canvas; font-weight:600; }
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
  const $s = id => document.getElementById(id);

  function ensureDOM() {
    if (modalEl) return;
    injectStyles();
    const wrap = document.createElement('div');
    wrap.id = 'studio-backdrop';
    wrap.hidden = true;
    wrap.innerHTML = `
      <div id="studio-modal" role="dialog" aria-label="BenchHub Video & GIF Export Studio">
        <div class="st-head">
          <h2>Export Video &amp; GIF <span class="st-badge">60 · 120 · 240 FPS</span></h2>
          <div class="st-pills" id="st-share-presets" style="margin-left:6px"></div>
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
                <button class="b boxed" id="st-rec-btn" style="border-color:#e34948;color:#e34948">● Record Clicks</button>
                <button class="b boxed" id="st-add-step">+ Add Current View</button>
                <button class="b boxed" id="st-sync-screen" title="Reset steps to match what is on your screen right now">↻ Reset to Screen</button>
                <span style="color:var(--dim);font-size:11px;margin-left:auto">Uses BenchHub's exact live physics</span>
              </div>
              <div class="st-steps" id="st-steps"></div>
            </div>
          </div>
          <div class="st-right">
            <div class="st-sec">
              <div class="st-sec-title"><span>Quick Compare (From Your Screen)</span></div>
              <div class="st-pills" id="st-modes">
                <button class="st-pill on" data-mode="single">Animated Toggle</button>
                <button class="st-pill" data-mode="split-ab">Side-by-Side (A | B)</button>
              </div>
              <div class="st-pills" id="st-cmp-presets">
                <button class="st-pill on" data-cp="sub-api">Sub $ ↔ API $</button>
                <button class="st-pill" data-cp="lin-toe">LIN ↔ TOE</button>
                <button class="st-pill" data-cp="tiers">$20 / $100 / $200</button>
                <button class="st-pill" data-cp="local">Local GPU Off ↔ On</button>
                <button class="st-pill" data-cp="bars">Dots ↔ Bars</button>
              </div>
              <div id="st-ab-custom" class="st-row" style="display:none">
                <span style="font-size:11px;color:var(--dim)">Custom Pane B:</span>
                <button class="b boxed" id="st-cap-b" style="font-size:11px">Capture Current Screen as B</button>
              </div>
            </div>

            <div class="st-sec">
              <div class="st-sec-title"><span>Step Timing &amp; Native Motion</span></div>
              <div class="st-grid2">
                <label class="st-field">Hold Step (s)<input id="st-hold" type="number" min="0.2" max="10" step="0.1" value="1.2"></label>
                <label class="st-field">Animation Speed
                  <select id="st-speed">
                    <option value="0.35">0.35× (Slow)</option>
                    <option value="0.55">0.55× (Smooth)</option>
                    <option value="0.75" selected>0.75× (Balanced)</option>
                    <option value="1">1× (Live BenchHub)</option>
                    <option value="1.5">1.5× (Snappy)</option>
                  </select>
                </label>
              </div>
              <label class="st-field">Step Caption (optional)<input id="st-caption" type="text" placeholder="Auto from changed toggle…"></label>
            </div>

            <div class="st-sec">
              <div class="st-sec-title"><span>Overlays &amp; Legibility</span></div>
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
                    <option value="0.5">0.5× (180° Shutter)</option>
                    <option value="1" selected>1× (Native Shutter)</option>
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
                    <option value="realtime">50 FPS Real-Time</option>
                    <option value="slowmo">Slow-Mo (60/120/240Hz)</option>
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
      <span id="st-rec-count">Recording · 1 step</span>
      <button class="b boxed" id="st-rec-pause">Pause</button>
      <button class="st-primary" id="st-rec-stop" style="padding:3px 10px;font-size:11.5px">Finish &amp; Preview</button>
    `;
    document.body.append(recPillEl);
    bindUI();
  }

  function rebuildPreviewSession() {
    if (previewSession) { previewSession.dispose(); previewSession = null; }
    if (!st.open || !st.steps.length) return;
    const [rawW, rawH] = st.res.split('x').map(Number);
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
    pv.getContext('2d').drawImage(previewSession.master, 0, 0);
    $s('st-scrub').value = total > 0 ? (t / total).toFixed(4) : '0';
    $s('st-time').textContent = `${t.toFixed(2)} / ${total.toFixed(2)}s`;
  }

  function tickPreview(now) {
    if (!st.playing || !st.open) { previewRaf = 0; return; }
    const dt = previewLast ? Math.min(0.05, (now - previewLast) / 1000) : 0;
    previewLast = now;
    const total = previewSession?.tl.totalSec || 1;
    st.playTime += dt;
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

  function renderStepsUI() {
    const rail = $s('st-steps');
    rail.innerHTML = '';
    st.steps.forEach((step, idx) => {
      const card = document.createElement('div');
      card.className = 'st-card' + (idx === st.selectedStep ? ' on' : '');
      const prev = idx > 0 ? st.steps[idx - 1] : null;
      const diff = prev ? B.describeDiff(prev.snap, step.snap).summary : 'Start (Live Screen)';
      card.innerHTML = `
        <div class="st-card-top"><span>${stepLabel(step, idx)}</span></div>
        <div class="st-card-meta"><span>${diff.slice(0, 22)}</span><span>${step.holdSec}s</span></div>
        <div class="st-card-acts">
          <button data-a="load" title="Show on BenchHub">View</button>
          <button data-a="left" ${idx === 0 ? 'disabled' : ''}>←</button>
          <button data-a="right" ${idx === st.steps.length - 1 ? 'disabled' : ''}>→</button>
          <button data-a="del" ${st.steps.length <= 1 ? 'disabled' : ''} title="Delete">✕</button>
        </div>
      `;
      card.onclick = e => {
        const act = e.target.dataset?.a;
        if (act === 'load') { B.applyState(step.snap); return; }
        if (act === 'left' && idx > 0) { [st.steps[idx - 1], st.steps[idx]] = [st.steps[idx], st.steps[idx - 1]]; st.selectedStep = idx - 1; syncAll(); return; }
        if (act === 'right' && idx < st.steps.length - 1) { [st.steps[idx + 1], st.steps[idx]] = [st.steps[idx], st.steps[idx + 1]]; st.selectedStep = idx + 1; syncAll(); return; }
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
    $s('st-caption').value = step.caption || '';
    $s('st-speed').value = String(st.speed);
  }

  function syncCompareUI() {
    for (const b of $s('st-modes').children) b.classList.toggle('on', b.dataset.mode === st.mode);
    for (const b of $s('st-cmp-presets').children) b.classList.toggle('on', b.dataset.cp === st.comparePreset);
    $s('st-ab-custom').style.display = st.mode === 'split-ab' ? 'flex' : 'none';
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
        ? '✓ Auto-plays & loops everywhere (X.com, Discord, Slack, browsers). Tiny H.264 file.'
        : `✓ True ${st.fps} FPS H.264 MP4 — plays at full ${st.fps} FPS on Discord & browsers (use 60 FPS for X.com).`,
      webm: `✓ True ${st.fps} FPS VP9 WebM — smallest storage & razor-sharp text on Discord & web.`,
      webp: '✓ 24-bit Animated WebP (no 256-color banding), 60 FPS, auto-loops on Discord.',
      gif: st.gifMode === 'realtime'
        ? '✓ Real-time 50 FPS GIF (browsers clamp <20ms delays to 10 FPS) with super-sampled shutter blur.'
        : `✓ Slow-Mo GIF: encodes every exact ${st.fps}Hz frame at 20ms playback (${(50 / st.fps).toFixed(2)}× speed).`,
    };
    $s('st-fmt-hint').textContent = hints[st.format] || '';
  }

  function syncAll() {
    renderStepsUI();
    syncStepInspector();
    syncCompareUI();
    syncFormatUI();
    rebuildPreviewSession();
  }

  function bindUI() {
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
    $s('st-sync-screen').onclick = () => {
      st.customStoryboard = false;
      st.steps = buildComparisonFromScreen(st.comparePreset);
      st.selectedStep = 0;
      st.playTime = 0;
      syncAll();
      setPlaying(true);
    };
    $s('st-rec-btn').onclick = startRecording;
    $s('st-rec-pause').onclick = () => { st.recPaused = !st.recPaused; $s('st-rec-pause').textContent = st.recPaused ? 'Resume' : 'Pause'; };
    $s('st-rec-stop').onclick = stopRecording;

    $s('st-modes').onclick = e => {
      const m = e.target.dataset?.mode;
      if (!m) return;
      st.mode = m;
      syncCompareUI();
      rebuildPreviewSession();
    };
    $s('st-cmp-presets').onclick = e => {
      const cp = e.target.dataset?.cp;
      if (!cp) return;
      st.comparePreset = cp;
      st.customStoryboard = false;
      st.steps = buildComparisonFromScreen(cp);
      st.selectedStep = 0;
      st.playTime = 0;
      syncAll();
      setPlaying(true);
    };
    $s('st-cap-b').onclick = () => {
      st.comparePreset = 'custom';
      st.paneBSnap = B.captureState();
      st.paneBLabel = B.colLabel(st.paneBSnap.S.y).slice(0, 16);
      syncCompareUI();
      rebuildPreviewSession();
    };

    $s('st-hold').oninput = e => { const s = st.steps[st.selectedStep]; if (s) { s.holdSec = Math.max(0.1, +e.target.value || 1.2); renderStepsUI(); rebuildPreviewSession(); } };
    $s('st-speed').onchange = e => { st.speed = +e.target.value || 0.75; rebuildPreviewSession(); };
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

    $s('st-export-btn').onclick = async () => {
      if (st.exporting) return;
      setPlaying(false);
      st.exporting = true; st.cancelExport = false;
      $s('st-export-btn').disabled = true; $s('st-cancel-btn').hidden = false; $s('st-prog').hidden = false; $s('st-result').innerHTML = '';
      try {
        const res = await runExport((pct, msg) => {
          $s('st-prog-fill').style.width = `${Math.round(pct * 100)}%`;
          $s('st-prog-txt').textContent = msg;
        });
        if (res && res.blob) {
          if (st.lastBlobUrl) URL.revokeObjectURL(st.lastBlobUrl);
          st.lastBlobUrl = URL.createObjectURL(res.blob);
          const fname = `benchhub-${st.comparePreset}-${res.width}x${res.height}-${res.fps}fps.${res.ext}`;
          const a = document.createElement('a'); a.href = st.lastBlobUrl; a.download = fname; a.click();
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
        st.exporting = false; $s('st-export-btn').disabled = false; $s('st-cancel-btn').hidden = true; $s('st-prog').hidden = true;
      }
    };
    $s('st-cancel-btn').onclick = () => { st.cancelExport = true; };

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && st.open && !st.exporting) { e.preventDefault(); close(); }
    });
  }

  function startRecording() {
    st.recording = true; st.recPaused = false;
    st.steps = [makeStep(B.captureState(), { holdSec: 1.0 })];
    st.recLastTs = performance.now();
    modalEl.hidden = true; st.open = false; setPlaying(false);
    recPillEl.hidden = false;
    $s('st-rec-count').textContent = 'Recording · 1 step';
    B.setRecorder(snap => {
      if (!st.recording || st.recPaused) return;
      const last = st.steps[st.steps.length - 1];
      const diff = B.describeDiff(last.snap, snap);
      if (!diff.keys.length) return;
      const now = performance.now();
      last.holdSec = Math.round(clamp((now - st.recLastTs) / 1000, 0.4, 3.0) * 10) / 10;
      st.recLastTs = now;
      st.steps.push(makeStep(snap, { holdSec: 1.2, caption: diff.summary }));
      $s('st-rec-count').textContent = `Recording · ${st.steps.length} steps`;
    });
  }

  function stopRecording() {
    st.recording = false; st.customStoryboard = true;
    B.setRecorder(null); recPillEl.hidden = true;
    st.selectedStep = 0; st.playTime = 0;
    open(); setPlaying(true);
  }

  function open() {
    ensureDOM();
    if (!st.steps.length || !st.customStoryboard) {
      st.steps = buildComparisonFromScreen(st.comparePreset);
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
    loadCompare: k => { st.comparePreset = k; st.steps = buildComparisonFromScreen(k); st.selectedStep = 0; st.playTime = 0; if (st.open) syncAll(); },
    runExport,
    buildTimeline,
    createRenderSession,
  };
})();
