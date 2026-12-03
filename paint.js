// Draws the scenes Chart.draw builds on canvases, a frame at a time. Small thumbnails use Canvas2D (no extra
// WebGL contexts); the large chart uses a unified linear-light multi-slice analytic WebGL2 engine (with Canvas2D
// fallback), rendering exact infinite-Hz motion blur across lines, rotating/dashed curves, shapes, glows, rings,
// arrows, shadows, pill tags, badges, gridlines, ticks and text.
//
// Motion uses closed-form critically-damped 2D springs with full velocity carry-over across mid-flight
// interruptions, paired with asymmetric exit -> move -> enter choreography and coordinate-mapped axes.
const Paint = (() => {
  const TAU = 2 * Math.PI;
  // Shared durations (--fast / --move in index.html); `smooth` is View -> Animations; `blur` is View -> Motion blur
  // (0 off, 1 physical 1MHz-equivalent shutter, 2 and 4 lengthened trails).
  const timing = { fast: 40, move: 180, smooth: true, blur: 1, speed: 1, noGl: false };

  // Measured display frame period (ms). Probed quietly at startup so the very first animation on a 120/240Hz
  // display already knows the true refresh rate instead of assuming 60Hz.
  let frameMs = 1000 / 60, lastTick = 0, measured = false;
  {
    let probeN = 0, probeLast = 0;
    const probeHz = t => {
      if (probeLast) {
        const d = t - probeLast;
        if (d > 2 && d < 50) { frameMs = measured ? frameMs * 0.5 + d * 0.5 : d; measured = true; }
      }
      probeLast = t;
      if (++probeN < 6) requestAnimationFrame(probeHz);
    };
    requestAnimationFrame(probeHz);
  }

  // CSS cubic-bezier helper (kept for Paint.ease compatibility with ux.js).
  function bezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const at = (a, b, c, t) => ((a * t + b) * t + c) * t;
    return x => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 8; i++) {
        const error = at(ax, bx, cx, t) - x, slope = (3 * ax * t + 2 * bx) * t + cx;
        if (Math.abs(error) < 1e-5 || Math.abs(slope) < 1e-6) break;
        t -= error / slope;
      }
      return at(ay, by, cy, t);
    };
  }
  const ease = bezier(0.16, 0.84, 0.24, 1);
  const unit = v => (v <= 0 ? 0 : v >= 1 ? 1 : v);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const sstep = (a, b, t) => { const u = unit((t - a) / (b - a)); return u * u * (3 - 2 * u); };

  // Closed-form critically-damped spring: x(t) = target + (c1 + c2 * t) * exp(-w * t)
  // W_POS = 32 rad/s: snappy (~83% at 100ms, 95% at 150ms, 99.5% at 240ms), zero initial velocity spike,
  // rich physical 1x motion blur, and exact C1 curved redirection on mid-flight interruptions.
  const W_POS = 32, W_PROP = 40;
  // Optional Studio curve override (null during normal interactive browsing = zero overhead).
  let activeCurve = null;

  function evalSpringNorm(u, omega, zeta) {
    // Time-normalize to BenchHub's 0.28s reference settle window so a spring ALWAYS spans the full
    // chosen transition duration `dur` cleanly (never finishes at 25% and sits idle for 75%).
    const t = Math.max(0, u * 0.28);
    if (t <= 0) return 0;
    const w = Math.max(4, omega || W_POS), z = Math.max(0.15, zeta ?? 1);
    if (z >= 0.999) {
      const e = Math.exp(-w * t);
      return 1 - (1 + w * t) * e;
    }
    const wd = w * Math.sqrt(1 - z * z), zw = z * w, e = Math.exp(-zw * t);
    return 1 - e * (Math.cos(wd * t) + (zw / wd) * Math.sin(wd * t));
  }

  function compileSingleCurve(spec, fallbackDur = 0.5) {
    if (!spec) return null;
    const dur = Math.max(0.05, Number(spec.dur) || fallbackDur);
    const delay = Math.max(0, Number(spec.delay) || 0);
    const type = spec.type || 'spring';
    if (type === 'linear') {
      return {
        type, dur, delay,
        eval: t => unit((t - delay) / dur),
        vel: t => (t >= delay && t <= delay + dur ? 1 / dur : 0),
      };
    }
    if (type === 'spring') {
      const omega = Math.max(4, Number(spec.omega) || W_POS);
      const zeta = Math.max(0.15, Math.min(2.0, Number(spec.zeta) || 1.0));
      const endVal = evalSpringNorm(1, omega, zeta);
      const scale = Math.abs(endVal) > 1e-4 ? 1 / endVal : 1;
      const evalAt = t => {
        const lt = t - delay;
        if (lt <= 0) return 0;
        if (lt >= dur) return 1;
        return evalSpringNorm(lt / dur, omega, zeta) * scale;
      };
      return {
        type, dur, delay, omega, zeta,
        eval: evalAt,
        vel: t => {
          const dt = 1e-4;
          return (evalAt(t + dt) - evalAt(t - dt)) / (2 * dt);
        },
      };
    }
    if (type === 'bezier') {
      const [x1 = 0.16, y1 = 0.84, x2 = 0.24, y2 = 1] = spec.p || [];
      const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
      const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
      const at = (a, b, c, s) => ((a * s + b) * s + c) * s;
      const dAt = (a, b, c, s) => (3 * a * s + 2 * b) * s + c;
      const solve = x => {
        if (x <= 0) return 0;
        if (x >= 1) return 1;
        let s = x;
        for (let i = 0; i < 8; i++) {
          const err = at(ax, bx, cx, s) - x, sl = dAt(ax, bx, cx, s);
          if (Math.abs(err) < 1e-6 || Math.abs(sl) < 1e-6) break;
          s = clamp(s - err / sl, 0, 1);
        }
        return s;
      };
      return {
        type, dur, delay, p: [x1, y1, x2, y2],
        eval: t => {
          const u = (t - delay) / dur;
          if (u <= 0) return 0;
          if (u >= 1) return 1;
          return at(ay, by, cy, solve(u));
        },
        vel: t => {
          const u = (t - delay) / dur;
          if (u <= 0 || u >= 1) return 0;
          const s = solve(u), dx = dAt(ax, bx, cx, s), dy = dAt(ay, by, cy, s);
          return Math.abs(dx) > 1e-5 ? (dy / dx) / dur : 0;
        },
      };
    }
    // Multi-knot Piecewise Cubic Hermite / Catmull-Rom Spline
    const raw = Array.isArray(spec.knots) && spec.knots.length >= 2
      ? spec.knots.map(k => ({ t: clamp(Number(k.t) || 0, 0, 1), v: Number(k.v) || 0, m: Number.isFinite(k.m) ? k.m : null }))
      : [{ t: 0, v: 0, m: null }, { t: 0.35, v: 0.78, m: null }, { t: 1, v: 1, m: null }];
    raw.sort((a, b) => a.t - b.t);
    raw[0].t = 0; raw[raw.length - 1].t = 1;
    // Deduplicate colliding knot times cleanly
    const ks = [raw[0]];
    for (let i = 1; i < raw.length; i++) {
      if (raw[i].t - ks[ks.length - 1].t < 0.002 && i < raw.length - 1) continue;
      ks.push(raw[i]);
    }
    const n = ks.length;
    const ms = new Array(n).fill(0);
    const monotone = !!spec.monotone;
    for (let i = 0; i < n; i++) {
      if (ks[i].m !== null) { ms[i] = ks[i].m; continue; }
      if (i === 0) ms[i] = (ks[1].v - ks[0].v) / Math.max(1e-4, ks[1].t - ks[0].t);
      else if (i === n - 1) ms[i] = (ks[n - 1].v - ks[n - 2].v) / Math.max(1e-4, ks[n - 1].t - ks[n - 2].t);
      else ms[i] = (ks[i + 1].v - ks[i - 1].v) / Math.max(1e-4, ks[i + 1].t - ks[i - 1].t);
    }
    if (monotone) {
      for (let i = 0; i < n - 1; i++) {
        const dt = Math.max(1e-4, ks[i + 1].t - ks[i].t), d = (ks[i + 1].v - ks[i].v) / dt;
        if (Math.abs(d) < 1e-6) { ms[i] = ms[i + 1] = 0; continue; }
        const a = ms[i] / d, b = ms[i + 1] / d, h = Math.hypot(a, b);
        if (h > 3) { const f = 3 / h; ms[i] *= f; ms[i + 1] *= f; }
      }
    }
    const segOf = u => {
      let lo = 0, hi = n - 2;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ks[mid].t <= u) lo = mid; else hi = mid - 1; }
      return lo;
    };
    return {
      type: 'spline', dur, delay, knots: ks, slopes: ms,
      eval: t => {
        const u = (t - delay) / dur;
        if (u <= 0) return ks[0].v;
        if (u >= 1) return ks[n - 1].v;
        const i = segOf(u), k0 = ks[i], k1 = ks[i + 1], dt = Math.max(1e-5, k1.t - k0.t), s = (u - k0.t) / dt;
        const s2 = s * s, s3 = s2 * s;
        return (2 * s3 - 3 * s2 + 1) * k0.v + (s3 - 2 * s2 + s) * dt * ms[i]
          + (-2 * s3 + 3 * s2) * k1.v + (s3 - s2) * dt * ms[i + 1];
      },
      vel: t => {
        const u = (t - delay) / dur;
        if (u <= 0 || u >= 1) return 0;
        const i = segOf(u), k0 = ks[i], k1 = ks[i + 1], dt = Math.max(1e-5, k1.t - k0.t), s = (u - k0.t) / dt;
        const s2 = s * s;
        const dvds = (6 * s2 - 6 * s) * k0.v + (3 * s2 - 4 * s + 1) * dt * ms[i]
          + (-6 * s2 + 6 * s) * k1.v + (3 * s2 - 2 * s) * dt * ms[i + 1];
        return (dvds / dt) / dur;
      },
    };
  }

  function compileCurve(spec) {
    if (!spec) return null;
    const base = compileSingleCurve(spec, spec.dur || 0.6);
    const ch = spec.channels || {};
    const marks = ch.marks ? compileSingleCurve(ch.marks, base.dur) : base;
    const axes = ch.axes ? compileSingleCurve(ch.axes, base.dur) : marks;
    const fades = ch.fades ? compileSingleCurve(ch.fades, base.dur) : null;
    const hud = ch.hud ? compileSingleCurve(ch.hud, Math.min(0.45, base.dur)) : base;
    const totalDur = Math.max(marks.delay + marks.dur, axes.delay + axes.dur, fades ? fades.delay + fades.dur : 0, base.dur);
    return { base, marks, axes, fades, hud, dur: totalDur, fadeScale: 0.28 / Math.max(0.08, totalDur) };
  }

  const spNew = (cur, target, vel = 0, w = W_POS) => {
    const c1 = cur - target;
    if (Math.abs(c1) < 0.08 && Math.abs(vel) < 1.5) return null;
    return { c1, c2: vel + w * c1, from: cur };
  };
  const spVal = (target, sp, t, w = W_POS, ch = 'marks') => {
    if (!sp) return target;
    if (activeCurve) {
      const c = ch === 'axes' ? activeCurve.axes : activeCurve.marks;
      const from = sp.from ?? (target + sp.c1);
      return from + (target - from) * c.eval(t);
    }
    if (t <= 0) return target + sp.c1;
    return target + (sp.c1 + sp.c2 * t) * Math.exp(-w * t);
  };
  const spVel = (sp, t, w = W_POS, ch = 'marks') => {
    if (!sp) return 0;
    if (activeCurve) {
      const c = ch === 'axes' ? activeCurve.axes : activeCurve.marks;
      return -sp.c1 * c.vel(t);
    }
    if (t <= 0) return sp.c2 - w * sp.c1;
    return (sp.c2 - w * (sp.c1 + sp.c2 * t)) * Math.exp(-w * t);
  };
  // Slightly underdamped spring for bar heights (matches BOUNCE overshoot with exact C1 velocity carry-over!)
  const W_BAR = 30, Z_BAR = 0.78, WD_BAR = W_BAR * Math.sqrt(1 - Z_BAR * Z_BAR), ZW_BAR = Z_BAR * W_BAR;
  const spBNew = (cur, target, vel = 0) => {
    const c1 = cur - target;
    if (Math.abs(c1) < 0.08 && Math.abs(vel) < 1.5) return null;
    return { c1, c2: (vel + ZW_BAR * c1) / WD_BAR, from: cur };
  };
  const spBVal = (target, sp, t) => {
    if (!sp) return target;
    if (activeCurve) {
      const from = sp.from ?? (target + sp.c1);
      return from + (target - from) * activeCurve.marks.eval(t);
    }
    if (t <= 0) return target + sp.c1;
    return target + Math.exp(-ZW_BAR * t) * (sp.c1 * Math.cos(WD_BAR * t) + sp.c2 * Math.sin(WD_BAR * t));
  };
  const spBVel = (sp, t) => {
    if (!sp) return 0;
    if (activeCurve) return -sp.c1 * activeCurve.marks.vel(t);
    if (t <= 0) return WD_BAR * sp.c2 - ZW_BAR * sp.c1;
    const e = Math.exp(-ZW_BAR * t), cs = Math.cos(WD_BAR * t), sn = Math.sin(WD_BAR * t);
    return e * ((WD_BAR * sp.c2 - ZW_BAR * sp.c1) * cs - (WD_BAR * sp.c1 + ZW_BAR * sp.c2) * sn);
  };
  // Asymmetric choreography curves (t in seconds):
  // Exiting elements clear early (0..85ms); entering elements arrive as surviving elements settle.
  const fadeT = t => {
    if (!activeCurve) return t;
    if (activeCurve.fades) return unit(activeCurve.fades.eval(t)) * 0.28;
    return t * activeCurve.fadeScale;
  };
  const leaveAt = t => 1 - sstep(0.0, 0.085, fadeT(t));
  const enterLineAt = t => sstep(0.025, 0.140, fadeT(t));
  const enterDotAt = t => sstep(0.030, 0.155, fadeT(t));
  const enterDotRAt = t => 0.45 + 0.55 * (1 - Math.pow(1 - unit((fadeT(t) - 0.030) / 0.145), 3));
  const enterLabelAt = t => sstep(0.048, 0.168, fadeT(t));

  // ---- Page colours (read once per theme) ----
  const night = matchMedia('(prefers-color-scheme: dark)');
  const probe = document.createElement('i');
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
  document.body.append(probe);
  let palette = null;
  function colours() {
    if (palette) return palette;
    const read = css => { probe.style.color = css; return getComputedStyle(probe).color; };
    return palette = {
      bg: read('Canvas'), text: read('CanvasText'), dim: read('var(--dim)'),
      grid: read('var(--grid)'), accent: read('var(--accent)'),
      hover: read('var(--hover)'), line: read('var(--line)'),
      family: getComputedStyle(document.body).fontFamily,
    };
  }
  const THEME_PAL = {
    dark: { bg: '#121215', text: '#f4f4f6', dim: '#9c9ca6', grid: '#222226', accent: '#5b9ff0', hover: '#24242a', line: '#29292e' },
    light: { bg: '#ffffff', text: '#111114', dim: '#62626a', grid: '#ececef', accent: '#1c66c9', hover: '#efeff2', line: '#e4e4e7' },
  };
  function paletteFor(dark) {
    if (dark === undefined) return colours();
    const base = colours();
    return { ...(dark ? THEME_PAL.dark : THEME_PAL.light), family: base.family };
  }

  const sample = document.createElement('canvas').getContext('2d');
  const rgbs = new Map(), lins = new Map();
  const srgbChToLin = v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  const rgb = css => rgbs.get(css) ?? (sample.fillStyle = css, rgbs.set(css, sample.fillStyle[0] === '#'
    ? [1, 3, 5].map(i => parseInt(sample.fillStyle.slice(i, i + 2), 16))
    : sample.fillStyle.match(/[\d.]+/g).slice(0, 3).map(Number))).get(css);
  const lin = css => lins.get(css) ?? lins.set(css, rgb(css).map(srgbChToLin)).get(css);

  // Shape enum matching Chart.CORNERS
  const SHAPE_ID = { circle: 0, square: 1, triangle: 2, diamond: 3, down: 4, plus: 5, cross: 6, star: 7 };

  // Dash pattern registry -> 1..15 (0 = solid), supporting arbitrary 2/4/6-element patterns
  const dashes = new Map();
  const dashOf = text => dashes.get(text) ?? dashes.set(text, !text || text === 'none' ? [] : text.split(' ').map(Number)).get(text);
  const dashTable = [{ d0: [0, 0, 0, 0], d1: [0, 0, 1, 1] }];
  const dashIds = new Map([['', 0]]);
  function dashIdOf(arr) {
    if (!arr || arr.length < 2) return 0;
    const key = arr.join(',');
    let id = dashIds.get(key);
    if (id !== undefined) return id;
    if (dashTable.length >= 16) return 1;
    let pos = 0, onSum = 0;
    const segs = [[0, 0], [0, 0], [0, 0]];
    for (let i = 0; i < arr.length; i += 2) {
      const on = arr[i] || 0, off = arr[i + 1] || 0;
      if (i / 2 < 3) segs[i / 2] = [pos, on];
      pos += on + off;
      onSum += on;
    }
    id = dashTable.length;
    dashTable.push({
      d0: [segs[0][0], segs[0][1], segs[1][0], segs[1][1]],
      d1: [segs[2][0], segs[2][1], Math.max(pos, 0.001), pos > 0 ? onSum / pos : 1],
    });
    dashIds.set(key, id);
    return id;
  }

  // ---- Shared state ----
  const state = { hot: null, lit: null };
  const scenes = new Map();   // canvas -> scene
  const runs = new WeakMap(); // scene -> runtime animation state (keeps scene geometry immutable!)
  let previewed = null, raf = 0;
  const stats = { frames: 0, painted: 0, ms: 0 };
  const trace = { on: false, frames: [] };
  const wake = () => { raf ||= requestAnimationFrame(tick); };
  const touch = scene => { scene.dirty = true; wake(); };

  const watcher = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const scene = scenes.get(target);
      if (!scene) continue;
      const was = scene.visible;
      scene.visible = isIntersecting;
      if (isIntersecting && !was) touch(scene);
    }
  }, { rootMargin: '300px' });

  // ---- Sprite caches (Text RG mask, Pill Tags RGBA, Badges RGBA) ----
  const sprites = new Map();
  let spriteGen = 0;
  function clearSprites() {
    sprites.clear();
    spriteGen++;
  }
  function makeTextSprite(font, text, halo, dpr) {
    const key = `T|${font}|${halo ? 1 : 0}|${dpr}|${text}`;
    let s = sprites.get(key);
    if (s) return s;
    if (sprites.size > 1600) clearSprites();
    sample.font = font;
    const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]) || 11, w = sample.measureText(text).width;
    const pad = 4, up = Math.ceil(size * 0.95) + pad;
    const cw = Math.ceil(w) + 2 * pad, ch = up + Math.ceil(size * 0.35) + pad;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(cw * dpr));
    cv.height = Math.max(1, Math.ceil(ch * dpr));
    const g = cv.getContext('2d');
    // Opaque black base -> A=255 everywhere so premultiplication is identity: R = text coverage, G = halo coverage.
    g.fillStyle = '#000';
    g.fillRect(0, 0, cv.width, cv.height);
    g.scale(dpr, dpr);
    g.font = font;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    if (halo) {
      g.lineWidth = 3;
      g.lineJoin = 'round';
      g.strokeStyle = '#0f0';
      g.strokeText(text, pad, up);
    }
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = '#f00';
    g.fillText(text, pad, up);
    s = { canvas: cv, w, pad, up, cw, ch, mode: 0, gen: spriteGen };
    sprites.set(key, s);
    return s;
  }

  function makeWrappedTextSprite(font, text, maxW, maxLines, lineH, align, dpr) {
    const mw = Math.max(8, Math.round(maxW));
    const key = `W|${font}|${mw}|${maxLines}|${lineH}|${align}|${dpr}|${text}`;
    let s = sprites.get(key);
    if (s) return s;
    if (sprites.size > 1600) clearSprites();
    sample.font = font;
    const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]) || 10;
    const lines = [];
    const words = String(text).split(/\s+/);
    let cur = '';
    const ellipsize = str => {
      if (sample.measureText(str).width <= mw) return str;
      let lo = 0, hi = str.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (sample.measureText(str.slice(0, mid) + '…').width <= mw) lo = mid; else hi = mid - 1;
      }
      return str.slice(0, lo) + '…';
    };
    for (let wi = 0; wi < words.length; wi++) {
      const w = words[wi], test = cur ? cur + ' ' + w : w;
      if (sample.measureText(test).width <= mw) { cur = test; continue; }
      if (!cur) {
        if (lines.length + 1 >= maxLines) { cur = ellipsize(w); break; }
        // Split single long word across lines
        let lo = 1, hi = w.length;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (sample.measureText(w.slice(0, mid)).width <= mw) lo = mid; else hi = mid - 1;
        }
        lines.push(w.slice(0, lo));
        cur = w.slice(lo);
      } else {
        if (lines.length + 1 >= maxLines) { cur = ellipsize(cur + ' ' + words.slice(wi).join(' ')); break; }
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(lines.length >= maxLines ? ellipsize(cur) : (sample.measureText(cur).width > mw ? ellipsize(cur) : cur));
    if (!lines.length) lines.push('');
    const pad = 2, cw = mw + pad * 2, ch = lines.length * lineH + pad * 2 + 2;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(cw * dpr));
    cv.height = Math.max(1, Math.ceil(ch * dpr));
    const g = cv.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, cv.width, cv.height);
    g.scale(dpr, dpr);
    g.font = font;
    g.fillStyle = '#f00';
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    const tx = align === 'center' ? cw / 2 : align === 'right' ? cw - pad : pad;
    const base0 = pad + Math.ceil(size * 0.88);
    for (let i = 0; i < lines.length; i++) g.fillText(lines[i], tx, base0 + i * lineH);
    s = { canvas: cv, w: mw, pad, lines: lines.length, cw, ch, mode: 0, gen: spriteGen };
    sprites.set(key, s);
    return s;
  }

  function makeTagSprite(text, step, pal, dark, dpr) {
    const key = `G|${pal.family}|${pal.bg}|${pal.text}|${pal.accent}|${dark ? 1 : 0}|${dpr}|${step ? step.join(',') : ''}|${text}`;
    let s = sprites.get(key);
    if (s) return s;
    if (sprites.size > 900) clearSprites();
    const font = `11px ${pal.family}`;
    sample.font = font;
    const tw = sample.measureText(text).width;
    const half = tw / 2 + (step ? 28 : 6);
    const padX = 16, padTop = 14, padBot = 20; // generous room for drop shadow
    const cw = Math.ceil(half * 2 + padX * 2);
    const ch = Math.ceil(16 + padTop + padBot);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(cw * dpr));
    cv.height = Math.max(1, Math.ceil(ch * dpr));
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    const cx = padX + half, by = padTop + 12; // matches Paint's (x, y) baseline (pill top is by - 12, mid is by - 4)
    g.save();
    g.shadowColor = dark ? 'rgba(0, 0, 0, 0.85)' : 'rgba(0, 0, 0, 0.45)';
    g.shadowBlur = 10 * dpr;
    g.shadowOffsetY = 3.5 * dpr;
    g.shadowOffsetX = 1 * dpr;
    g.beginPath();
    g.roundRect(cx - half, by - 12, 2 * half, 16, 8);
    g.fillStyle = pal.bg;
    g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = 1.2;
    g.strokeStyle = pal.accent;
    g.stroke();
    if (step) {
      const x0 = cx - half + 12.5, y0 = by - 4;
      g.font = `bold 9px ${pal.family}`;
      g.textAlign = 'center';
      for (let k = 0; k < 2; k++) {
        const bx = x0 + k * 25;
        g.beginPath();
        g.arc(bx, y0, 6.5, 0, TAU);
        g.fillStyle = pal.accent;
        g.fill();
        g.fillStyle = pal.bg;
        g.fillText(step[k], bx, y0 + 3.2);
      }
      g.beginPath();
      g.moveTo(x0 + 9.5, y0); g.lineTo(x0 + 15.5, y0);
      g.moveTo(x0 + 13, y0 - 2.5); g.lineTo(x0 + 15.5, y0); g.lineTo(x0 + 13, y0 + 2.5);
      g.lineWidth = 1.2;
      g.strokeStyle = pal.accent;
      g.stroke();
    }
    g.font = font;
    g.textAlign = 'center';
    g.fillStyle = pal.text;
    g.fillText(text, cx + (step ? 22 : 0), by);
    g.restore();
    s = { canvas: cv, cx, by, cw, ch, mode: 1, gen: spriteGen };
    sprites.set(key, s);
    return s;
  }

  function makeBadgeSprite(num, pal, dpr) {
    const key = `B|${pal.family}|${pal.bg}|${pal.accent}|${dpr}|${num}`;
    let s = sprites.get(key);
    if (s) return s;
    if (sprites.size > 900) clearSprites();
    const cw = 20, ch = 20, cx = 10, cy = 10;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(cw * dpr));
    cv.height = Math.max(1, Math.ceil(ch * dpr));
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    g.beginPath();
    g.arc(cx, cy, 6.5, 0, TAU);
    g.fillStyle = pal.accent;
    g.fill();
    g.lineWidth = 1.2;
    g.strokeStyle = pal.bg;
    g.stroke();
    g.font = `bold 9px ${pal.family}`;
    g.textAlign = 'center';
    g.fillStyle = pal.bg;
    g.fillText(num, cx, cy + 3.2);
    s = { canvas: cv, cx, by: cy, cw, ch, mode: 1, gen: spriteGen };
    sprites.set(key, s);
    return s;
  }

  // ---- Unified Linear-Light Multi-Slice Analytic WebGL2 Engine ----
  const GL = (() => {
    // 8-point Gauss-Legendre nodes & weights on [0, 1]
    const GL8_DECL = `
      const float GL8_X[8] = float[8](0.01985507, 0.10166676, 0.23723380, 0.40828268, 0.59171732, 0.76276620, 0.89833324, 0.98014493);
      const float GL8_W[8] = float[8](0.05061427, 0.11119052, 0.15685332, 0.18134189, 0.18134189, 0.15685332, 0.11119052, 0.05061427);
    `;

    // 1) Analytic Moving/Rotating/Stretching/Dashed Line Segment Shader
    const LINE_V = `#version 300 es
      uniform vec2 u_res;
      uniform float u_dpr;
      layout(location=0) in vec4 a_p0;    // A0.xy, B0.xy (CSS px)
      layout(location=1) in vec4 a_p1;    // A1.xy, B1.xy (CSS px)
      layout(location=2) in vec4 a_col;   // lin RGB, alpha0
      layout(location=3) in vec4 a_sty;   // alpha1, hw_css, dashId, capFlags (bit0=capA, bit1=capB, bit2=cutA)
      layout(location=4) in vec2 a_phase; // dashPhase0, dashPhase1 (CSS px)
      flat out vec4 v_p0; flat out vec4 v_p1; flat out vec4 v_col; flat out vec4 v_sty; flat out vec2 v_phase;
      void main() {
        vec2 A0 = a_p0.xy * u_dpr, B0 = a_p0.zw * u_dpr;
        vec2 A1 = a_p1.xy * u_dpr, B1 = a_p1.zw * u_dpr;
        float hw = a_sty.y * u_dpr;
        float pad = hw + 2.0;
        vec2 dir = (B0 - A0) + (B1 - A1);
        float dl = length(dir);
        if (dl < 1e-3) { dir = (A1 - A0) + (B1 - B0); dl = length(dir); }
        vec2 ux = dl > 1e-3 ? dir / dl : vec2(1.0, 0.0);
        vec2 uy = vec2(-ux.y, ux.x);
        float x0 = dot(A0, ux), x1 = dot(B0, ux), x2 = dot(A1, ux), x3 = dot(B1, ux);
        float y0 = dot(A0, uy), y1 = dot(B0, uy), y2 = dot(A1, uy), y3 = dot(B1, uy);
        float mnX = min(min(x0, x1), min(x2, x3)) - pad;
        float mxX = max(max(x0, x1), max(x2, x3)) + pad;
        float mnY = min(min(y0, y1), min(y2, y3)) - pad;
        float mxY = max(max(y0, y1), max(y2, y3)) + pad;
        vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
        vec2 pos = ux * mix(mnX, mxX, c.x) + uy * mix(mnY, mxY, c.y);
        gl_Position = vec4(pos.x / u_res.x * 2.0 - 1.0, 1.0 - pos.y / u_res.y * 2.0, 0.0, 1.0);
        v_p0 = vec4(A0, B0); v_p1 = vec4(A1, B1);
        v_col = a_col; v_sty = vec4(a_sty.x, hw, a_sty.z, a_sty.w);
        v_phase = a_phase * u_dpr;
      }`;

    const LINE_F = `#version 300 es
      precision highp float;
      uniform vec2 u_res;
      uniform float u_dpr;
      uniform vec4 u_dash0[16];
      uniform vec4 u_dash1[16];
      flat in vec4 v_p0; flat in vec4 v_p1; flat in vec4 v_col; flat in vec4 v_sty; flat in vec2 v_phase;
      out vec4 o;
      ${GL8_DECL}

      float dashCDF(float s, int id) {
        vec4 d0 = u_dash0[id], d1 = u_dash1[id];
        float P = d1.z * u_dpr, D = d1.w;
        float cyc = floor(s / P), f = s - cyc * P;
        float on = clamp(f - d0.x * u_dpr, 0.0, d0.y * u_dpr)
                 + clamp(f - d0.z * u_dpr, 0.0, d0.w * u_dpr)
                 + clamp(f - d1.x * u_dpr, 0.0, d1.y * u_dpr);
        return cyc * (D * P) + on;
      }

      // Clip [u0, u1] against axis-aligned slab where P is outside BOTH A(u) and B(u) by more than R
      vec2 clipAxis(vec2 iv, float p, float a0, float da, float b0, float db, float R) {
        if (iv.x >= iv.y) return iv;
        // Require at least one of A(u), B(u) >= p - R, and at least one <= p + R.
        // Conservative linear hull: clip only when BOTH A and B lie on the same forbidden side at both endpoints or via max/min.
        float lo = iv.x, hi = iv.y;
        // Forbidden if a0 + da*u < p - R AND b0 + db*u < p - R:
        // Find where A(u) < p - R and B(u) < p - R; intersect forbidden intervals and subtract if it clips an end.
        for (int side = 0; side < 2; side++) {
          float sgn = side == 0 ? 1.0 : -1.0; // side 0: both < p - R; side 1: both > p + R
          float lim = side == 0 ? (p - R) : -(p + R);
          float va0 = sgn * a0, vda = sgn * da, vb0 = sgn * b0, vdb = sgn * db;
          // Forbidden where va0 + vda*u < lim AND vb0 + vdb*u < lim
          float fa0 = 0.0, fa1 = 1.0, fb0 = 0.0, fb1 = 1.0;
          if (abs(vda) < 1e-5) { if (va0 >= lim) { fa0 = 1.0; fa1 = 0.0; } }
          else { float r = (lim - va0) / vda; if (vda > 0.0) fa1 = min(fa1, r); else fa0 = max(fa0, r); }
          if (abs(vdb) < 1e-5) { if (vb0 >= lim) { fb0 = 1.0; fb1 = 0.0; } }
          else { float r = (lim - vb0) / vdb; if (vdb > 0.0) fb1 = min(fb1, r); else fb0 = max(fb0, r); }
          float f0 = max(fa0, fb0), f1 = min(fa1, fb1);
          if (f0 < f1) {
            if (f0 <= lo && f1 >= hi) return vec2(1.0, 0.0);
            if (f0 <= lo && f1 > lo) lo = f1;
            else if (f1 >= hi && f0 < hi) hi = f0;
          }
        }
        return vec2(lo, hi);
      }

      float evalInterval(vec2 iv, vec2 P, vec2 A0, vec2 dA, vec2 B0, vec2 dB, float hw, int dashId, int flags) {
        if (iv.y <= iv.x + 1e-6) return 0.0;
        float dt = iv.y - iv.x;
        bool capA = (flags & 1) != 0, capB = (flags & 2) != 0, cutA = (flags & 4) != 0;
        float a0 = v_col.a, a1 = v_sty.x;
        // Estimate longitudinal dash sweep speed across this interval for exact anti-aliased dash integration
        float dashHalf = 0.5;
        if (dashId > 0) {
          vec2 Ea = (B0 + dB * iv.x) - (A0 + dA * iv.x), Eb = (B0 + dB * iv.y) - (A0 + dA * iv.y);
          float La = max(length(Ea), 1e-4), Lb = max(length(Eb), 1e-4);
          float sa = dot(P - (A0 + dA * iv.x), Ea) / La + mix(v_phase.x, v_phase.y, iv.x);
          float sb = dot(P - (A0 + dA * iv.y), Eb) / Lb + mix(v_phase.x, v_phase.y, iv.y);
          dashHalf = max(0.5, 0.5 * abs(sb - sa) / 8.0);
        }
        float sum = 0.0;
        for (int m = 0; m < 8; m++) {
          float u = iv.x + dt * GL8_X[m];
          vec2 A = A0 + dA * u, B = B0 + dB * u, E = B - A;
          float L2 = dot(E, E);
          float L = sqrt(max(L2, 1e-8));
          vec2 PA = P - A;
          float proj = dot(PA, E) / L; // signed distance along segment from A in px
          float d;
          if (L < 1e-3) {
            d = length(PA);
          } else {
            float cl = clamp(proj, 0.0, L);
            vec2 nearest = A + E * (cl / L);
            d = length(P - nearest);
            // Butt cap support if capA or capB is false
            if (!capA && proj < 0.0) d = max(d, -proj + hw);
            if (!capB && proj > L) d = max(d, (proj - L) + hw);
          }
          float cov = clamp(hw + 0.5 - d, 0.0, 1.0);
          if (cutA && cov > 0.0) {
            float dA0 = clamp(hw + 0.5 - length(PA), 0.0, 1.0);
            cov = max(0.0, cov - dA0);
          }
          if (cov > 0.0 && dashId > 0) {
            float sPos = proj + mix(v_phase.x, v_phase.y, u);
            float dc = (dashCDF(sPos + dashHalf, dashId) - dashCDF(sPos - dashHalf, dashId)) / (2.0 * dashHalf);
            cov *= clamp(dc, 0.0, 1.0);
          }
          sum += GL8_W[m] * cov * mix(a0, a1, u);
        }
        return sum * dt;
      }

      void main() {
        vec2 P = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
        vec2 A0 = v_p0.xy, B0 = v_p0.zw, A1 = v_p1.xy, B1 = v_p1.zw;
        vec2 dA = A1 - A0, dB = B1 - B0;
        float hw = v_sty.y;
        int dashId = int(v_sty.z + 0.5), flags = int(v_sty.w + 0.5);

        // Fast path: stationary segment -> 1 exact evaluation (pixel-crisp, 8x less ALU when still!)
        if (dot(dA, dA) + dot(dB, dB) < 1e-4) {
          vec2 E = B0 - A0;
          float L = sqrt(max(dot(E, E), 1e-8));
          vec2 PA = P - A0;
          float proj = dot(PA, E) / L;
          bool capA = (flags & 1) != 0, capB = (flags & 2) != 0, cutA = (flags & 4) != 0;
          float d;
          if (L < 1e-3) d = length(PA);
          else {
            float cl = clamp(proj, 0.0, L);
            d = length(P - (A0 + E * (cl / L)));
            if (!capA && proj < 0.0) d = max(d, -proj + hw);
            if (!capB && proj > L) d = max(d, (proj - L) + hw);
          }
          float cov = clamp(hw + 0.5 - d, 0.0, 1.0);
          if (cutA && cov > 0.0) cov = max(0.0, cov - clamp(hw + 0.5 - length(PA), 0.0, 1.0));
          if (cov > 0.0 && dashId > 0) {
            float sPos = proj + 0.5 * (v_phase.x + v_phase.y);
            cov *= clamp(dashCDF(sPos + 0.5, dashId) - dashCDF(sPos - 0.5, dashId), 0.0, 1.0);
          }
          cov *= 0.5 * (v_col.a + v_sty.x);
          if (cov <= 1e-5) discard;
          o = vec4(v_col.rgb * cov, cov);
          return;
        }

        // Exact quadratic bracket for |(P - A(u)) x (B(u) - A(u))| <= (hw + 1.2) * maxLen
        vec2 E0 = B0 - A0, dE = dB - dA, D0 = P - A0;
        float c0 = D0.x * E0.y - D0.y * E0.x;
        float c1 = (D0.x * dE.y - D0.y * dE.x) - (dA.x * E0.y - dA.y * E0.x);
        float c2 = -(dA.x * dE.y - dA.y * dE.x);
        float R = hw + 1.2;
        float maxL = max(max(length(E0), length(E0 + dE)), 1.0);
        float B = R * maxL;

        vec2 iv0 = vec2(1.0, 0.0), iv1 = vec2(1.0, 0.0);
        if (abs(c2) < 1e-5 * (abs(c1) + B + 1.0)) {
          if (abs(c1) < 1e-6) {
            if (abs(c0) <= B) iv0 = vec2(0.0, 1.0);
          } else {
            float r1 = (-B - c0) / c1, r2 = (B - c0) / c1;
            iv0 = vec2(max(0.0, min(r1, r2)), min(1.0, max(r1, r2)));
          }
        } else {
          if (c2 < 0.0) { c2 = -c2; c1 = -c1; c0 = -c0; }
          float discP = c1 * c1 - 4.0 * c2 * (c0 - B);
          if (discP >= 0.0) {
            float sp = sqrt(discP);
            float o0 = (-c1 - sp) / (2.0 * c2), o1 = (-c1 + sp) / (2.0 * c2);
            float discM = c1 * c1 - 4.0 * c2 * (c0 + B);
            if (discM <= 0.0) {
              iv0 = vec2(max(0.0, o0), min(1.0, o1));
            } else {
              float sm = sqrt(discM);
              float h0 = (-c1 - sm) / (2.0 * c2), h1 = (-c1 + sm) / (2.0 * c2);
              iv0 = vec2(max(0.0, o0), min(1.0, h0));
              iv1 = vec2(max(0.0, h1), min(1.0, o1));
            }
          }
        }

        // Tighten brackets against X and Y segment extents (crucial for fast longitudinal slides & short arrowheads!)
        iv0 = clipAxis(clipAxis(iv0, P.x, A0.x, dA.x, B0.x, dB.x, R), P.y, A0.y, dA.y, B0.y, dB.y, R);
        iv1 = clipAxis(clipAxis(iv1, P.x, A0.x, dA.x, B0.x, dB.x, R), P.y, A0.y, dA.y, B0.y, dB.y, R);

        float cov = evalInterval(iv0, P, A0, dA, B0, dB, hw, dashId, flags)
                  + evalInterval(iv1, P, A0, dA, B0, dB, hw, dashId, flags);
        if (cov <= 1e-5) discard;
        o = vec4(v_col.rgb * cov, cov);
      }`;

    // 2) Unified Analytic Moving Dot / Shape / Hollow / Glow / Shadow / API-Ring Shader
    const DOT_V = `#version 300 es
      uniform vec2 u_res;
      uniform float u_dpr;
      layout(location=0) in vec4 a_pos;    // x0, y0, x1, y1 (CSS px)
      layout(location=1) in vec4 a_rad;    // r0, r1, alpha0, alpha1
      layout(location=2) in vec4 a_col;    // lin RGB, shapeId
      layout(location=3) in vec4 a_fx;     // hollowAmt, frontAmt, pinAmt, apiAmt
      layout(location=4) in vec4 a_meta;   // reach, bigFlag, mode (0=dot, 1=shadow), pad
      flat out vec4 v_pos; flat out vec4 v_rad; flat out vec4 v_col; flat out vec4 v_fx; flat out vec4 v_meta;
      void main() {
        vec2 p0 = a_pos.xy * u_dpr, p1 = a_pos.zw * u_dpr;
        float maxR = max(a_rad.x, a_rad.y) * u_dpr;
        float reach = a_meta.x;
        float mode = a_meta.z;
        float bound = mode > 0.5
          ? maxR * 2.75 + 2.0
          : max(maxR * reach * (a_fx.y > 0.001 ? 1.8 : 1.05), maxR * reach + (a_fx.w > 0.001 ? 4.0 * u_dpr : 2.5 * u_dpr)) + 2.5;
        vec2 v = p1 - p0;
        float L = length(v);
        vec2 ux = L > 1e-3 ? v / L : vec2(1.0, 0.0);
        vec2 uy = vec2(-ux.y, ux.x);
        vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
        vec2 pos = p0 + ux * mix(-bound, L + bound, c.x) + uy * mix(-bound, bound, c.y);
        gl_Position = vec4(pos.x / u_res.x * 2.0 - 1.0, 1.0 - pos.y / u_res.y * 2.0, 0.0, 1.0);
        v_pos = vec4(p0, p1);
        v_rad = vec4(a_rad.x * u_dpr, a_rad.y * u_dpr, a_rad.z, a_rad.w);
        v_col = a_col;
        v_fx = a_fx;
        v_meta = vec4(reach, a_meta.y, mode, bound);
      }`;

    const DOT_F = `#version 300 es
      precision highp float;
      uniform vec2 u_res;
      uniform float u_dpr;
      uniform vec3 u_bgLin;
      uniform vec3 u_textLin;
      flat in vec4 v_pos; flat in vec4 v_rad; flat in vec4 v_col; flat in vec4 v_fx; flat in vec4 v_meta;
      out vec4 o;

      // 12-point Gauss-Legendre on [0, 1] for ultra-smooth SDF motion integration
      const float GL12_X[12] = float[12](
        0.00921968, 0.04794137, 0.11504866, 0.20634102, 0.31608425, 0.43738330,
        0.56261670, 0.68391575, 0.79365898, 0.88495134, 0.95205863, 0.99078032
      );
      const float GL12_W[12] = float[12](
        0.02358767, 0.05346966, 0.08003917, 0.10158371, 0.11674627, 0.12457352,
        0.12457352, 0.11674627, 0.10158371, 0.08003917, 0.05346966, 0.02358767
      );

      float sdSeg(vec2 p, vec2 a, vec2 b) {
        vec2 pa = p - a, ba = b - a;
        float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
        return length(pa - ba * h);
      }

      // Exact Euclidean SDF matching Chart.CORNERS pixel-for-pixel
      float shapeSD(vec2 q, float r, int sid) {
        if (sid == 0) return length(q) - r; // circle
        if (sid == 1) { // square
          vec2 d = abs(q) - vec2(0.8862269 * r);
          return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
        }
        if (sid == 3) { // diamond = 45-deg square
          vec2 p = vec2(q.x + q.y, q.y - q.x) * 0.70710678;
          vec2 d = abs(p) - vec2(0.8862269 * r);
          return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
        }
        if (sid == 2 || sid == 4) { // triangle (+15 deg from -90) / down (-15 deg from +90)
          const float cs = 0.25881905, sn = 0.96592583; // cos/sin(75 deg)
          vec2 p = sid == 2
            ? vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs)
            : vec2(q.x * cs + q.y * sn, -q.x * sn + q.y * cs);
          p.y = abs(p.y);
          float R = 1.5551203 * r, a = 0.5 * R, h = 0.8660254 * R;
          float dIn = max(-p.x - a, 0.5 * p.x + 0.8660254 * p.y - a);
          if (dIn <= 0.0) return dIn;
          return min(sdSeg(p, vec2(R, 0.0), vec2(-a, h)), sdSeg(p, vec2(-a, h), vec2(-a, 0.0)));
        }
        if (sid == 5 || sid == 6) { // plus / cross
          vec2 p = sid == 6 ? vec2(q.x + q.y, q.y - q.x) * 0.70710678 : q;
          p = abs(p);
          p = p.y > p.x ? p.yx : p.xy;
          vec2 b = vec2(1.1889982, 0.3963327) * r;
          vec2 k = p - b;
          float h = max(k.y, k.x);
          vec2 w = h > 0.0 ? k : vec2(b.y - p.x, -h);
          return (h > 0.0 ? 1.0 : -1.0) * length(max(w, 0.0));
        }
        // 7: 5-pointed star
        vec2 p = vec2(-q.y, q.x);
        const float an = 0.62831853; // pi / 5
        float ang = mod(atan(p.y, p.x) + an, 2.0 * an) - an;
        p = length(p) * vec2(cos(ang), abs(sin(ang)));
        float R = 1.4622325 * r;
        vec2 v0 = vec2(R, 0.0), v1 = vec2(0.80901699, 0.58778525) * (0.5 * R);
        vec2 e = v1 - v0, d = p - v0;
        float h = clamp(dot(d, e) / dot(e, e), 0.0, 1.0);
        float dist = length(d - e * h);
        float cr = d.x * e.y - d.y * e.x;
        return dist * (cr < 0.0 ? -1.0 : 1.0);
      }

      // Premultiplied linear RGBA of one dot at instant u
      vec4 evalDot(vec2 P, vec2 center, float r, float alpha) {
        vec2 q = P - center;
        if (v_meta.z > 0.5) { // soft shadow disc under pinned dot
          float s = r * 2.7;
          float t = length(q) / max(s, 1e-4);
          if (t >= 1.0) return vec4(0.0);
          float a = t < 0.45 ? mix(0.75, 0.45, t / 0.45) : mix(0.45, 0.0, (t - 0.45) / 0.55);
          a = a * a * 1.15; // smooth radial perception in linear light
          return vec4(0.0, 0.0, 0.0, a * alpha);
        }
        int sid = int(v_col.w + 0.5);
        float hollow = v_fx.x, front = v_fx.y, pin = v_fx.z, api = v_fx.w;
        vec3 col = v_col.rgb;
        vec4 res = vec4(0.0);

        // 1) Frontier glow underneath
        if (front > 0.001) {
          float sdG = shapeSD(q, r * 1.75, sid);
          float gCov = clamp(0.5 - sdG, 0.0, 1.0) * 0.17 * front;
          res = vec4(col * gCov, gCov);
        }

        // 2) Dot body + outline stroke (smoothly blends hollow/solid & pinned/unpinned!)
        float sd = shapeSD(q, r, sid);
        float fillCov = clamp(0.5 - sd, 0.0, 1.0);
        float hollowEff = hollow * (1.0 - pin);
        vec3 fillCol = mix(col, u_bgLin, hollowEff);
        float sw = mix(mix(1.2, 1.6, hollow), 2.5, pin) * u_dpr;
        float hw = 0.5 * sw;
        float strCov = clamp(hw + 0.5 - abs(sd), 0.0, 1.0);
        vec3 strCol = mix(mix(u_bgLin, col, hollow), u_textLin, pin);
        vec3 bodyRgb = strCol * strCov + fillCol * fillCov * (1.0 - strCov);
        float bodyA = strCov + fillCov * (1.0 - strCov);
        res = vec4(bodyRgb + res.rgb * (1.0 - bodyA), bodyA + res.a * (1.0 - bodyA));

        // 3) Dashed API-rate outer ring
        if (api > 0.001) {
          float big = v_meta.y;
          float rApi = r * v_meta.x + (big > 0.5 ? 2.5 : 2.0) * u_dpr;
          float aw = (big > 0.5 ? 0.55 : 0.45) * u_dpr;
          float dr = abs(length(q) - rApi);
          float rCov = clamp(aw + 0.5 - dr, 0.0, 1.0);
          if (rCov > 0.0) {
            float on = (big > 0.5 ? 1.6 : 1.2) * u_dpr;
            float per = (big > 0.5 ? 3.4 : 2.7) * u_dpr;
            float s = (atan(q.y, q.x) + 3.14159265) * rApi;
            float f = mod(s, per);
            // Smooth 1px AA on dash edges
            float dCov = clamp(min(f + 0.5, on + 0.5 - f), 0.0, 1.0);
            float aCov = rCov * dCov * 0.9 * api;
            res = vec4(col * aCov + res.rgb * (1.0 - aCov), aCov + res.a * (1.0 - aCov));
          }
        }
        return res * alpha;
      }

      void main() {
        vec2 P = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
        vec2 p0 = v_pos.xy, p1 = v_pos.zw, v = p1 - p0;
        float L = length(v);
        if (L < 0.01 && abs(v_rad.y - v_rad.x) < 0.01) {
          vec4 res = evalDot(P, p0, v_rad.x, 0.5 * (v_rad.z + v_rad.w));
          if (res.a <= 1e-5) discard;
          o = res;
          return;
        }
        // Tight overlap interval [u0, u1] where bounding circle touches pixel P
        float bound = v_meta.w;
        float u0 = 0.0, u1 = 1.0;
        if (L >= 0.01) {
          vec2 dir = v / L;
          vec2 d = P - p0;
          float across = abs(d.x * dir.y - d.y * dir.x);
          if (across > bound) discard;
          float along = dot(d, dir);
          float reach = sqrt(max(0.0, bound * bound - across * across));
          u0 = max(0.0, (along - reach) / L);
          u1 = min(1.0, (along + reach) / L);
          if (u1 <= u0 + 1e-6) discard;
        }
        float dt = u1 - u0;
        vec4 sum = vec4(0.0);
        for (int m = 0; m < 12; m++) {
          float u = u0 + dt * GL12_X[m];
          sum += GL12_W[m] * evalDot(P, p0 + v * u, mix(v_rad.x, v_rad.y, u), mix(v_rad.z, v_rad.w, u));
        }
        sum *= dt;
        if (sum.a <= 1e-5) discard;
        o = sum;
      }`;

    // 3) Exact 1D-Integrated Instanced Atlas Linear-Light Sprite Shader (Text+Halo RG & Pill Tags/Badges RGBA)
    const SPRITE_V = `#version 300 es
      uniform vec2 u_res;
      layout(location=0) in vec4 a_p;    // x0, y0, x1, y1 (device px, top-left of sprite)
      layout(location=1) in vec4 a_uv;   // ax, ay, sw, sh (atlas texels, device px size)
      layout(location=2) in vec4 a_ink;  // inkLin.rgb, alpha0
      layout(location=3) in vec4 a_meta; // alpha1, mode (0=RG text+halo, 1=premul sRGB RGBA), 0, 0
      flat out vec4 v_p; flat out vec4 v_uv; flat out vec4 v_ink; flat out vec2 v_meta;
      void main() {
        vec2 p0 = a_p.xy, p1 = a_p.zw, sz = a_uv.zw;
        vec2 mn = min(p0, p1) - 1.0, mx = max(p0, p1) + sz + 1.0;
        vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
        vec2 pos = mix(mn, mx, c);
        v_p = a_p; v_uv = a_uv; v_ink = a_ink; v_meta = a_meta.xy;
        gl_Position = vec4(pos.x / u_res.x * 2.0 - 1.0, 1.0 - pos.y / u_res.y * 2.0, 0.0, 1.0);
      }`;

    const SPRITE_F = `#version 300 es
      precision highp float;
      uniform vec2 u_res;
      uniform vec2 u_atlasSize;
      uniform vec3 u_bgLin;
      uniform sampler2D u_tex;
      flat in vec4 v_p; flat in vec4 v_uv; flat in vec4 v_ink; flat in vec2 v_meta;
      out vec4 o;

      vec3 toLin(vec3 s) {
        vec3 lo = s / 12.92;
        vec3 hi = pow((s + 0.055) / 1.055, vec3(2.4));
        return mix(lo, hi, step(vec3(0.04045), s));
      }

      vec4 sampleSprite(vec2 local) {
        vec2 cl = clamp(local, vec2(0.5), v_uv.zw - vec2(0.5));
        vec4 t = texture(u_tex, (v_uv.xy + cl) / u_atlasSize);
        if (v_meta.y < 0.5) {
          float ta = t.r, ha = t.g;
          vec3 rgb = v_ink.rgb * ta + u_bgLin * ha * (1.0 - ta);
          float a = ta + ha * (1.0 - ta);
          return vec4(rgb, a);
        }
        if (t.a <= 1e-5) return vec4(0.0);
        vec3 rgb = toLin(clamp(t.rgb / t.a, 0.0, 1.0)) * t.a;
        return vec4(rgb, t.a);
      }

      void main() {
        vec2 P = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
        vec2 p0 = v_p.xy, p1 = v_p.zw, v = p1 - p0, sz = v_uv.zw;
        float L = length(v);
        if (L < 0.02) {
          vec2 local = P - p0;
          if (local.x < 0.0 || local.x > sz.x || local.y < 0.0 || local.y > sz.y) discard;
          vec4 s = sampleSprite(local) * (0.5 * (v_ink.a + v_meta.x));
          if (s.a <= 1e-5) discard;
          o = s;
          return;
        }
        float u0 = 0.0, u1 = 1.0;
        for (int axis = 0; axis < 2; axis++) {
          float q = P[axis] - p0[axis], va = v[axis], sza = sz[axis];
          if (abs(va) < 1e-5) {
            if (q < 0.0 || q > sza) discard;
          } else {
            float a = (q - sza) / va, b = q / va;
            u0 = max(u0, min(a, b));
            u1 = min(u1, max(a, b));
          }
        }
        if (u1 <= u0 + 1e-6) discard;
        float dt = u1 - u0;
        float dist = dt * L;
        int M = clamp(int(ceil(dist * 2.0)), 1, 96);
        vec4 sum = vec4(0.0);
        float invM = 1.0 / float(M);
        for (int i = 0; i < 96; i++) {
          if (i >= M) break;
          float u = u0 + dt * ((float(i) + 0.5) * invM);
          vec2 local = P - (p0 + v * u);
          sum += sampleSprite(local) * mix(v_ink.a, v_meta.x, u);
        }
        sum *= dt * invM;
        if (sum.a <= 1e-5) discard;
        o = sum;
      }`;

    // 3b) Analytic Moving/Resizing Rounded-Rect Shader (Bars, Price Bars, Pinned Outlines, Hover Accents)
    const RECT_V = `#version 300 es
      uniform vec2 u_res;
      uniform float u_dpr;
      layout(location=0) in vec4 a_r0;   // x0, y0, w0, h0 (CSS px)
      layout(location=1) in vec4 a_r1;   // x1, y1, w1, h1 (CSS px)
      layout(location=2) in vec4 a_fill; // fillLin.rgb, fillA
      layout(location=3) in vec4 a_bdr;  // bdrLin.rgb, bdrA
      layout(location=4) in vec4 a_sty;  // alpha0, alpha1, radius_css, flags (1=top2,2=right2,4=all1,8=pinned2,16=clipTop,32=topRadOnly)
      flat out vec4 v_r0; flat out vec4 v_r1; flat out vec4 v_fill; flat out vec4 v_bdr; flat out vec4 v_sty;
      void main() {
        vec4 r0 = a_r0 * u_dpr, r1 = a_r1 * u_dpr;
        int fl = int(a_sty.w + 0.5);
        float pad = ((fl & 8) != 0 ? 2.5 * u_dpr : 0.0) + 1.5;
        vec2 mn = min(r0.xy, r1.xy) - pad;
        vec2 mx = max(r0.xy + r0.zw, r1.xy + r1.zw) + pad;
        vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
        vec2 pos = mix(mn, mx, c);
        v_r0 = r0; v_r1 = r1; v_fill = a_fill; v_bdr = a_bdr;
        v_sty = vec4(a_sty.x, a_sty.y, a_sty.z * u_dpr, a_sty.w);
        gl_Position = vec4(pos.x / u_res.x * 2.0 - 1.0, 1.0 - pos.y / u_res.y * 2.0, 0.0, 1.0);
      }`;

    const RECT_F = `#version 300 es
      precision highp float;
      ${GL8_DECL}
      uniform vec2 u_res;
      uniform float u_dpr;
      uniform vec3 u_textLin;
      flat in vec4 v_r0; flat in vec4 v_r1; flat in vec4 v_fill; flat in vec4 v_bdr; flat in vec4 v_sty;
      out vec4 o;

      float sdRoundRect(vec2 p, vec2 b, float r, bool topOnly) {
        float cr = topOnly && p.y > 0.0 ? 0.0 : min(r, min(b.x, b.y));
        vec2 q = abs(p) - b + cr;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cr;
      }

      vec4 evalRect(vec2 P, vec4 r, float alpha) {
        if (r.z <= 0.05 || r.w <= 0.05 || alpha <= 1e-4) return vec4(0.0);
        int fl = int(v_sty.w + 0.5);
        bool topOnly = (fl & 32) != 0;
        vec2 halfSz = 0.5 * r.zw;
        vec2 lp = P - (r.xy + halfSz);
        float d = sdRoundRect(lp, halfSz, v_sty.z, topOnly);
        float cov = clamp(0.5 - d, 0.0, 1.0);
        vec3 col = vec3(0.0);
        float a = 0.0;
        if (cov > 1e-4) {
          float mask = 1.0;
          if ((fl & 16) != 0) mask = smoothstep(0.0, 0.55, (P.y - r.y) / max(r.w, 1.0));
          float fa = v_fill.a * mask;
          float ba = 0.0;
          if ((fl & 4) != 0) {
            float bw = 1.0 * u_dpr;
            ba = v_bdr.a * clamp(0.5 + d + bw, 0.0, 1.0) * mask;
          } else {
            if ((fl & 1) != 0) ba = max(ba, v_bdr.a * clamp(2.0 * u_dpr - (P.y - r.y) + 0.5, 0.0, 1.0) * mask);
            if ((fl & 2) != 0) ba = max(ba, v_bdr.a * clamp(2.0 * u_dpr - (r.x + r.z - P.x) + 0.5, 0.0, 1.0) * mask);
          }
          // Border over fill (premultiplied)
          vec3 innerRgb = v_bdr.rgb * ba + v_fill.rgb * fa * (1.0 - ba);
          float innerA = ba + fa * (1.0 - ba);
          col = innerRgb * cov;
          a = innerA * cov;
        }
        if ((fl & 8) != 0) {
          float pw = 2.0 * u_dpr;
          float ring = clamp(0.5 + d, 0.0, 1.0) * clamp(0.5 - (d - pw), 0.0, 1.0);
          if (ring > 1e-4) {
            col += u_textLin * ring * (1.0 - a);
            a += ring * (1.0 - a);
          }
        }
        return vec4(col, a) * alpha;
      }

      void main() {
        vec2 P = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
        vec4 dr = v_r1 - v_r0;
        float move = abs(dr.x) + abs(dr.y) + abs(dr.z) + abs(dr.w);
        if (move < 0.02) {
          vec4 res = evalRect(P, v_r0, 0.5 * (v_sty.x + v_sty.y));
          if (res.a <= 1e-5) discard;
          o = res;
          return;
        }
        int fl = int(v_sty.w + 0.5);
        float pad = ((fl & 8) != 0 ? 2.5 * u_dpr : 0.0) + 1.5;
        float u0 = 0.0, u1 = 1.0;
        // Clip u so P.x in [x(u)-pad, x(u)+w(u)+pad] and P.y in [y(u)-pad, y(u)+h(u)+pad]
        for (int axis = 0; axis < 2; axis++) {
          float lo0 = v_r0[axis] - pad, lo1 = v_r1[axis] - pad;
          float hi0 = v_r0[axis] + v_r0[axis + 2] + pad, hi1 = v_r1[axis] + v_r1[axis + 2] + pad;
          float pa = P[axis];
          // lo0 + u*(lo1-lo0) <= pa
          float dlo = lo1 - lo0;
          if (abs(dlo) < 1e-5) { if (pa < lo0) discard; }
          else { float t = (pa - lo0) / dlo; if (dlo > 0.0) u1 = min(u1, t); else u0 = max(u0, t); }
          // hi0 + u*(hi1-hi0) >= pa
          float dhi = hi1 - hi0;
          if (abs(dhi) < 1e-5) { if (pa > hi0) discard; }
          else { float t = (pa - hi0) / dhi; if (dhi > 0.0) u0 = max(u0, t); else u1 = min(u1, t); }
        }
        if (u1 <= u0 + 1e-6) discard;
        float dt = u1 - u0;
        vec4 sum = vec4(0.0);
        for (int m = 0; m < 8; m++) {
          float u = u0 + dt * GL8_X[m];
          sum += GL8_W[m] * evalRect(P, v_r0 + dr * u, mix(v_sty.x, v_sty.y, u));
        }
        sum *= dt;
        if (sum.a <= 1e-5) discard;
        o = sum;
      }`;

    // 4) Fullscreen Add (slice -> accum) and Final Linear->sRGB + IGN Dither Resolve
    const FULL_V = `#version 300 es
      void main() {
        vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
        gl_Position = vec4(c * 2.0 - 1.0, 0.0, 1.0);
      }`;
    const ADD_F = `#version 300 es
      precision highp float;
      uniform sampler2D u_tex;
      out vec4 o;
      void main() { o = texelFetch(u_tex, ivec2(gl_FragCoord.xy), 0); }`;
    const RESOLVE_F = `#version 300 es
      precision highp float;
      uniform sampler2D u_tex;
      uniform float u_invS;
      uniform vec3 u_bgLin;
      out vec4 o;
      vec3 toSRGB(vec3 c) {
        c = clamp(c, 0.0, 1.0);
        vec3 lo = c * 12.92;
        vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
        return mix(lo, hi, step(vec3(0.0031308), c));
      }
      float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
      void main() {
        vec3 c = texelFetch(u_tex, ivec2(gl_FragCoord.xy), 0).rgb * u_invS;
        vec3 s = toSRGB(c);
        // Zero-mean triangular ±0.5 LSB dithering on non-background pixels eliminates 8-bit banding on faint streaks
        if (any(greaterThan(abs(c - u_bgLin), vec3(1e-5)))) {
          float n = ign(gl_FragCoord.xy) + ign(gl_FragCoord.xy + vec2(5.588238, 13.1123)) - 1.0;
          s = clamp(s + n * (0.5 / 255.0), 0.0, 1.0);
        }
        o = vec4(s, 1.0);
      }`;

    const ctxs = new WeakMap(); // canvas -> GL state
    let supported = null;

    function compile(gl, vs, fs) {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      return p;
    }

    function canUse() {
      if (timing.noGl) return false;
      if (supported !== null) return supported;
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
        if (!gl || !gl.getExtension('EXT_color_buffer_float')) { supported = false; return false; }
        const tex = gl.createTexture(), fbo = gl.createFramebuffer();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        supported = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.deleteFramebuffer(fbo); gl.deleteTexture(tex);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch { supported = false; }
      return supported;
    }

    function initCanvas(canvas) {
      let st = ctxs.get(canvas);
      if (st) return st;
      try {
        const gl = canvas.getContext('webgl2', {
          alpha: false, antialias: false, depth: false, stencil: false,
          preserveDrawingBuffer: true, powerPreference: 'high-performance',
        });
        if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
        const lineP = compile(gl, LINE_V, LINE_F);
        const dotP = compile(gl, DOT_V, DOT_F);
        const sprP = compile(gl, SPRITE_V, SPRITE_F);
        const rectP = compile(gl, RECT_V, RECT_F);
        const addP = compile(gl, FULL_V, ADD_F);
        const resP = compile(gl, FULL_V, RESOLVE_F);
        const loc = (p, names) => Object.fromEntries(names.map(n => [n, gl.getUniformLocation(p, n)]));

        const mkInstVao = (strideFloats, layout) => {
          const vao = gl.createVertexArray(), buf = gl.createBuffer();
          gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          const stride = strideFloats * 4;
          for (const [i, sz, off] of layout) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, sz, gl.FLOAT, false, stride, off);
            gl.vertexAttribDivisor(i, 1);
          }
          return [vao, buf];
        };

        const [lineVao, lineBuf] = mkInstVao(18, [[0, 4, 0], [1, 4, 16], [2, 4, 32], [3, 4, 48], [4, 2, 64]]);
        const [dotVao, dotBuf] = mkInstVao(20, [[0, 4, 0], [1, 4, 16], [2, 4, 32], [3, 4, 48], [4, 4, 64]]);
        const [sprVao, sprBuf] = mkInstVao(16, [[0, 4, 0], [1, 4, 16], [2, 4, 32], [3, 4, 48]]);
        const [rectVao, rectBuf] = mkInstVao(20, [[0, 4, 0], [1, 4, 16], [2, 4, 32], [3, 4, 48], [4, 4, 64]]);

        const emptyVao = gl.createVertexArray();
        gl.bindVertexArray(null);

        const mkTarget = () => {
          const tex = gl.createTexture(), fbo = gl.createFramebuffer();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          return { tex, fbo };
        };

        // Single 2048x2048 dynamic shelf-packed sprite atlas -> all labels/tags/badges in 1 instanced draw call!
        const ATLAS_SZ = 2048;
        const atlasTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_SZ, ATLAS_SZ, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        st = {
          gl, rw: 0, rh: 0, dashVer: -1,
          slice: mkTarget(), accum: mkTarget(),
          lineP, lineVao, lineBuf, lineCap: 0, lineArr: new Float32Array(256 * 18),
          lineU: loc(lineP, ['u_res', 'u_dpr', 'u_dash0[0]', 'u_dash1[0]']),
          dotP, dotVao, dotBuf, dotCap: 0, dotArr: new Float32Array(256 * 20),
          dotU: loc(dotP, ['u_res', 'u_dpr', 'u_bgLin', 'u_textLin']),
          sprP, sprVao, sprBuf, sprCap: 0, sprArr: new Float32Array(256 * 16),
          sprU: loc(sprP, ['u_res', 'u_atlasSize', 'u_bgLin', 'u_tex']),
          rectP, rectVao, rectBuf, rectCap: 0, rectArr: new Float32Array(256 * 20),
          rectU: loc(rectP, ['u_res', 'u_dpr', 'u_textLin']),
          emptyVao,
          addP, addU: loc(addP, ['u_tex']),
          resP, resU: loc(resP, ['u_tex', 'u_invS', 'u_bgLin']),
          atlas: { tex: atlasTex, size: ATLAS_SZ, x: 1, y: 1, rowH: 0, map: new WeakMap(), gen: spriteGen },
          dotTraj: new Float32Array(1024),
          tsBuf: new Float32Array(24),
          d0Buf: new Float32Array(64), d1Buf: new Float32Array(64),
        };
        ctxs.set(canvas, st);
        return st;
      } catch { return null; }
    }

    function ensureSize(st, w, h) {
      if (st.rw === w && st.rh === h) return;
      st.rw = w; st.rh = h;
      const gl = st.gl;
      for (const tgt of [st.slice, st.accum]) {
        gl.bindTexture(gl.TEXTURE_2D, tgt.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, tgt.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tgt.tex, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function checkAtlas(st) {
      const a = st.atlas;
      if (a.gen !== spriteGen || a.y > a.size - 256) {
        a.x = 1; a.y = 1; a.rowH = 0;
        a.map = new WeakMap();
        a.gen = spriteGen;
      }
    }

    function atlasEntry(st, sp) {
      const a = st.atlas;
      let e = a.map.get(sp.canvas);
      if (e) return e;
      const w = sp.canvas.width, h = sp.canvas.height;
      if (w >= a.size - 2 || h >= a.size - 2) return null;
      if (a.x + w + 1 >= a.size) { a.x = 1; a.y += a.rowH + 1; a.rowH = 0; }
      if (a.y + h + 1 >= a.size) {
        // Emergency wrap (extremely rare since checkAtlas resets before frame when y > size - 256)
        a.x = 1; a.y = 1; a.rowH = 0; a.map = new WeakMap();
      }
      const gl = st.gl;
      gl.bindTexture(gl.TEXTURE_2D, a.tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, sp.mode === 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, a.x, a.y, gl.RGBA, gl.UNSIGNED_BYTE, sp.canvas);
      e = { ax: a.x, ay: a.y, w, h, mode: sp.mode };
      a.map.set(sp.canvas, e);
      a.x += w + 1;
      if (h > a.rowH) a.rowH = h;
      return e;
    }

    function uploadBuf(gl, buf, st, capKey, arr, floatCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      if (floatCount > st[capKey]) {
        const cap = Math.max(floatCount, arr.length);
        gl.bufferData(gl.ARRAY_BUFFER, cap * 4, gl.STREAM_DRAW);
        st[capKey] = cap;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, arr.subarray(0, floatCount));
    }

    function syncDashes(st) {
      if (st.dashVer === dashTable.length) return;
      st.dashVer = dashTable.length;
      for (let i = 0; i < dashTable.length; i++) {
        st.d0Buf.set(dashTable[i].d0, i * 4);
        st.d1Buf.set(dashTable[i].d1, i * 4);
      }
      const gl = st.gl;
      gl.useProgram(st.lineP);
      gl.uniform4fv(st.lineU['u_dash0[0]'], st.d0Buf);
      gl.uniform4fv(st.lineU['u_dash1[0]'], st.d1Buf);
    }

    function flushLines(st, arr, count, dpr) {
      if (!count) return;
      const gl = st.gl;
      syncDashes(st);
      gl.useProgram(st.lineP);
      gl.uniform2f(st.lineU.u_res, st.rw, st.rh);
      gl.uniform1f(st.lineU.u_dpr, dpr);
      gl.bindVertexArray(st.lineVao);
      uploadBuf(gl, st.lineBuf, st, 'lineCap', arr, count * 18);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }

    function flushDots(st, arr, count, dpr, bgL, textL) {
      if (!count) return;
      const gl = st.gl;
      gl.useProgram(st.dotP);
      gl.uniform2f(st.dotU.u_res, st.rw, st.rh);
      gl.uniform1f(st.dotU.u_dpr, dpr);
      gl.uniform3fv(st.dotU.u_bgLin, bgL);
      gl.uniform3fv(st.dotU.u_textLin, textL);
      gl.bindVertexArray(st.dotVao);
      uploadBuf(gl, st.dotBuf, st, 'dotCap', arr, count * 20);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }

    function flushSprites(st, arr, count, bgL) {
      if (!count) return;
      const gl = st.gl;
      gl.useProgram(st.sprP);
      gl.uniform2f(st.sprU.u_res, st.rw, st.rh);
      gl.uniform2f(st.sprU.u_atlasSize, st.atlas.size, st.atlas.size);
      gl.uniform3fv(st.sprU.u_bgLin, bgL);
      gl.uniform1i(st.sprU.u_tex, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, st.atlas.tex);
      gl.bindVertexArray(st.sprVao);
      uploadBuf(gl, st.sprBuf, st, 'sprCap', arr, count * 16);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }

    function flushRects(st, arr, count, dpr, textL) {
      if (!count) return;
      const gl = st.gl;
      gl.useProgram(st.rectP);
      gl.uniform2f(st.rectU.u_res, st.rw, st.rh);
      gl.uniform1f(st.rectU.u_dpr, dpr);
      gl.uniform3fv(st.rectU.u_textLin, textL);
      gl.bindVertexArray(st.rectVao);
      uploadBuf(gl, st.rectBuf, st, 'rectCap', arr, count * 20);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }

    function addSlice(st) {
      const gl = st.gl;
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.accum.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(st.addP);
      gl.bindVertexArray(st.emptyVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, st.slice.tex);
      gl.uniform1i(st.addU.u_tex, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function resolve(st, tex, S, bgL) {
      const gl = st.gl;
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.disable(gl.BLEND);
      gl.useProgram(st.resP);
      gl.bindVertexArray(st.emptyVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(st.resU.u_tex, 0);
      gl.uniform1f(st.resU.u_invS, 1 / S);
      gl.uniform3fv(st.resU.u_bgLin, bgL);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    return { canUse, initCanvas, ensureSize, checkAtlas, atlasEntry, flushLines, flushDots, flushSprites, flushRects, addSlice, resolve };
  })();

  // ---- Mounting & Runtime Animation State ----
  function freshRun(scene) {
    return {
      t0: null, last: 0, moving: false,
      dots: new Map(),      // slug -> { sx, sy, sr, alpha, front, pin, edge, born, enterT0 }
      ghostDots: [],        // { x, y, sx, sy, r, shape, hollow, c, reach, api, edge, alpha, t0 }
      gridX: new Map(),     // key -> { sp, born }
      gridY: new Map(),
      ghostGridX: [],       // { at, sp, t0, a0 }
      ghostGridY: [],
      ticks: new Map(),     // key -> { sx, sy, born }
      ghostTicks: [],       // { x, y, sx, sy, text, align, t0, a0 }
      notes: new Map(),     // noteKey -> { sx, sy, anchor, born, enterT0 }
      ghostNotes: [],       // { x, y, sx, sy, anchor, dx, dy, text, slug, align, ink, delta, step, lead, t0, a0 }
      edgeBorn: new Set(),  // front / chain / effort edge keys that fade in
      ghostEdges: [],       // { idA, idB, pA, pB, col, w, dashId, kind, alpha, t0, chainCorner }
      badges: new Map(),    // slug -> { born }
      ghostBadges: [],      // { slug, x, y, sx, sy, r, n, t0, a0 }
      twin: null,           // { sx1, sy1, sx2, sy2, born }
      ghostTwin: null,
      // Smooth interactive hover / spotlight / preview / pin-focus state
      prevSpec: null, prevAmt: 0, focusAmt: scene.pins?.size ? 1 : 0,
      modelAlpha: new Map(), // model -> smooth spotlight multiplier (0.1..1)
      propLast: 0,
    };
  }

  const noteKeyOf = n => (n.delta ? `D|${n.leg}|${n.from}|${n.to}|${n.text}` : `${n.slug}|${n.text}`);
  const noteAnchorKey = n => (n.delta ? `D|${n.leg}|${n.from}|${n.to}` : `N|${n.slug}`);

  function mount(host, drawing, label = '') {
    const scene = drawing.scene;
    const wantGl = scene.big && GL.canUse();
    let canvas = host.firstElementChild;
    if (!(canvas instanceof HTMLCanvasElement) || !!canvas._gl !== wantGl) {
      if (canvas) { scenes.delete(canvas); watcher.unobserve(canvas); }
      canvas = document.createElement('canvas');
      canvas._gl = wantGl;
      host.replaceChildren(canvas);
      watcher.observe(canvas);
    }
    const was = scenes.get(canvas);
    if (previewed === was) previewed = null;
    scene.visible = was?.visible ?? true;
    scene.dirty = true;
    scene.busy = false;
    scene.preview = null;
    runs.set(scene, freshRun(scene));
    scenes.set(canvas, scene);

    const dpr = devicePixelRatio || 1;
    const [width, height] = [Math.max(1, Math.round(scene.w * dpr)), Math.max(1, Math.round(scene.h * dpr))];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const [cssW, cssH] = [scene.w + 'px', scene.h + 'px'];
    if (canvas.style.width !== cssW) canvas.style.width = cssW;
    if (canvas.style.height !== cssH) canvas.style.height = cssH;
    if (label) {
      if (canvas.getAttribute('aria-label') !== label) canvas.setAttribute('aria-label', label);
      if (canvas.getAttribute('role') !== 'img') canvas.setAttribute('role', 'img');
      canvas.removeAttribute('aria-hidden');
    } else if (canvas.getAttribute('aria-hidden') !== 'true') {
      canvas.removeAttribute('role'); canvas.removeAttribute('aria-label'); canvas.setAttribute('aria-hidden', 'true');
    }
    wake();
  }

  // Evaluate a dot's live position, velocity, radius, and visual weights at elapsed time t (seconds)
  function evalDotState(d, ds, t) {
    if (!ds) return { x: d.x, y: d.y, vx: 0, vy: 0, r: d.r, vr: 0, alpha: 1, front: d.front ? 1 : 0, pin: d.pinned ? 1 : 0, edge: d.edge ? 1 : 0 };
    const x = spVal(d.x, ds.sx, t, W_POS), y = spVal(d.y, ds.sy, t, W_POS);
    const vx = spVel(ds.sx, t, W_POS), vy = spVel(ds.sy, t, W_POS);
    const r = ds.born ? d.r * enterDotRAt(t) : spVal(d.r, ds.sr, t, W_PROP);
    const vr = ds.born ? 0 : spVel(ds.sr, t, W_PROP);
    const alpha = ds.born ? ds.alpha * enterDotAt(t) : ds.alpha;
    return { x, y, vx, vy, r, vr, alpha, front: ds.front, pin: ds.pin, edge: ds.edge };
  }

  // Build individual edges of a scene (frontier, pin chain, effort lines) for seamless edge-matched morphing
  function edgesOf(scene) {
    const map = new Map();
    if (scene.front && scene.frontIds) {
      for (let i = 1; i < scene.frontIds.length; i++) {
        const a = scene.frontIds[i - 1], b = scene.frontIds[i];
        map.set(`F|${a}|${b}`, { kind: 'front', idA: a, idB: b, pA: scene.front[i - 1], pB: scene.front[i], idx: i });
      }
    }
    for (const l of scene.lines) {
      if (l.chain) {
        // Chain ids are [s0, [s1, s0], s1, [s2, s1], s2, ...] -> pairs of legs per link (s_{i-1} -> s_i)
        for (let i = 0; i + 2 < l.ids.length; i += 2) {
          const a = l.ids[i], corner = l.ids[i + 1], b = l.ids[i + 2];
          map.set(`C|${a}|${b}`, { kind: 'chain', idA: a, corner, idB: b, pA: l.pts[i], pC: l.pts[i + 1], pB: l.pts[i + 2] });
        }
      } else {
        for (let i = 1; i < l.ids.length; i++) {
          const a = l.ids[i - 1], b = l.ids[i];
          map.set(`L|${l.model}|${a}|${b}`, { kind: 'line', model: l.model, family: l.family, c: l.c, dash: l.dash, idA: a, idB: b, pA: l.pts[i - 1], pB: l.pts[i], idx: i });
        }
      }
    }
    return map;
  }

  // Capture exact live screen state of `scene` at the current moment, for the next scene to glide from.
  function places(scene) {
    if (!scene || !scene.big) return null;
    const run = runs.get(scene);
    if (!run) return null;
    const now = run.moving && run.last ? run.last : performance.now();
    // If moving and t0 is null (redirected before first painted frame), evaluate at t = 0, NEVER settled (10)!
    const t = run.moving ? (run.t0 !== null ? Math.max(0, (now - run.t0) / 1000 * timing.speed) : 0) : 10;
    return { scene, run, t };
  }

  // Transition the freshly mounted large scene smoothly from `before` with C1 spring velocity carry-over,
  // coordinate-mapped gridlines & ticks, dot-anchored labels, edge-matched lines, and preserved ghosts.
  function glide(host, before) {
    const canvas = host.firstElementChild;
    const scene = scenes.get(canvas);
    if (!scene || !timing.smooth || !before || !scene.big) return;
    const run = runs.get(scene);
    const { scene: old, run: oldRun, t: oldT } = before;
    const w = scene.w, h = scene.h;
    let changed = false;

    const oldDotPos = new Map(); // slug -> { x, y, vx, vy, r, vr, alpha, front, pin, edge }
    const oldDotTarget = d => {
      const ds = oldRun.dots.get(d.slug);
      return evalDotState(d, ds, oldT);
    };
    for (const d of old.dots) oldDotPos.set(d.slug, oldDotTarget(d));

    // Helper to evaluate a node (slug or [slugX, slugY]) at oldT
    const evalNodeOld = (id, fallback) => {
      if (Array.isArray(id)) {
        const ax = oldDotPos.get(id[0]), ay = oldDotPos.get(id[1]);
        return [ax ? ax.x : fallback[0], ay ? ay.y : fallback[1]];
      }
      const p = oldDotPos.get(id);
      return p ? [p.x, p.y] : fallback;
    };

    // Carry forward still-fading ghosts by advancing their relative age `age0` (immune to idle clock gaps!)
    const carryGhost = g => {
      const nextAge = (g.age0 ?? 0) + oldT;
      return nextAge < 0.085 ? { ...g, age0: nextAge } : null;
    };

    // 1) Dots: C1 velocity carry-over; off-screen zoomed dots fly in through clip rect (bounded to 2x viewport)
    const sane = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -w && x < 2 * w && y > -h && y < 2 * h;
    for (const d of scene.dots) {
      const prev = oldDotPos.get(d.slug);
      if (!prev || !sane(prev.x, prev.y)) {
        run.dots.set(d.slug, {
          sx: null, sy: null, sr: null, alpha: 1,
          front: d.front ? 1 : 0, pin: d.pinned ? 1 : 0, edge: d.edge ? 1 : 0,
          born: true,
        });
        changed = true;
        continue;
      }
      const sx = spNew(prev.x, d.x, prev.vx, W_POS);
      const sy = spNew(prev.y, d.y, prev.vy, W_POS);
      const sr = spNew(prev.r, d.r, prev.vr, W_PROP);
      if (sx || sy || sr || Math.abs(prev.front - (d.front ? 1 : 0)) > 0.01
        || Math.abs(prev.pin - (d.pinned ? 1 : 0)) > 0.01 || Math.abs(prev.edge - (d.edge ? 1 : 0)) > 0.01) changed = true;
      run.dots.set(d.slug, {
        sx, sy, sr,
        alpha: prev.alpha,
        front: prev.front,
        pin: prev.pin,
        edge: prev.edge,
        born: false,
      });
    }

    // Carry forward still-fading ghost dots from interrupted transitions!
    for (const g of oldRun.ghostDots) { const c = carryGhost(g); if (c) { run.ghostDots.push(c); changed = true; } }
    for (const d of old.dots) {
      if (scene.bySlug.has(d.slug)) continue;
      const prev = oldDotPos.get(d.slug);
      if (!prev || prev.alpha < 0.02) continue;
      const oa = old.area;
      if (prev.x < oa.l - 24 || prev.x > oa.l + oa.w + 24 || prev.y < oa.t - 24 || prev.y > oa.t + oa.h + 24) continue;
      const coastX = prev.x + clamp(prev.vx * 0.035, -40, 40), coastY = prev.y + clamp(prev.vy * 0.035, -40, 40);
      run.ghostDots.push({
        x: coastX, y: coastY,
        sx: spNew(prev.x, coastX, prev.vx, W_POS), sy: spNew(prev.y, coastY, prev.vy, W_POS),
        r: prev.r, shape: d.shape, hollow: d.hollow, c: d.c, reach: d.reach, api: d.api, edge: d.edge,
        alpha: prev.alpha, age0: 0,
      });
      changed = true;
    }

    // 2) Edge-matched frontier, pin chain, and effort lines (unchanged edges stay rock-steady!)
    const oldEdges = edgesOf(old), newEdges = edgesOf(scene);
    for (const g of oldRun.ghostEdges) { const c = carryGhost(g); if (c) { run.ghostEdges.push(c); changed = true; } }
    for (const [k] of newEdges) if (!oldEdges.has(k)) { run.edgeBorn.add(k); changed = true; }
    for (const [k, e] of oldEdges) {
      if (newEdges.has(k)) continue;
      const pA = evalNodeOld(e.idA, e.pA), pB = evalNodeOld(e.idB, e.pB);
      const pC = e.corner ? evalNodeOld(e.corner, e.pC) : null;
      run.ghostEdges.push({ ...e, pA, pB, pC, age0: 0 });
      changed = true;
    }

    // 3) Coordinate-mapped gridlines & ticks (scales stretch/compress continuously like graph paper!)
    const sameX = !!(old.axes && scene.axes && old.axes.x === scene.axes.x);
    const sameY = !!(old.axes && scene.axes && old.axes.y === scene.axes.y);
    const saneX = v => Number.isFinite(v) && v > -w * 0.8 && v < w * 1.8;
    const saneY = v => Number.isFinite(v) && v > -h * 0.8 && v < h * 1.8;

    const mapGrid = (axis, same, oldScale, newScale, saneF) => {
      const oldList = old[axis], newList = scene[axis];
      const oldMap = oldRun[axis], newMap = run[axis];
      const gKey = axis === 'gridX' ? 'ghostGridX' : 'ghostGridY';
      for (const g of oldRun[gKey]) { const c = carryGhost(g); if (c) { run[gKey].push(c); changed = true; } }
      const byKey = new Map(oldList.map(g => [g.key, g]));
      for (const g of newList) {
        const o = byKey.get(g.key);
        if (o) {
          byKey.delete(g.key);
          const os = oldMap.get(o.key);
          const cur = os ? spVal(o.at, os.sp, oldT, W_POS) : o.at;
          const vel = os ? spVel(os.sp, oldT, W_POS) : 0;
          const sp = spNew(cur, g.at, vel, W_POS);
          if (sp) changed = true;
          newMap.set(g.key, { sp, born: false });
        } else {
          let sp = null;
          if (same && g.v !== undefined) {
            const from = oldScale(g.v);
            if (saneF(from)) sp = spNew(from, g.at, 0, W_POS);
          }
          newMap.set(g.key, { sp, born: true });
          changed = true;
        }
      }
      for (const o of byKey.values()) {
        const os = oldMap.get(o.key);
        const cur = os ? spVal(o.at, os.sp, oldT, W_POS) : o.at;
        const vel = os ? spVel(os.sp, oldT, W_POS) : 0;
        let dest = cur;
        if (same && o.v !== undefined) {
          const to = newScale(o.v);
          if (saneF(to)) dest = to;
        }
        run[gKey].push({ at: dest, sp: spNew(cur, dest, vel, W_POS), age0: 0, a0: os?.born ? enterLineAt(oldT) : 1 });
        changed = true;
      }
    };
    mapGrid('gridX', sameX, old.axes?.X, scene.axes?.X, saneX);
    mapGrid('gridY', sameY, old.axes?.Y, scene.axes?.Y, saneY);

    // Ticks (also coordinate-mapped!)
    for (const g of oldRun.ghostTicks) { const c = carryGhost(g); if (c) { run.ghostTicks.push(c); changed = true; } }
    const oldTicks = new Map(old.ticks.map(t => [t.key, t]));
    for (const tk of scene.ticks) {
      const o = oldTicks.get(tk.key);
      if (o) {
        oldTicks.delete(tk.key);
        const os = oldRun.ticks.get(o.key);
        const cx = os ? spVal(o.x, os.sx, oldT, W_POS) : o.x, vx = os ? spVel(os.sx, oldT, W_POS) : 0;
        const cy = os ? spVal(o.y, os.sy, oldT, W_POS) : o.y, vy = os ? spVel(os.sy, oldT, W_POS) : 0;
        const sx = spNew(cx, tk.x, vx, W_POS), sy = spNew(cy, tk.y, vy, W_POS);
        if (sx || sy) changed = true;
        run.ticks.set(tk.key, { sx, sy, born: false });
      } else {
        let sx = null, sy = null;
        if (tk.axis === 'x' && sameX && tk.v !== undefined) {
          const from = old.axes.X(tk.v);
          if (saneX(from)) sx = spNew(from, tk.x, 0, W_POS);
        } else if (tk.axis === 'y' && sameY && tk.v !== undefined) {
          const from = old.axes.Y(tk.v) + 3.5;
          if (saneY(from)) sy = spNew(from, tk.y, 0, W_POS);
        }
        run.ticks.set(tk.key, { sx, sy, born: true });
        changed = true;
      }
    }
    for (const o of oldTicks.values()) {
      const os = oldRun.ticks.get(o.key);
      const cx = os ? spVal(o.x, os.sx, oldT, W_POS) : o.x, vx = os ? spVel(os.sx, oldT, W_POS) : 0;
      const cy = os ? spVal(o.y, os.sy, oldT, W_POS) : o.y, vy = os ? spVel(os.sy, oldT, W_POS) : 0;
      let dx = cx, dy = cy;
      if (o.axis === 'x' && sameX && o.v !== undefined) { const to = scene.axes.X(o.v); if (saneX(to)) dx = to; }
      else if (o.axis === 'y' && sameY && o.v !== undefined) { const to = scene.axes.Y(o.v) + 3.5; if (saneY(to)) dy = to; }
      run.ghostTicks.push({
        x: dx, y: dy, sx: spNew(cx, dx, vx, W_POS), sy: spNew(cy, dy, vy, W_POS),
        text: o.text, align: o.align, age0: 0, a0: os?.born ? enterLineAt(oldT) : 1,
      });
      changed = true;
    }

    // 4) Notes & Delta Pill Tags: dot-anchored & leg-anchored so labels NEVER detach or appear before their dot!
    for (const g of oldRun.ghostNotes) { const c = carryGhost(g); if (c) { run.ghostNotes.push(c); changed = true; } }
    const oldNotesByKey = new Map(old.notes.map(n => [noteKeyOf(n), n]));
    const oldNotesByAnchor = new Map(old.notes.map(n => [noteAnchorKey(n), n]));
    const newNotesByAnchor = new Map(scene.notes.map(n => [noteAnchorKey(n), n]));

    const evalOldNotePos = o => {
      const os = oldRun.notes.get(noteKeyOf(o));
      if (!os) return { x: o.x, y: o.y, vx: 0, vy: 0, born: false };
      if (os.anchor && oldDotPos.has(os.anchor)) {
        const dp = oldDotPos.get(os.anchor), od = old.bySlug.get(os.anchor);
        return { x: dp.x + (o.x - od.x), y: dp.y + (o.y - od.y), vx: dp.vx, vy: dp.vy, born: os.born };
      }
      return {
        x: spVal(o.x, os.sx, oldT, W_POS), y: spVal(o.y, os.sy, oldT, W_POS),
        vx: spVel(os.sx, oldT, W_POS), vy: spVel(os.sy, oldT, W_POS), born: os.born,
      };
    };

    for (const n of scene.notes) {
      const nk = noteKeyOf(n), ak = noteAnchorKey(n);
      const exact = oldNotesByKey.get(nk);
      if (exact) {
        oldNotesByKey.delete(nk);
        const cur = evalOldNotePos(exact);
        const sx = spNew(cur.x, n.x, cur.vx, W_POS), sy = spNew(cur.y, n.y, cur.vy, W_POS);
        if (sx || sy) changed = true;
        run.notes.set(nk, { sx, sy, anchor: null, born: false });
        continue;
      }
      const twin = oldNotesByAnchor.get(ak);
      if (twin) {
        const cur = evalOldNotePos(twin);
        run.notes.set(nk, { sx: spNew(cur.x, n.x, cur.vx, W_POS), sy: spNew(cur.y, n.y, cur.vy, W_POS), anchor: null, born: true });
        changed = true;
        continue;
      }
      const ds = run.dots.get(n.slug);
      if (!n.delta && ds && !ds.born && (ds.sx || ds.sy)) {
        run.notes.set(nk, { sx: null, sy: null, anchor: n.slug, born: true });
      } else {
        run.notes.set(nk, { sx: null, sy: null, anchor: null, born: true });
      }
      changed = true;
    }

    for (const o of oldNotesByKey.values()) {
      const cur = evalOldNotePos(o);
      const ak = noteAnchorKey(o);
      const repl = newNotesByAnchor.get(ak);
      let sx = null, sy = null, anchor = null, dx = 0, dy = 0, destX = cur.x, destY = cur.y;
      if (repl) {
        destX = repl.x; destY = repl.y;
        sx = spNew(cur.x, destX, cur.vx, W_POS);
        sy = spNew(cur.y, destY, cur.vy, W_POS);
      } else if (!o.delta && scene.bySlug.has(o.slug) && oldDotPos.has(o.slug)) {
        const dp = oldDotPos.get(o.slug);
        anchor = o.slug;
        dx = cur.x - dp.x;
        dy = cur.y - dp.y;
      }
      const od = oldDotPos.get(o.slug);
      run.ghostNotes.push({
        x: destX, y: destY, sx, sy, anchor, dx, dy,
        text: o.text, slug: o.slug, align: o.align, ink: o.ink, delta: o.delta, step: o.step,
        lead: o.lead ? { x1: od ? od.x : o.lead.x1, y1: od ? od.y : o.lead.y1, offX: o.lead.x2 - o.x, offY: o.lead.y2 - o.y, c: o.lead.c } : null,
        age0: 0, a0: cur.born ? enterLabelAt(oldT) : 1,
      });
      changed = true;
    }

    // 5) Badges
    for (const g of oldRun.ghostBadges) { const c = carryGhost(g); if (c) { run.ghostBadges.push(c); changed = true; } }
    const oldBadges = new Map((old.badges ?? []).map(b => [b.slug, b]));
    for (const b of scene.badges ?? []) {
      const ob = oldBadges.get(b.slug);
      if (ob && ob.n === b.n) { oldBadges.delete(b.slug); run.badges.set(b.slug, { born: false }); }
      else { run.badges.set(b.slug, { born: true }); changed = true; }
    }
    for (const ob of oldBadges.values()) {
      const prev = oldDotPos.get(ob.slug);
      if (prev) {
        run.ghostBadges.push({ slug: ob.slug, x: prev.x, y: prev.y, r: prev.r, n: ob.n, age0: 0, a0: 1 });
        changed = true;
      }
    }

    // 6) Twin equality diagonal
    if (scene.twin) {
      const t = scene.twin, o = old.twin;
      if (!o) { run.twin = { sx1: null, sy1: null, sx2: null, sy2: null, born: true }; changed = true; }
      else {
        const ot = oldRun.twin;
        const x1 = ot ? spVal(o.x1, ot.sx1, oldT, W_POS) : o.x1, vx1 = ot ? spVel(ot.sx1, oldT, W_POS) : 0;
        const y1 = ot ? spVal(o.y1, ot.sy1, oldT, W_POS) : o.y1, vy1 = ot ? spVel(ot.sy1, oldT, W_POS) : 0;
        const x2 = ot ? spVal(o.x2, ot.sx2, oldT, W_POS) : o.x2, vx2 = ot ? spVel(ot.sx2, oldT, W_POS) : 0;
        const y2 = ot ? spVal(o.y2, ot.sy2, oldT, W_POS) : o.y2, vy2 = ot ? spVel(ot.sy2, oldT, W_POS) : 0;
        const sx1 = spNew(x1, t.x1, vx1, W_POS), sy1 = spNew(y1, t.y1, vy1, W_POS);
        const sx2 = spNew(x2, t.x2, vx2, W_POS), sy2 = spNew(y2, t.y2, vy2, W_POS);
        if (sx1 || sy1 || sx2 || sy2) changed = true;
        run.twin = { sx1, sy1, sx2, sy2, born: false };
      }
    } else if (old.twin) {
      const o = old.twin, ot = oldRun.twin;
      run.ghostTwin = {
        x1: ot ? spVal(o.x1, ot.sx1, oldT, W_POS) : o.x1, y1: ot ? spVal(o.y1, ot.sy1, oldT, W_POS) : o.y1,
        x2: ot ? spVal(o.x2, ot.sx2, oldT, W_POS) : o.x2, y2: ot ? spVal(o.y2, ot.sy2, oldT, W_POS) : o.y2,
        text: o.text, age0: 0,
      };
      changed = true;
    }

    // Carry forward interactive fade states (preview, pin focus, legend spotlight)
    run.prevSpec = oldRun.prevSpec;
    run.prevAmt = oldRun.prevAmt;
    run.focusAmt = oldRun.focusAmt;
    for (const [m, v] of oldRun.modelAlpha) run.modelAlpha.set(m, v);
    if (Math.abs(run.focusAmt - (scene.pins?.size ? 1 : 0)) > 0.004) changed = true;

    if (!changed) return;
    run.moving = true;
    // If redirecting mid-flight, anchor t0 to the previous frame's paint timestamp so the next frame's
    // shutter integral stitches seamlessly to the end of the previous frame with zero temporal gap!
    run.t0 = oldRun.moving && oldRun.last ? oldRun.last : null;
    run.last = oldRun.moving && oldRun.last ? oldRun.last : 0;
    touch(scene);
  }

  function hot(model) {
    if (model === state.hot) return;
    const was = state.hot;
    state.hot = model;
    for (const scene of scenes.values()) if (scene.big || scene.models.has(was) || scene.models.has(model)) touch(scene);
    for (const bs of barScenes.values()) { bs.dirty = true; wake(); }
  }
  function lit(keeps) {
    state.lit = keeps;
    for (const scene of scenes.values()) touch(scene);
    for (const bs of barScenes.values()) { bs.dirty = true; wake(); }
  }
  function preview(host, spec) {
    if (previewed && previewed !== scenes.get(host?.firstElementChild)) {
      previewed.preview = null;
      touch(previewed);
      previewed = null;
    }
    const scene = spec ? scenes.get(host?.firstElementChild) : previewed;
    if (!scene) return;
    scene.preview = spec || null;
    previewed = spec ? scene : null;
    touch(scene);
  }
  function refresh() {
    palette = null;
    rgbs.clear();
    lins.clear();
    clearSprites();
    for (const scene of scenes.values()) { scene.warmed = false; touch(scene); }
    for (const bs of barScenes.values()) { bs.dirty = true; wake(); }
  }
  night.addEventListener('change', refresh);

  // Idle sprite warmup so the very first chart move pays zero texture-upload cost
  const later = window.requestIdleCallback ? f => requestIdleCallback(f, { timeout: 800 }) : f => setTimeout(f, 40);
  function warm(canvas, scene, pal, dark, dpr) {
    const glSt = canvas._gl ? GL.initCanvas(canvas) : null;
    const jobs = [];
    for (const t of scene.ticks) jobs.push(() => makeTextSprite(`10.5px ${pal.family}`, t.text, false, dpr));
    if (scene.twin?.text) jobs.push(() => makeTextSprite(`10.5px ${pal.family}`, scene.twin.text, false, dpr));
    for (const n of scene.notes) {
      if (n.delta) jobs.push(() => makeTagSprite(n.text, n.step, pal, dark, dpr));
      else jobs.push(() => makeTextSprite(`11px ${pal.family}`, n.text, true, dpr));
    }
    for (const b of scene.badges ?? []) jobs.push(() => makeBadgeSprite(b.n, pal, dpr));
    const step = deadline => {
      for (let done = 0; jobs.length && (done < 2 || !deadline || deadline.timeRemaining() > 2); done++) {
        const sp = jobs.pop()();
        if (glSt) GL.atlasEntry(glSt, sp);
      }
      if (jobs.length) later(step);
    };
    later(step);
  }

  // ---- Dynamic buffer builders for WebGL2 ----
  function pushLine(st, buf, count, a0x, a0y, b0x, b0y, a1x, a1y, b1x, b1y, colL, alpha0, alpha1, hw, dashId, flags, p0, p1) {
    const need = (count + 1) * 18;
    if (need > buf.length) {
      const next = new Float32Array(Math.max(buf.length * 2, need));
      next.set(buf);
      st.lineArr = buf = next;
    }
    const o = count * 18;
    buf[o] = a0x; buf[o + 1] = a0y; buf[o + 2] = b0x; buf[o + 3] = b0y;
    buf[o + 4] = a1x; buf[o + 5] = a1y; buf[o + 6] = b1x; buf[o + 7] = b1y;
    buf[o + 8] = colL[0]; buf[o + 9] = colL[1]; buf[o + 10] = colL[2]; buf[o + 11] = alpha0;
    buf[o + 12] = alpha1; buf[o + 13] = hw; buf[o + 14] = dashId; buf[o + 15] = flags;
    buf[o + 16] = p0; buf[o + 17] = p1;
    return count + 1;
  }

  function pushDot(st, buf, count, x0, y0, x1, y1, r0, r1, a0, a1, colL, sid, hollow, front, pin, api, reach, big, mode) {
    const need = (count + 1) * 20;
    if (need > buf.length) {
      const next = new Float32Array(Math.max(buf.length * 2, need));
      next.set(buf);
      st.dotArr = buf = next;
    }
    const o = count * 20;
    buf[o] = x0; buf[o + 1] = y0; buf[o + 2] = x1; buf[o + 3] = y1;
    buf[o + 4] = r0; buf[o + 5] = r1; buf[o + 6] = a0; buf[o + 7] = a1;
    buf[o + 8] = colL[0]; buf[o + 9] = colL[1]; buf[o + 10] = colL[2]; buf[o + 11] = sid;
    buf[o + 12] = hollow; buf[o + 13] = front; buf[o + 14] = pin; buf[o + 15] = api;
    buf[o + 16] = reach; buf[o + 17] = big ? 1 : 0; buf[o + 18] = mode; buf[o + 19] = 0;
    return count + 1;
  }

  function pushSprite(st, count, sp, x0, y0, x1, y1, inkL, a0, a1) {
    const e = GL.atlasEntry(st, sp);
    if (!e) return count;
    let buf = st.sprArr;
    const need = (count + 1) * 16;
    if (need > buf.length) {
      const next = new Float32Array(Math.max(buf.length * 2, need));
      next.set(buf);
      st.sprArr = buf = next;
    }
    const o = count * 16;
    buf[o] = x0; buf[o + 1] = y0; buf[o + 2] = x1; buf[o + 3] = y1;
    buf[o + 4] = e.ax; buf[o + 5] = e.ay; buf[o + 6] = e.w; buf[o + 7] = e.h;
    buf[o + 8] = inkL[0]; buf[o + 9] = inkL[1]; buf[o + 10] = inkL[2]; buf[o + 11] = a0;
    buf[o + 12] = a1; buf[o + 13] = e.mode; buf[o + 14] = 0; buf[o + 15] = 0;
    return count + 1;
  }

  function pushRect(st, count, x0, y0, w0, h0, x1, y1, w1, h1, fillL, fillA, bdrL, bdrA, a0, a1, rad, flags) {
    let buf = st.rectArr;
    const need = (count + 1) * 20;
    if (need > buf.length) {
      const next = new Float32Array(Math.max(buf.length * 2, need));
      next.set(buf);
      st.rectArr = buf = next;
    }
    const o = count * 20;
    buf[o] = x0; buf[o + 1] = y0; buf[o + 2] = w0; buf[o + 3] = h0;
    buf[o + 4] = x1; buf[o + 5] = y1; buf[o + 6] = w1; buf[o + 7] = h1;
    buf[o + 8] = fillL[0]; buf[o + 9] = fillL[1]; buf[o + 10] = fillL[2]; buf[o + 11] = fillA;
    buf[o + 12] = bdrL[0]; buf[o + 13] = bdrL[1]; buf[o + 14] = bdrL[2]; buf[o + 15] = bdrA;
    buf[o + 16] = a0; buf[o + 17] = a1; buf[o + 18] = rad; buf[o + 19] = flags;
    return count + 1;
  }

  // ---- Large Chart WebGL2 Painter (Multi-Slice Linear-Light Analytic Motion Blur) ----
  function paintGL(canvas, scene, now, ov = null) {
    const began = performance.now();
    const st = GL.initCanvas(canvas);
    if (!st) {
      canvas._gl = false;
      return paint2D(canvas, scene, now, ov);
    }
    const prevCurve = activeCurve;
    if (ov) activeCurve = ov.curve ?? null;
    try {
    const gl = st.gl, dark = ov?.dark ?? night.matches, pal = ov?.dark !== undefined ? paletteFor(dark) : colours();
    const dpr = ov?.dpr ?? (devicePixelRatio || 1), n = dark ? 1 : 0, fontScale = ov?.labelScale ?? 1;
    const bgL = lin(pal.bg), textL = lin(pal.text), dimL = lin(pal.dim), gridL = lin(pal.grid), accL = lin(pal.accent), blackL = [0, 0, 0], frontL = dark ? lin('#fff') : textL;
    const a = scene.area, run = runs.get(scene) ?? (runs.set(scene, freshRun(scene)), runs.get(scene));
    GL.ensureSize(st, canvas.width, canvas.height);
    GL.checkAtlas(st);

    // Empty chart
    if (scene.empty) {
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.slice.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.clearColor(bgL[0], bgL[1], bgL[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const sp = makeTextSprite(`${(10.5 * fontScale).toFixed(2)}px ${pal.family}`, scene.empty, false, dpr);
      const x = Math.round((scene.w / 2 - sp.pad - sp.w / 2) * dpr), y = Math.round((scene.h / 2 - sp.up) * dpr);
      const sc = pushSprite(st, 0, sp, x, y, x, y, dimL, 1, 1);
      GL.flushSprites(st, st.sprArr, sc, bgL);
      GL.resolve(st, st.slice.tex, 1, bgL);
      return finish(scene, began, false);
    }

    // ---- Time & Shutter ----
    const dtProp = ov ? 1 : (run.propLast && timing.smooth ? Math.min(0.05, Math.max(0.001, (now - run.propLast) / 1000)) * timing.speed : 1);
    run.propLast = now;
    const propStep = ov ? (ov.settled ? 1 : clamp(ov.propStep ?? 1, 0, 1)) : (timing.smooth ? 1 - Math.exp(-W_PROP * dtProp) : 1);

    let busy = false;
    let tHead = 0, tTail = 0, moving = ov ? (!ov.settled && run.moving) : run.moving;
    const strength = timing.smooth ? timing.blur : 0;
    // Stabilized refresh period prevents shutter-length flicker on micro-jitter
    const shutterSec = ov ? Math.max(0, ov.shutterSec ?? 0) : (moving && strength > 0 ? (frameMs * strength * timing.speed) / 1000 : 0);

    if (ov) {
      if (moving) {
        tHead = Math.max(0, ov.tHead ?? 0);
        tTail = Math.max(0, ov.tTail ?? Math.max(0, tHead - shutterSec));
      }
    } else if (moving) {
      if (run.t0 === null) run.t0 = now - Math.min(frameMs * 0.5, 8);
      tHead = Math.max(0, (now - run.t0) / 1000 * timing.speed);
      tTail = Math.max(0, tHead - shutterSec);
      // Settle ONLY when the ENTIRE shutter tail has reached < 0.05px residual and all fades have finished!
      // On the exact settle frame, force moving=false & S=1 so the final frame on screen is 100% razor sharp!
      const minSettle = 0.28;
      if (tTail >= minSettle) {
        moving = run.moving = false;
        run.ghostDots.length = run.ghostEdges.length = run.ghostGridX.length = run.ghostGridY.length = 0;
        run.ghostTicks.length = run.ghostNotes.length = run.ghostBadges.length = 0;
        run.ghostTwin = null;
        run.edgeBorn.clear();
        for (const ds of run.dots.values()) { ds.sx = ds.sy = ds.sr = null; ds.born = false; }
        for (const gs of run.gridX.values()) { gs.sp = null; gs.born = false; }
        for (const gs of run.gridY.values()) { gs.sp = null; gs.born = false; }
        for (const ts of run.ticks.values()) { ts.sx = ts.sy = null; ts.born = false; }
        for (const ns of run.notes.values()) { ns.sx = ns.sy = ns.anchor = null; ns.born = false; }
        for (const bs of run.badges.values()) bs.born = false;
        if (run.twin) { run.twin.sx1 = run.twin.sy1 = run.twin.sx2 = run.twin.sy2 = null; run.twin.born = false; }
      } else {
        busy = true;
      }
    }
    run.last = now;

    // ---- Smooth Interactive Properties (hover, spotlight, pin dimming, frontier glow, preview curve) ----
    const { hot: ringed, lit: keeps } = state;
    const pinset = scene.pins, focus = !!pinset?.size, FOCUS = 0.4, SOFT = 0.55;
    const focusTarget = focus ? 1 : 0;
    if (Math.abs(run.focusAmt - focusTarget) > 0.004) {
      run.focusAmt += (focusTarget - run.focusAmt) * propStep;
      if (Math.abs(run.focusAmt - focusTarget) <= 0.004) run.focusAmt = focusTarget;
      else busy = true;
    }
    for (const m of scene.models) {
      const tgt = !keeps || keeps({ model: m }) ? 1 : 0.1;
      const cur = run.modelAlpha.get(m);
      if (cur === undefined) run.modelAlpha.set(m, tgt);
      else if (Math.abs(cur - tgt) > 0.004) {
        const next = cur + (tgt - cur) * propStep;
        run.modelAlpha.set(m, Math.abs(next - tgt) <= 0.004 ? tgt : next);
        if (Math.abs(next - tgt) > 0.004) busy = true;
      }
    }
    if (scene.preview) run.prevSpec = scene.preview;
    const prevTarget = scene.preview ? 1 : 0;
    if (Math.abs(run.prevAmt - prevTarget) > 0.004) {
      run.prevAmt += (prevTarget - run.prevAmt) * propStep;
      if (Math.abs(run.prevAmt - prevTarget) <= 0.004) { run.prevAmt = prevTarget; if (!scene.preview) run.prevSpec = null; }
      else busy = true;
    } else if (!scene.preview) run.prevSpec = null;

    for (const d of scene.dots) {
      let ds = run.dots.get(d.slug);
      let targetA = d.soft ? SOFT : 1;
      if (focus && !d.pinned) targetA = Math.min(targetA, d.front ? 0.6 : FOCUS);
      if (keeps && !keeps({ model: d.model })) targetA = 0.1;
      else {
        if (keeps) targetA = 1;
        if (ringed && scene.big) targetA = d.model === ringed ? 1 : Math.min(targetA, 0.6);
      }
      const targetFront = d.front ? 1 : 0, targetPin = (d.pinned || d.model === ringed) ? 1 : 0, targetEdge = d.edge ? 1 : 0;
      if (!ds) {
        ds = { sx: null, sy: null, sr: null, alpha: targetA, front: targetFront, pin: targetPin, edge: targetEdge, born: false };
        run.dots.set(d.slug, ds);
      } else {
        for (const [prop, tgt] of [['alpha', targetA], ['front', targetFront], ['pin', targetPin], ['edge', targetEdge]]) {
          if (Math.abs(ds[prop] - tgt) > 0.004) {
            ds[prop] += (tgt - ds[prop]) * propStep;
            if (Math.abs(ds[prop] - tgt) <= 0.004) ds[prop] = tgt;
            else busy = true;
          }
        }
      }
    }

    // ---- Choose Adaptive Temporal Slice Count ----
    // Settled or blur=0 -> 1 pass. Moving -> scale slices with BOTH shutter duration and peak pixel travel so
    // each slice moves <= ~5px (eliminating co-moving dot/line occlusion scallops even on giant 60Hz scale warps!).
    const spanSec = moving ? tHead - tTail : 0;
    let maxMove = 0;
    if (spanSec > 1e-4) {
      for (const d of scene.dots) {
        const ds = run.dots.get(d.slug);
        if (!ds || (!ds.sx && !ds.sy)) continue;
        const dx = spVal(d.x, ds.sx, tHead, W_POS) - spVal(d.x, ds.sx, tTail, W_POS);
        const dy = spVal(d.y, ds.sy, tHead, W_POS) - spVal(d.y, ds.sy, tTail, W_POS);
        const m = Math.hypot(dx, dy);
        if (m > maxMove) maxMove = m;
      }
    }
    const maxS = ov ? 24 : (st.rw * st.rh > 2.5e6 ? 12 : 18);
    const S = spanSec > 1e-4 ? clamp(Math.max(Math.ceil(spanSec / 0.0025), Math.ceil(maxMove / 5)), 4, maxS) : 1;

    // Pre-build clip rect in WebGL bottom-up device pixels
    scene.bleeds ??= scene.dots.some(d => d.edge && d.edge[0] > 0);
    const clipX = Math.max(0, Math.floor((a.l - 6) * dpr));
    const clipYTop = Math.max(0, Math.floor((a.t - 6) * dpr));
    const clipW = Math.min(st.rw - clipX, Math.ceil((scene.bleeds ? scene.w - a.l + 6 : a.w + 12) * dpr));
    const clipH = Math.min(st.rh - clipYTop, Math.ceil((a.h + 12) * dpr));
    const clipYGL = Math.max(0, st.rh - clipYTop - clipH);

    // Pre-register dash IDs & build edges once per frame
    const chainDash = dashIdOf([7, 4]), twinDash = dashIdOf([5, 4]), prevDash = dashIdOf([5, 3]);
    const sceneEdges = edgesOf(scene);
    const crisp = v => (Math.round(v * dpr - 0.5) + 0.5) / dpr;

    // Pre-evaluate every dot's (x, y, r, alpha) at all S + 1 slice endpoints ONCE per frame into a flat Float32Array
    // -> zero array allocations and zero repeated spVal/Math.exp calls inside the slice loop!
    const dots = scene.dots, nDots = dots.length;
    const needTraj = (S + 1) * nDots * 4;
    if (st.dotTraj.length < needTraj) st.dotTraj = new Float32Array(Math.max(st.dotTraj.length * 2, needTraj));
    const traj = st.dotTraj, tsBuf = st.tsBuf;
    for (let s = 0; s <= S; s++) tsBuf[s] = S > 1 ? tTail + spanSec * (s / S) : tHead;
    for (let i = 0; i < nDots; i++) {
      const d = dots[i];
      d._idx = i;
      const ds = run.dots.get(d.slug);
      if (!moving || !ds) {
        const al = ds ? ds.alpha : 1;
        for (let s = 0; s <= S; s++) {
          const o = (s * nDots + i) * 4;
          traj[o] = d.x; traj[o + 1] = d.y; traj[o + 2] = d.r; traj[o + 3] = al;
        }
      } else {
        for (let s = 0; s <= S; s++) {
          const t = tsBuf[s], o = (s * nDots + i) * 4;
          traj[o] = ds.sx ? spVal(d.x, ds.sx, t, W_POS) : d.x;
          traj[o + 1] = ds.sy ? spVal(d.y, ds.sy, t, W_POS) : d.y;
          traj[o + 2] = ds.born ? d.r * enterDotRAt(t) : (ds.sr ? spVal(d.r, ds.sr, t, W_PROP) : d.r);
          traj[o + 3] = ds.born ? ds.alpha * enterDotAt(t) : ds.alpha;
        }
      }
    }
    const dotOff = (slug, s) => {
      const d = scene.bySlug.get(slug);
      return d ? (s * nDots + d._idx) * 4 : -1;
    };
    const nodeX = (id, fallback, s) => {
      const slug = Array.isArray(id) ? id[0] : id;
      const o = dotOff(slug, s);
      return o >= 0 ? traj[o] : fallback[0];
    };
    const nodeY = (id, fallback, s) => {
      const slug = Array.isArray(id) ? id[1] : id;
      const o = dotOff(slug, s);
      return o >= 0 ? traj[o + 1] : fallback[1];
    };

    const tickFont = `${(10.5 * fontScale).toFixed(2)}px ${pal.family}`, noteFont = `${(11 * fontScale).toFixed(2)}px ${pal.family}`;
    const focusLineMul = 1 - run.focusAmt * (1 - (FOCUS + 0.15));
    const focusFrontMul = 1 - run.focusAmt * 0.4;
    const focusNoteMul = 1 - run.focusAmt * 0.4;
    const spotOf = model => run.modelAlpha.get(model) ?? 1;
    const keptLine = e => spotOf(e.model) * (!pinset?.has(e.idA) && !pinset?.has(e.idB) ? focusLineMul : 1);

    const pushWordSpr = (sc, font, text, halo, x0, y0, x1, y1, align, inkL, a0, a1, snap = false) => {
      if (a0 <= 0.002 && a1 <= 0.002) return sc;
      const sp = makeTextSprite(font, text, halo, dpr);
      const anchor = sp.pad + (align === 'left' ? 0 : align === 'right' ? sp.w : sp.w / 2);
      const px0 = snap ? Math.round((x0 - anchor) * dpr) : (x0 - anchor) * dpr;
      const py0 = snap ? Math.round((y0 - sp.up) * dpr) : (y0 - sp.up) * dpr;
      const px1 = snap ? px0 : (x1 - anchor) * dpr;
      const py1 = snap ? py0 : (y1 - sp.up) * dpr;
      return pushSprite(st, sc, sp, px0, py0, px1, py1, inkL, a0, a1);
    };

    // Clear accum buffer if multi-slice
    if (S > 1) {
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.accum.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    // ---- Render S Temporal Slices in Linear RGBA16F ----
    for (let sIdx = 0; sIdx < S; sIdx++) {
      const s0 = sIdx, s1 = S > 1 ? sIdx + 1 : 0;
      const t0s = tsBuf[s0], t1s = tsBuf[s1];

      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.slice.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.clearColor(bgL[0], bgL[1], bgL[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      // 1) Gridlines (exact 1-device-pixel width, snapped when stationary)
      let lc = 0;
      const lwGrid = 0.5 / dpr;
      for (const g of scene.gridX) {
        const gs = run.gridX.get(g.key);
        const x0 = moving && gs?.sp ? spVal(g.at, gs.sp, t0s, W_POS, 'axes') : crisp(g.at);
        const x1 = moving && gs?.sp ? spVal(g.at, gs.sp, t1s, W_POS, 'axes') : crisp(g.at);
        const a0 = moving && gs?.born ? enterLineAt(t0s) : 1, a1 = moving && gs?.born ? enterLineAt(t1s) : 1;
        if (a0 > 0.001 || a1 > 0.001) lc = pushLine(st, st.lineArr, lc, x0, a.t, x0, a.t + a.h, x1, a.t, x1, a.t + a.h, gridL, a0, a1, lwGrid, 0, 0, 0, 0);
      }
      for (const g of scene.gridY) {
        const gs = run.gridY.get(g.key);
        const y0 = moving && gs?.sp ? spVal(g.at, gs.sp, t0s, W_POS, 'axes') : crisp(g.at);
        const y1 = moving && gs?.sp ? spVal(g.at, gs.sp, t1s, W_POS, 'axes') : crisp(g.at);
        const a0 = moving && gs?.born ? enterLineAt(t0s) : 1, a1 = moving && gs?.born ? enterLineAt(t1s) : 1;
        if (a0 > 0.001 || a1 > 0.001) lc = pushLine(st, st.lineArr, lc, a.l, y0, a.l + a.w, y0, a.l, y1, a.l + a.w, y1, gridL, a0, a1, lwGrid, 0, 0, 0, 0);
      }
      if (moving) {
        for (const g of run.ghostGridX) {
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = g.a0 * leaveAt(dt0), a1 = g.a0 * leaveAt(dt1);
          if (a0 <= 0.001 && a1 <= 0.001) continue;
          const x0 = g.sp ? spVal(g.at, g.sp, dt0, W_POS, 'axes') : crisp(g.at), x1 = g.sp ? spVal(g.at, g.sp, dt1, W_POS, 'axes') : crisp(g.at);
          lc = pushLine(st, st.lineArr, lc, x0, a.t, x0, a.t + a.h, x1, a.t, x1, a.t + a.h, gridL, a0, a1, lwGrid, 0, 0, 0, 0);
        }
        for (const g of run.ghostGridY) {
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = g.a0 * leaveAt(dt0), a1 = g.a0 * leaveAt(dt1);
          if (a0 <= 0.001 && a1 <= 0.001) continue;
          const y0 = g.sp ? spVal(g.at, g.sp, dt0, W_POS, 'axes') : crisp(g.at), y1 = g.sp ? spVal(g.at, g.sp, dt1, W_POS, 'axes') : crisp(g.at);
          lc = pushLine(st, st.lineArr, lc, a.l, y0, a.l + a.w, y0, a.l, y1, a.l + a.w, y1, gridL, a0, a1, lwGrid, 0, 0, 0, 0);
        }
      }
      GL.flushLines(st, st.lineArr, lc, dpr);

      // 2) Ticks (1 instanced atlas draw call!)
      let sc = 0;
      for (const tk of scene.ticks) {
        const ts = run.ticks.get(tk.key);
        const x0 = moving && ts?.sx ? spVal(tk.x, ts.sx, t0s, W_POS, 'axes') : tk.x;
        const y0 = moving && ts?.sy ? spVal(tk.y, ts.sy, t0s, W_POS, 'axes') : tk.y;
        const x1 = moving && ts?.sx ? spVal(tk.x, ts.sx, t1s, W_POS, 'axes') : tk.x;
        const y1 = moving && ts?.sy ? spVal(tk.y, ts.sy, t1s, W_POS, 'axes') : tk.y;
        const a0 = moving && ts?.born ? enterLineAt(t0s) : 1, a1 = moving && ts?.born ? enterLineAt(t1s) : 1;
        sc = pushWordSpr(sc, tickFont, tk.text, false, x0, y0, x1, y1, tk.align, dimL, a0, a1, !moving || (!ts?.sx && !ts?.sy));
      }
      if (moving) {
        for (const g of run.ghostTicks) {
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = g.a0 * leaveAt(dt0), a1 = g.a0 * leaveAt(dt1);
          if (a0 <= 0.002 && a1 <= 0.002) continue;
          const x0 = g.sx ? spVal(g.x, g.sx, dt0, W_POS, 'axes') : g.x, y0 = g.sy ? spVal(g.y, g.sy, dt0, W_POS, 'axes') : g.y;
          const x1 = g.sx ? spVal(g.x, g.sx, dt1, W_POS, 'axes') : g.x, y1 = g.sy ? spVal(g.y, g.sy, dt1, W_POS, 'axes') : g.y;
          sc = pushWordSpr(sc, tickFont, g.text, false, x0, y0, x1, y1, g.align, dimL, a0, a1, !g.sx && !g.sy);
        }
      }
      GL.flushSprites(st, st.sprArr, sc, bgL);

      // ---- Clip to plot area for lines, frontier, preview, dots, chains ----
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(clipX, clipYGL, clipW, clipH);

      // 3) Twin equality diagonal + effort lines + frontier spine
      lc = 0; sc = 0;
      if (scene.twin) {
        const t = scene.twin, rt = run.twin;
        const x1a = moving && rt?.sx1 ? spVal(t.x1, rt.sx1, t0s, W_POS) : t.x1;
        const y1a = moving && rt?.sy1 ? spVal(t.y1, rt.sy1, t0s, W_POS) : t.y1;
        const x2a = moving && rt?.sx2 ? spVal(t.x2, rt.sx2, t0s, W_POS) : t.x2;
        const y2a = moving && rt?.sy2 ? spVal(t.y2, rt.sy2, t0s, W_POS) : t.y2;
        const x1b = moving && rt?.sx1 ? spVal(t.x1, rt.sx1, t1s, W_POS) : t.x1;
        const y1b = moving && rt?.sy1 ? spVal(t.y1, rt.sy1, t1s, W_POS) : t.y1;
        const x2b = moving && rt?.sx2 ? spVal(t.x2, rt.sx2, t1s, W_POS) : t.x2;
        const y2b = moving && rt?.sy2 ? spVal(t.y2, rt.sy2, t1s, W_POS) : t.y2;
        const a0 = 0.3 * (moving && rt?.born ? enterLineAt(t0s) : 1), a1 = 0.3 * (moving && rt?.born ? enterLineAt(t1s) : 1);
        lc = pushLine(st, st.lineArr, lc, x1a, y1a, x2a, y2a, x1b, y1b, x2b, y2b, textL, a0, a1, 0.5, twinDash, 3, 0, 0);
        if (t.text) sc = pushWordSpr(sc, tickFont, t.text, false, x1a + 10, y1a - 2, x1b + 10, y1b - 2, 'left', dimL, a0 / 0.3, a1 / 0.3);
      }
      if (moving && run.ghostTwin) {
        const g = run.ghostTwin, dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
        const a0 = leaveAt(dt0), a1 = leaveAt(dt1);
        if (a0 > 0.002 || a1 > 0.002) {
          lc = pushLine(st, st.lineArr, lc, g.x1, g.y1, g.x2, g.y2, g.x1, g.y1, g.x2, g.y2, textL, 0.3 * a0, 0.3 * a1, 0.5, twinDash, 3, 0, 0);
          if (g.text) sc = pushWordSpr(sc, tickFont, g.text, false, g.x1 + 10, g.y1 - 2, g.x1 + 10, g.y1 - 2, 'left', dimL, a0, a1);
        }
      }

      // Frontier spine (edge-matched, reading pre-evaluated dotTraj!)
      {
        const fAlpha = 0.3 * focusFrontMul, fW = 0.95;
        if (scene.front && scene.frontIds) {
          for (let i = 1; i < scene.frontIds.length; i++) {
            const idA = scene.frontIds[i - 1], idB = scene.frontIds[i], k = `F|${idA}|${idB}`;
            const pA = scene.front[i - 1], pB = scene.front[i];
            const ax0 = nodeX(idA, pA, s0), ay0 = nodeY(idA, pA, s0), bx0 = nodeX(idB, pB, s0), by0 = nodeY(idB, pB, s0);
            const ax1 = nodeX(idA, pA, s1), ay1 = nodeY(idA, pA, s1), bx1 = nodeX(idB, pB, s1), by1 = nodeY(idB, pB, s1);
            const born = moving && run.edgeBorn.has(k);
            const a0 = fAlpha * (born ? enterLineAt(t0s) : 1), a1 = fAlpha * (born ? enterLineAt(t1s) : 1);
            if (a0 > 0.001 || a1 > 0.001) {
              lc = pushLine(st, st.lineArr, lc, ax0, ay0, bx0, by0, ax1, ay1, bx1, by1, frontL, a0, a1, fW, 0, i > 1 ? 7 : 3, 0, 0);
            }
          }
        }
        if (moving) {
          for (const g of run.ghostEdges) {
            if (g.kind !== 'front') continue;
            const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
            const lv0 = leaveAt(dt0), lv1 = leaveAt(dt1);
            if (lv0 <= 0.001 && lv1 <= 0.001) continue;
            const ax0 = nodeX(g.idA, g.pA, s0), ay0 = nodeY(g.idA, g.pA, s0), bx0 = nodeX(g.idB, g.pB, s0), by0 = nodeY(g.idB, g.pB, s0);
            const ax1 = nodeX(g.idA, g.pA, s1), ay1 = nodeY(g.idA, g.pA, s1), bx1 = nodeX(g.idB, g.pB, s1), by1 = nodeY(g.idB, g.pB, s1);
            lc = pushLine(st, st.lineArr, lc, ax0, ay0, bx0, by0, ax1, ay1, bx1, by1, frontL, fAlpha * lv0, fAlpha * lv1, fW, 0, 3, 0, 0);
          }
        }
      }

      // Effort lines (non-chain) with continuous dash phase along each polyline
      for (const line of scene.lines) {
        if (line.chain) continue;
        const dId = dashIdOf(dashOf(line.dash));
        const colL = lin(line.c[n]);
        const hw = (line.family ? 1.7 : 1.4) * 0.5;
        let ph0 = 0, ph1 = 0;
        for (let i = 1; i < line.ids.length; i++) {
          const idA = line.ids[i - 1], idB = line.ids[i], k = `L|${line.model}|${idA}|${idB}`;
          const pA = line.pts[i - 1], pB = line.pts[i];
          const ax0 = nodeX(idA, pA, s0), ay0 = nodeY(idA, pA, s0), bx0 = nodeX(idB, pB, s0), by0 = nodeY(idB, pB, s0);
          const ax1 = nodeX(idA, pA, s1), ay1 = nodeY(idA, pA, s1), bx1 = nodeX(idB, pB, s1), by1 = nodeY(idB, pB, s1);
          const base = (line.family ? 0.9 : 0.75) * spotOf(line.model) * (!pinset?.has(idA) && !pinset?.has(idB) ? focusLineMul : 1);
          const born = moving && run.edgeBorn.has(k);
          const a0 = base * (born ? enterLineAt(t0s) : 1), a1 = base * (born ? enterLineAt(t1s) : 1);
          if (a0 > 0.002 || a1 > 0.002) {
            lc = pushLine(st, st.lineArr, lc, ax0, ay0, bx0, by0, ax1, ay1, bx1, by1, colL, a0, a1, hw, dId, i > 1 ? 7 : 3, ph0, ph1);
          }
          ph0 += Math.hypot(bx0 - ax0, by0 - ay0);
          ph1 += Math.hypot(bx1 - ax1, by1 - ay1);
        }
      }
      if (moving) {
        for (const g of run.ghostEdges) {
          if (g.kind !== 'line') continue;
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const lv0 = leaveAt(dt0), lv1 = leaveAt(dt1);
          if (lv0 <= 0.002 && lv1 <= 0.002) continue;
          const ax0 = nodeX(g.idA, g.pA, s0), ay0 = nodeY(g.idA, g.pA, s0), bx0 = nodeX(g.idB, g.pB, s0), by0 = nodeY(g.idB, g.pB, s0);
          const ax1 = nodeX(g.idA, g.pA, s1), ay1 = nodeY(g.idA, g.pA, s1), bx1 = nodeX(g.idB, g.pB, s1), by1 = nodeY(g.idB, g.pB, s1);
          const base = (g.family ? 0.9 : 0.75) * keptLine(g);
          lc = pushLine(st, st.lineArr, lc, ax0, ay0, bx0, by0, ax1, ay1, bx1, by1, lin(g.c[n]), base * lv0, base * lv1, (g.family ? 1.7 : 1.4) * 0.5, dashIdOf(dashOf(g.dash)), 3, 0, 0);
        }
      }

      // Smoothly faded hover effort preview curve (under dots)
      const view = run.prevSpec, viewA = run.prevAmt;
      if (view && viewA > 0.002) {
        const vc = lin(view.c[n]);
        let ph = 0;
        for (let i = 1; i < view.pts.length; i++) {
          const [x1, y1] = view.pts[i - 1], [x2, y2] = view.pts[i];
          lc = pushLine(st, st.lineArr, lc, x1, y1, x2, y2, x1, y1, x2, y2, vc, viewA, viewA, 0.75, prevDash, 3, ph, ph);
          ph += Math.hypot(x2 - x1, y2 - y1);
        }
      }
      GL.flushLines(st, st.lineArr, lc, dpr);
      if (sc) GL.flushSprites(st, st.sprArr, sc, bgL);

      // Preview effort markers (hollow dots under main dots)
      if (view && viewA > 0.002) {
        let pdc = 0;
        const vc = lin(view.c[n]), sid = SHAPE_ID[view.shape] ?? 0;
        for (const [vx, vy] of view.pts) pdc = pushDot(st, st.dotArr, pdc, vx, vy, vx, vy, 3.6, 3.6, viewA, viewA, vc, sid, 1, 0, 0, 0, 1.2, true, 0);
        GL.flushDots(st, st.dotArr, pdc, dpr, bgL, textL);
      }

      // Helper to push an outlier arrow (3 analytic line segments!)
      const pushArrow = (arrCount, d, x0, y0, r0, a0, x1, y1, r1, a1, colL) => {
        if (!d.edge || (a0 <= 0.002 && a1 <= 0.002)) return arrCount;
        const [ex, ey, len] = d.edge, norm = Math.hypot(ex, ey) || 1, ux = ex / norm, uy = ey / norm;
        const from0 = r0 + Chart.ARROW.gap, tip0 = from0 + len;
        const from1 = r1 + Chart.ARROW.gap, tip1 = from1 + len;
        const tx0 = x0 + ux * tip0, ty0 = y0 + uy * tip0, tx1 = x1 + ux * tip1, ty1 = y1 + uy * tip1;
        const head = 4.6, turn = 0.55, back = Math.atan2(uy, ux) + Math.PI;
        arrCount = pushLine(st, st.lineArr, arrCount, x0 + ux * from0, y0 + uy * from0, tx0, ty0, x1 + ux * from1, y1 + uy * from1, tx1, ty1, colL, a0, a1, 0.75, 0, 3, 0, 0);
        for (const s of [-1, 1]) {
          const hx = head * Math.cos(back + s * turn), hy = head * Math.sin(back + s * turn);
          arrCount = pushLine(st, st.lineArr, arrCount, tx0 + hx, ty0 + hy, tx0, ty0, tx1 + hx, ty1 + hy, tx1, ty1, colL, a0, a1, 0.75, 0, 3, 0, 0);
        }
        return arrCount;
      };

      // Helper to push the pinned comparison chain (shadow + casing + dashed accent + arrowheads, ALL motion-blurred!)
      const flushChainLayer = () => {
        let cl = 0;
        const addChainLink = (a0, c0, b0, a1, c1, b1, sh0, sh1) => {
          const sMul = dark ? 1.6 : 1;
          // 1) Shadow strokes (3 stacked soft strokes, analytically blurred!)
          for (const [w, ink, ox, oy] of [[10, 0.07, 1.5, 3.5], [7, 0.12, 1.2, 2.8], [5.5, 0.2, 1, 2]]) {
            const k0 = ink * sMul * sh0, k1 = ink * sMul * sh1;
            cl = pushLine(st, st.lineArr, cl, a0[0] + ox, a0[1] + oy, c0[0] + ox, c0[1] + oy, a1[0] + ox, a1[1] + oy, c1[0] + ox, c1[1] + oy, blackL, k0, k1, w * 0.5, 0, 3, 0, 0);
            cl = pushLine(st, st.lineArr, cl, c0[0] + ox, c0[1] + oy, b0[0] + ox, b0[1] + oy, c1[0] + ox, c1[1] + oy, b1[0] + ox, b1[1] + oy, blackL, k0, k1, w * 0.5, 0, 7, 0, 0);
          }
          // 2) Background casing (lifts chain cleanly off lines it crosses)
          cl = pushLine(st, st.lineArr, cl, a0[0], a0[1], c0[0], c0[1], a1[0], a1[1], c1[0], c1[1], bgL, 0.9 * sh0, 0.9 * sh1, 2.75, 0, 3, 0, 0);
          cl = pushLine(st, st.lineArr, cl, c0[0], c0[1], b0[0], b0[1], c1[0], c1[1], b1[0], b1[1], bgL, 0.9 * sh0, 0.9 * sh1, 2.75, 0, 7, 0, 0);
          // 3) Accent dashed legs
          const l0x = Math.hypot(c0[0] - a0[0], c0[1] - a0[1]), l1x = Math.hypot(c1[0] - a1[0], c1[1] - a1[1]);
          cl = pushLine(st, st.lineArr, cl, a0[0], a0[1], c0[0], c0[1], a1[0], a1[1], c1[0], c1[1], accL, sh0, sh1, 1, chainDash, 3, 0, 0);
          cl = pushLine(st, st.lineArr, cl, c0[0], c0[1], b0[0], b0[1], c1[0], c1[1], b1[0], b1[1], accL, sh0, sh1, 1, chainDash, 3, l0x, l1x);
          // 4) Open arrowheads at end of each leg (analytically blurred!)
          const addHead = (p0, q0, p1, q1, inset) => {
            const dx0 = q0[0] - p0[0], dy0 = q0[1] - p0[1], len0 = Math.hypot(dx0, dy0);
            const dx1 = q1[0] - p1[0], dy1 = q1[1] - p1[1], len1 = Math.hypot(dx1, dy1);
            if (len0 < 26 + inset || len1 < 26 + inset) return;
            const ux0 = dx0 / len0, uy0 = dy0 / len0, tx0 = q0[0] - ux0 * inset, ty0 = q0[1] - uy0 * inset, bk0 = Math.atan2(uy0, ux0) + Math.PI;
            const ux1 = dx1 / len1, uy1 = dy1 / len1, tx1 = q1[0] - ux1 * inset, ty1 = q1[1] - uy1 * inset, bk1 = Math.atan2(uy1, ux1) + Math.PI;
            for (const sg of [-1, 1]) {
              cl = pushLine(st, st.lineArr, cl,
                tx0 + 6 * Math.cos(bk0 + sg * 0.5), ty0 + 6 * Math.sin(bk0 + sg * 0.5), tx0, ty0,
                tx1 + 6 * Math.cos(bk1 + sg * 0.5), ty1 + 6 * Math.sin(bk1 + sg * 0.5), tx1, ty1,
                accL, sh0, sh1, 1, 0, 3, 0, 0);
            }
          };
          addHead(a0, c0, a1, c1, 0);
          addHead(c0, b0, c1, b1, 10);
        };
        for (const [k, e] of sceneEdges) {
          if (e.kind !== 'chain') continue;
          const born = moving && run.edgeBorn.has(k);
          const sh0 = born ? enterLineAt(t0s) : 1, sh1 = born ? enterLineAt(t1s) : 1;
          if (sh0 <= 0.002 && sh1 <= 0.002) continue;
          addChainLink(
            [nodeX(e.idA, e.pA, s0), nodeY(e.idA, e.pA, s0)], [nodeX(e.corner, e.pC, s0), nodeY(e.corner, e.pC, s0)], [nodeX(e.idB, e.pB, s0), nodeY(e.idB, e.pB, s0)],
            [nodeX(e.idA, e.pA, s1), nodeY(e.idA, e.pA, s1)], [nodeX(e.corner, e.pC, s1), nodeY(e.corner, e.pC, s1)], [nodeX(e.idB, e.pB, s1), nodeY(e.idB, e.pB, s1)],
            sh0, sh1
          );
        }
        if (moving) {
          for (const g of run.ghostEdges) {
            if (g.kind !== 'chain') continue;
            const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
            const lv0 = leaveAt(dt0), lv1 = leaveAt(dt1);
            if (lv0 <= 0.002 && lv1 <= 0.002) continue;
            addChainLink(
              [nodeX(g.idA, g.pA, s0), nodeY(g.idA, g.pA, s0)], [nodeX(g.corner, g.pC, s0), nodeY(g.corner, g.pC, s0)], [nodeX(g.idB, g.pB, s0), nodeY(g.idB, g.pB, s0)],
              [nodeX(g.idA, g.pA, s1), nodeY(g.idA, g.pA, s1)], [nodeX(g.corner, g.pC, s1), nodeY(g.corner, g.pC, s1)], [nodeX(g.idB, g.pB, s1), nodeY(g.idB, g.pB, s1)],
              lv0, lv1
            );
          }
        }
        GL.flushLines(st, st.lineArr, cl, dpr);
      };

      // 4) Unpinned dots (including dying ghost dots), then Chain layer, then Pinned dots + shadows!
      let dc = 0, ac = 0, chained = false;
      const flushDotBatch = () => {
        if (dc) { GL.flushDots(st, st.dotArr, dc, dpr, bgL, textL); dc = 0; }
        if (ac) { GL.flushLines(st, st.lineArr, ac, dpr); ac = 0; }
      };

      // Ghost exiting dots (drawn under surviving dots, contracting softly while fading out)
      if (moving && run.ghostDots.length) {
        for (const g of run.ghostDots) {
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const lv0 = leaveAt(dt0), lv1 = leaveAt(dt1);
          if (lv0 <= 0.002 && lv1 <= 0.002) continue;
          const x0 = g.sx ? spVal(g.x, g.sx, dt0, W_POS) : g.x, y0 = g.sy ? spVal(g.y, g.sy, dt0, W_POS) : g.y;
          const x1 = g.sx ? spVal(g.x, g.sx, dt1, W_POS) : g.x, y1 = g.sy ? spVal(g.y, g.sy, dt1, W_POS) : g.y;
          const r0 = g.r * (0.55 + 0.45 * lv0), r1 = g.r * (0.55 + 0.45 * lv1);
          const colL = lin(g.c[n]);
          dc = pushDot(st, st.dotArr, dc, x0, y0, x1, y1, r0, r1, g.alpha * lv0, g.alpha * lv1, colL, SHAPE_ID[g.shape] ?? 0, g.hollow ? 1 : 0, 0, 0, g.api ? 1 : 0, g.reach ?? 1, true, 0);
          if (g.edge) ac = pushArrow(ac, g, x0, y0, r0, g.alpha * lv0, x1, y1, r1, g.alpha * lv1, colL);
        }
      }

      const base0 = s0 * nDots * 4, base1 = s1 * nDots * 4;
      for (let i = 0; i < nDots; i++) {
        const d = dots[i];
        if (d.pinned && !chained) {
          flushDotBatch();
          flushChainLayer();
          chained = true;
        }
        const o0 = base0 + i * 4, o1 = base1 + i * 4;
        const x0 = traj[o0], y0 = traj[o0 + 1], r0 = traj[o0 + 2], a0 = traj[o0 + 3];
        const x1 = traj[o1], y1 = traj[o1 + 1], r1 = traj[o1 + 2], a1 = traj[o1 + 3];
        if (a0 <= 0.002 && a1 <= 0.002) continue;
        if (Math.max(x0, x1) < a.l - 22 || Math.min(x0, x1) > a.l + a.w + 22 || Math.max(y0, y1) < a.t - 22 || Math.min(y0, y1) > a.t + a.h + 22) continue;
        const ds = run.dots.get(d.slug);
        const colL = lin(d.c[n]);
        if (d.pinned) {
          const shA = dark ? 0.9 : 0.6;
          dc = pushDot(st, st.dotArr, dc, x0 + 0.8, y0 + 3, x1 + 0.8, y1 + 3, r0, r1, a0 * shA, a1 * shA, blackL, 0, 0, 0, 0, 0, 1, true, 1);
        }
        if (d.local) {
          dc = pushDot(st, st.dotArr, dc, x0, y0, x1, y1, r0 + 2.3, r1 + 2.3, a0 * 0.95, a1 * 0.95, accL, 0, 1, 0, 0, 0, 1, true, 0);
        }
        dc = pushDot(st, st.dotArr, dc, x0, y0, x1, y1, r0, r1, a0, a1, colL, SHAPE_ID[d.shape] ?? 0, d.hollow ? 1 : 0, ds.front, ds.pin, d.api ? 1 : 0, d.reach ?? 1, true, 0);
        if (d.edge && ds.edge > 0.002) ac = pushArrow(ac, d, x0, y0, r0, a0 * ds.edge, x1, y1, r1, a1 * ds.edge, colL);
      }
      flushDotBatch();
      if (!chained) flushChainLayer();

      // ---- Unclip for Leaders, Labels, Pill Tags, Preview Tiers, and Badges ----
      gl.disable(gl.SCISSOR_TEST);

      const noteDim = 1 - 0.8 * viewA; // smoothly dims chart labels to 0.2 as hover preview fades in!
      const evalNoteX = (nObj, ns, s, t) => {
        if (!moving || !ns) return nObj.x;
        if (ns.anchor) {
          const d = scene.bySlug.get(ns.anchor);
          if (d) return traj[(s * nDots + d._idx) * 4] + (nObj.x - d.x);
        }
        return ns.sx ? spVal(nObj.x, ns.sx, t, W_POS) : nObj.x;
      };
      const evalNoteY = (nObj, ns, s, t) => {
        if (!moving || !ns) return nObj.y;
        if (ns.anchor) {
          const d = scene.bySlug.get(ns.anchor);
          if (d) return traj[(s * nDots + d._idx) * 4 + 1] + (nObj.y - d.y);
        }
        return ns.sy ? spVal(nObj.y, ns.sy, t, W_POS) : nObj.y;
      };

      // 5) Leader lines
      lc = 0;
      for (const note of scene.notes) {
        if (!note.lead) continue;
        const ns = run.notes.get(noteKeyOf(note));
        const o0 = dotOff(note.slug, s0), o1 = dotOff(note.slug, s1);
        const nx0 = evalNoteX(note, ns, s0, t0s), ny0 = evalNoteY(note, ns, s0, t0s);
        const nx1 = evalNoteX(note, ns, s1, t1s), ny1 = evalNoteY(note, ns, s1, t1s);
        const offX = note.lead.x2 - note.x, offY = note.lead.y2 - note.y;
        const x1a = o0 >= 0 ? traj[o0] : note.lead.x1, y1a = o0 >= 0 ? traj[o0 + 1] : note.lead.y1;
        const x1b = o1 >= 0 ? traj[o1] : note.lead.x1, y1b = o1 >= 0 ? traj[o1 + 1] : note.lead.y1;
        const dm = scene.bySlug.get(note.slug);
        const spot = dm ? spotOf(dm.model) : 1;
        const base = 0.55 * noteDim * spot * (note.soft ? 0.7 : 1) * (note.back ? focusNoteMul : 1);
        const a0 = base * (moving && ns?.born ? enterLabelAt(t0s) : 1), a1 = base * (moving && ns?.born ? enterLabelAt(t1s) : 1);
        if (a0 > 0.002 || a1 > 0.002) {
          lc = pushLine(st, st.lineArr, lc, x1a, y1a, nx0 + offX, ny0 + offY, x1b, y1b, nx1 + offX, ny1 + offY, lin(note.lead.c[n]), a0, a1, 0.5, 0, 3, 0, 0);
        }
      }
      if (moving) {
        for (const g of run.ghostNotes) {
          if (!g.lead) continue;
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = 0.55 * noteDim * g.a0 * leaveAt(dt0), a1 = 0.55 * noteDim * g.a0 * leaveAt(dt1);
          if (a0 <= 0.002 && a1 <= 0.002) continue;
          const o0 = g.anchor ? dotOff(g.anchor, s0) : -1, o1 = g.anchor ? dotOff(g.anchor, s1) : -1;
          const nx0 = o0 >= 0 ? traj[o0] + g.dx : (g.sx ? spVal(g.x, g.sx, dt0, W_POS) : g.x);
          const ny0 = o0 >= 0 ? traj[o0 + 1] + g.dy : (g.sy ? spVal(g.y, g.sy, dt0, W_POS) : g.y);
          const nx1 = o1 >= 0 ? traj[o1] + g.dx : (g.sx ? spVal(g.x, g.sx, dt1, W_POS) : g.x);
          const ny1 = o1 >= 0 ? traj[o1 + 1] + g.dy : (g.sy ? spVal(g.y, g.sy, dt1, W_POS) : g.y);
          const x1a = o0 >= 0 ? traj[o0] : g.lead.x1, y1a = o0 >= 0 ? traj[o0 + 1] : g.lead.y1;
          const x1b = o1 >= 0 ? traj[o1] : g.lead.x1, y1b = o1 >= 0 ? traj[o1 + 1] : g.lead.y1;
          lc = pushLine(st, st.lineArr, lc, x1a, y1a, nx0 + g.lead.offX, ny0 + g.lead.offY, x1b, y1b, nx1 + g.lead.offX, ny1 + g.lead.offY, lin(g.lead.c[n]), a0, a1, 0.5, 0, 3, 0, 0);
        }
      }
      GL.flushLines(st, st.lineArr, lc, dpr);

      // 6) Notes (regular labels, then delta pill tags, then numbered pin badges — each in 1 instanced atlas draw call!)
      sc = 0;
      if (moving) {
        for (const g of run.ghostNotes) {
          if (g.delta) continue;
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = noteDim * g.a0 * leaveAt(dt0), a1 = noteDim * g.a0 * leaveAt(dt1);
          if (a0 <= 0.002 && a1 <= 0.002) continue;
          const o0 = g.anchor ? dotOff(g.anchor, s0) : -1, o1 = g.anchor ? dotOff(g.anchor, s1) : -1;
          const x0 = o0 >= 0 ? traj[o0] + g.dx : (g.sx ? spVal(g.x, g.sx, dt0, W_POS) : g.x);
          const y0 = o0 >= 0 ? traj[o0 + 1] + g.dy : (g.sy ? spVal(g.y, g.sy, dt0, W_POS) : g.y);
          const x1 = o1 >= 0 ? traj[o1] + g.dx : (g.sx ? spVal(g.x, g.sx, dt1, W_POS) : g.x);
          const y1 = o1 >= 0 ? traj[o1 + 1] + g.dy : (g.sy ? spVal(g.y, g.sy, dt1, W_POS) : g.y);
          sc = pushWordSpr(sc, noteFont, g.text, true, x0, y0, x1, y1, g.align, lin(g.ink[n]), a0, a1, !g.anchor && !g.sx && !g.sy);
        }
      }
      for (const note of scene.notes) {
        if (note.delta) continue;
        const ns = run.notes.get(noteKeyOf(note));
        const x0 = evalNoteX(note, ns, s0, t0s), y0 = evalNoteY(note, ns, s0, t0s);
        const x1 = evalNoteX(note, ns, s1, t1s), y1 = evalNoteY(note, ns, s1, t1s);
        const dm = scene.bySlug.get(note.slug);
        const spot = dm ? spotOf(dm.model) : 1;
        const base = noteDim * spot * (note.soft ? 0.7 : 1) * (note.back ? focusNoteMul : 1);
        const a0 = base * (moving && ns?.born ? enterLabelAt(t0s) : 1);
        const a1 = base * (moving && ns?.born ? enterLabelAt(t1s) : 1);
        if (a0 <= 0.002 && a1 <= 0.002) continue;
        sc = pushWordSpr(sc, noteFont, note.text, true, x0, y0, x1, y1, note.align, lin(note.ink[n]), a0, a1, !moving || (!ns?.anchor && !ns?.sx && !ns?.sy));
      }
      if (view?.tiers?.length && viewA > 0.002) {
        for (const t of view.tiers) sc = pushWordSpr(sc, noteFont, t.text, true, t.x, t.y, t.x, t.y, 'left', textL, viewA, viewA, true);
      }
      // Delta pill tags (pushed after regular labels so they draw cleanly on top in the same instanced call!)
      const pushTag = (count, text, step, x0, y0, x1, y1, a0, a1, snap = false) => {
        if (a0 <= 0.002 && a1 <= 0.002) return count;
        const sp = makeTagSprite(text, step, pal, dark, dpr);
        const px0 = snap ? Math.round((x0 - sp.cx) * dpr) : (x0 - sp.cx) * dpr;
        const py0 = snap ? Math.round((y0 - sp.by) * dpr) : (y0 - sp.by) * dpr;
        const px1 = snap ? px0 : (x1 - sp.cx) * dpr;
        const py1 = snap ? py0 : (y1 - sp.by) * dpr;
        return pushSprite(st, count, sp, px0, py0, px1, py1, textL, a0, a1);
      };
      if (moving) {
        for (const g of run.ghostNotes) {
          if (!g.delta) continue;
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = noteDim * g.a0 * leaveAt(dt0), a1 = noteDim * g.a0 * leaveAt(dt1);
          if (a0 <= 0.002 && a1 <= 0.002) continue;
          const x0 = g.sx ? spVal(g.x, g.sx, dt0, W_POS) : g.x, y0 = g.sy ? spVal(g.y, g.sy, dt0, W_POS) : g.y;
          const x1 = g.sx ? spVal(g.x, g.sx, dt1, W_POS) : g.x, y1 = g.sy ? spVal(g.y, g.sy, dt1, W_POS) : g.y;
          sc = pushTag(sc, g.text, g.step, x0, y0, x1, y1, a0, a1, !g.sx && !g.sy);
        }
      }
      for (const note of scene.notes) {
        if (!note.delta) continue;
        const ns = run.notes.get(noteKeyOf(note));
        const x0 = evalNoteX(note, ns, s0, t0s), y0 = evalNoteY(note, ns, s0, t0s);
        const x1 = evalNoteX(note, ns, s1, t1s), y1 = evalNoteY(note, ns, s1, t1s);
        const base = noteDim * (note.soft ? 0.7 : 1) * (note.back ? focusNoteMul : 1);
        const a0 = base * (moving && ns?.born ? enterLabelAt(t0s) : 1);
        const a1 = base * (moving && ns?.born ? enterLabelAt(t1s) : 1);
        if (a0 <= 0.002 && a1 <= 0.002) continue;
        sc = pushTag(sc, note.text, note.step, x0, y0, x1, y1, a0, a1, !moving || (!ns?.anchor && !ns?.sx && !ns?.sy));
      }
      // Numbered pin badges (pushed last so they sit on top of everything, all in the same 1 instanced draw call!)
      const pushBadge = (count, num, x0, y0, x1, y1, a0, a1, snap = false) => {
        if (a0 <= 0.002 && a1 <= 0.002) return count;
        const sp = makeBadgeSprite(num, pal, dpr);
        const px0 = snap ? Math.round((x0 - sp.cx) * dpr) : (x0 - sp.cx) * dpr;
        const py0 = snap ? Math.round((y0 - sp.by) * dpr) : (y0 - sp.by) * dpr;
        const px1 = snap ? px0 : (x1 - sp.cx) * dpr;
        const py1 = snap ? py0 : (y1 - sp.by) * dpr;
        return pushSprite(st, count, sp, px0, py0, px1, py1, textL, a0, a1);
      };
      if (moving) {
        for (const g of run.ghostBadges) {
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = g.a0 * leaveAt(dt0), a1 = g.a0 * leaveAt(dt1);
          if (a0 <= 0.002 && a1 <= 0.002) continue;
          const o0 = dotOff(g.slug, s0), o1 = dotOff(g.slug, s1);
          const x0 = o0 >= 0 ? traj[o0] : g.x, y0 = o0 >= 0 ? traj[o0 + 1] : g.y, r0 = o0 >= 0 ? traj[o0 + 2] : g.r;
          const x1 = o1 >= 0 ? traj[o1] : g.x, y1 = o1 >= 0 ? traj[o1 + 1] : g.y, r1 = o1 >= 0 ? traj[o1 + 2] : g.r;
          const k0 = r0 * 0.75 + 5.5, k1 = r1 * 0.75 + 5.5;
          sc = pushBadge(sc, g.n, x0 - k0, y0 - k0, x1 - k1, y1 - k1, a0, a1, false);
        }
      }
      for (const b of scene.badges ?? []) {
        const o0 = dotOff(b.slug, s0), o1 = dotOff(b.slug, s1);
        if (o0 < 0 || o1 < 0) continue;
        const bs = run.badges.get(b.slug), ds = run.dots.get(b.slug);
        const k0 = traj[o0 + 2] * 0.75 + 5.5, k1 = traj[o1 + 2] * 0.75 + 5.5;
        const a0 = traj[o0 + 3] * (moving && bs?.born ? enterLineAt(t0s) : 1);
        const a1 = traj[o1 + 3] * (moving && bs?.born ? enterLineAt(t1s) : 1);
        sc = pushBadge(sc, b.n, traj[o0] - k0, traj[o0 + 1] - k0, traj[o1] - k1, traj[o1 + 1] - k1, a0, a1, !moving || (!ds?.sx && !ds?.sy));
      }
      GL.flushSprites(st, st.sprArr, sc, bgL);

      if (S > 1) GL.addSlice(st);
    }

    // Final linear -> sRGB resolve pass (direct to display framebuffer, zero 2D blit!)
    GL.resolve(st, S > 1 ? st.accum.tex : st.slice.tex, S, bgL);

    if (trace.on) trace.frames.push({ t: now, shutter: spanSec * 1000, slices: S, ms: performance.now() - began, moving });
    return finish(scene, began, busy);
    } finally {
      activeCurve = prevCurve;
    }
  }

  // ---- Lightweight Canvas2D Painter (Small Thumbnails + WebGL2 Fallback) ----
  function shape2D(ctx, name, x, y, r) {
    ctx.beginPath();
    const corners = Chart.CORNERS[name];
    if (!corners) return ctx.arc(x, y, r, 0, TAU);
    corners.forEach(([u, v], i) => (i ? ctx.lineTo(x + u * r, y + v * r) : ctx.moveTo(x + u * r, y + v * r)));
    ctx.closePath();
  }

  function paint2D(canvas, scene, now, ov = null) {
    const began = performance.now();
    const ctx = canvas.getContext('2d'), dark = ov?.dark ?? night.matches, pal = ov?.dark !== undefined ? paletteFor(dark) : colours();
    const dpr = ov?.dpr ?? (devicePixelRatio || 1), n = dark ? 1 : 0, a = scene.area;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ov) { ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, scene.w, scene.h); }
    else ctx.clearRect(0, 0, scene.w, scene.h);
    const crisp = v => (Math.round(v * dpr - 0.5) + 0.5) / dpr;

    ctx.font = `10.5px ${pal.family}`;
    if (scene.empty) {
      ctx.fillStyle = pal.dim; ctx.textAlign = 'center';
      ctx.fillText(scene.empty, scene.w / 2, scene.h / 2);
      return finish(scene, began, false);
    }

    // Grid & ticks
    ctx.lineWidth = 1; ctx.strokeStyle = pal.grid;
    ctx.beginPath();
    for (const g of scene.gridX) { ctx.moveTo(crisp(g.at), a.t); ctx.lineTo(crisp(g.at), a.t + a.h); }
    for (const g of scene.gridY) { ctx.moveTo(a.l, crisp(g.at)); ctx.lineTo(a.l + a.w, crisp(g.at)); }
    ctx.stroke();
    ctx.fillStyle = pal.dim;
    for (const t of scene.ticks) { ctx.textAlign = t.align; ctx.fillText(t.text, t.x, t.y); }

    ctx.save();
    ctx.beginPath();
    scene.bleeds ??= scene.dots.some(d => d.edge && d.edge[0] > 0);
    ctx.rect(a.l - 6, a.t - 6, scene.bleeds ? scene.w - a.l + 6 : a.w + 12, a.h + 12);
    ctx.clip();
    ctx.lineCap = ctx.lineJoin = 'round';
    const { twin, front, lines } = scene, { hot: ringed, lit: keeps } = state;
    const pinset = scene.pins, focus = !!pinset?.size, FOCUS = 0.4, SOFT = 0.55;

    const poly = pts => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke(); };
    if (twin) {
      ctx.globalAlpha = 0.3; ctx.strokeStyle = pal.text; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
      poly([[twin.x1, twin.y1], [twin.x2, twin.y2]]);
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      if (twin.text) { ctx.fillStyle = pal.dim; ctx.textAlign = 'left'; ctx.fillText(twin.text, twin.x1 + 10, twin.y1 - 2); }
    }
    if (front) {
      const fScale = focus ? 0.6 : 1;
      ctx.strokeStyle = dark ? '#fff' : pal.text;
      ctx.globalAlpha = 0.3 * fScale; ctx.lineWidth = scene.big ? 1.9 : 1.5; poly(front);
    }

    for (const l of lines) {
      if (l.chain) continue;
      const kept = (!keeps || keeps({ model: l.model }) ? 1 : 0.1) * (focus && !l.ids.some(s => pinset.has(s)) ? FOCUS + 0.15 : 1);
      ctx.globalAlpha = (l.family ? 0.9 : 0.75) * kept;
      ctx.strokeStyle = l.c[n]; ctx.lineWidth = l.family ? 1.7 : 1.4; ctx.setLineDash(dashOf(l.dash));
      poly(l.pts);
    }
    ctx.setLineDash([]);
    const drawChain = () => {
      for (const l of lines) {
        if (!l.chain) continue;
        ctx.setLineDash([]);
        ctx.strokeStyle = pal.bg; ctx.globalAlpha = 0.9; ctx.lineWidth = 5.5; poly(l.pts);
        ctx.strokeStyle = pal.accent; ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.setLineDash([7, 4]); poly(l.pts);
        ctx.setLineDash([]);
      }
    };

    const arrow = (d, alpha) => {
      const [ex, ey, len] = d.edge, norm = Math.hypot(ex, ey) || 1, ux = ex / norm, uy = ey / norm, big = scene.big;
      const from = d.r + Chart.ARROW.gap, tip = from + len, head = big ? 4.6 : 3, back = Math.atan2(uy, ux) + Math.PI;
      const tx = d.x + ux * tip, ty = d.y + uy * tip;
      ctx.globalAlpha = alpha; ctx.strokeStyle = d.c[n]; ctx.lineWidth = big ? 1.5 : 1.1;
      ctx.beginPath(); ctx.moveTo(d.x + ux * from, d.y + uy * from); ctx.lineTo(tx, ty);
      for (const s of [-1, 1]) { ctx.moveTo(tx + head * Math.cos(back + s * 0.55), ty + head * Math.sin(back + s * 0.55)); ctx.lineTo(tx, ty); }
      ctx.stroke();
    };
    const apiRing = (d, alpha) => {
      const big = scene.big;
      ctx.globalAlpha = alpha * 0.9; ctx.strokeStyle = d.c[n]; ctx.lineWidth = big ? 1.1 : 0.9;
      ctx.lineCap = 'butt'; ctx.setLineDash(big ? [1.6, 1.8] : [1.2, 1.5]);
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r * (d.reach ?? 1) + (big ? 2.5 : 2), 0, TAU); ctx.stroke();
      ctx.setLineDash([]); ctx.lineCap = 'round';
    };

    let chained = false;
    for (const d of scene.dots) {
      if (d.pinned && !chained) { drawChain(); chained = true; }
      let alpha = d.soft ? SOFT : 1;
      if (focus && !d.pinned) alpha = Math.min(alpha, d.front ? 0.6 : FOCUS);
      if (keeps && !keeps({ model: d.model })) alpha = 0.1;
      else {
        if (keeps) alpha = 1;
        if (ringed && scene.big) alpha = d.model === ringed ? 1 : Math.min(alpha, 0.6);
      }
      if (d.front) { ctx.globalAlpha = alpha * 0.17; ctx.fillStyle = d.c[n]; shape2D(ctx, d.shape, d.x, d.y, d.r * 1.75); ctx.fill(); }
      ctx.globalAlpha = alpha;
      const ring = d.pinned || d.model === ringed;
      shape2D(ctx, d.shape, d.x, d.y, d.r);
      ctx.fillStyle = d.hollow && !d.pinned ? pal.bg : d.c[n]; ctx.fill();
      ctx.lineWidth = ring ? 2.5 : d.hollow ? 1.6 : 1.2;
      ctx.strokeStyle = ring ? pal.text : d.hollow ? d.c[n] : pal.bg;
      ctx.stroke();
      if (d.local) {
        ctx.globalAlpha = alpha * 0.95; ctx.strokeStyle = pal.accent; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r * (d.reach ?? 1) + 2.4, 0, TAU); ctx.stroke();
        ctx.globalAlpha = alpha;
      }
      if (d.api) apiRing(d, alpha);
      if (d.edge) arrow(d, alpha);
    }
    if (!chained) drawChain();
    ctx.restore();

    if (scene.big && scene.notes.length) {
      ctx.font = `11px ${pal.family}`; ctx.lineWidth = 3; ctx.strokeStyle = pal.bg;
      for (const note of scene.notes) {
        if (note.lead) {
          ctx.globalAlpha = 0.55; ctx.strokeStyle = note.lead.c[n]; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(note.lead.x1, note.lead.y1); ctx.lineTo(note.lead.x2, note.lead.y2); ctx.stroke();
        }
      }
      ctx.lineWidth = 3; ctx.strokeStyle = pal.bg;
      for (const note of scene.notes) {
        ctx.textAlign = note.align;
        ctx.globalAlpha = (note.soft ? 0.7 : 1) * (note.back ? 0.6 : 1);
        if (note.delta) {
          const sp = makeTagSprite(note.text, note.step, pal, dark, dpr);
          ctx.drawImage(sp.canvas, note.x - sp.cx, note.y - sp.by, sp.cw, sp.ch);
        } else {
          ctx.fillStyle = note.ink[n];
          ctx.strokeText(note.text, note.x, note.y);
          ctx.fillText(note.text, note.x, note.y);
        }
      }
      ctx.globalAlpha = 1; ctx.textAlign = 'left';
      for (const b of scene.badges ?? []) {
        const d = scene.bySlug.get(b.slug);
        if (!d) continue;
        const k = d.r * 0.75 + 5.5, sp = makeBadgeSprite(b.n, pal, dpr);
        ctx.drawImage(sp.canvas, d.x - k - sp.cx, d.y - k - sp.by, sp.cw, sp.ch);
      }
    }
    return finish(scene, began, false);
  }

  function finish(scene, began, busy) {
    scene.dirty = false;
    scene.busy = busy;
    stats.painted++;
    stats.ms += performance.now() - began;
    return busy;
  }

  // ---- WebGL2 + Canvas2D Bar Chart Engine (Bars, Vertical, Expanded, Price Bars) ----
  // Replaces 1,500+ DOM nodes and SVG feGaussianBlur with 1 WebGL2 canvas, zero DOM churn,
  // C1 spring choreography (underdamped height bounce + critically-damped slide), and exact
  // linear-light multi-slice analytic 1MHz motion blur across bars, outlines, diamonds, and labels!
  const barScenes = new Map(); // canvas -> barState

  function evalBarState(b, st, t, scene) {
    const targetH = scene.vert ? Math.max(3, b.p * scene.span) : Math.max(3, b.p * scene.rowW);
    const targetHL = b.hasLocalMain ? Math.max(3, b.pLocal * scene.span) : 0;
    const targetH2 = b.priced ? Math.max(2, b.q * scene.span2) : 0;
    const targetH2L = b.local2 ? Math.max(2, b.q2 * scene.span2) : 0;
    if (!st) {
      return {
        pos: b.i * scene.step, vPos: 0,
        h: targetH, vH: 0,
        hL: targetHL, vHL: 0,
        h2: targetH2, vH2: 0,
        h2L: targetH2L, vH2L: 0,
        lbl: scene.label, vLbl: 0,
        b2: scene.base2, vB2: 0,
        alpha: 1, born: false,
      };
    }
    return {
      pos: spVal(b.i * scene.step, st.sPos, t, W_POS),
      vPos: spVel(st.sPos, t, W_POS),
      h: spBVal(targetH, st.sH, t),
      vH: spBVel(st.sH, t),
      hL: spBVal(targetHL, st.sHL, t),
      vHL: spBVel(st.sHL, t),
      h2: spBVal(targetH2, st.sH2, t),
      vH2: spBVel(st.sH2, t),
      h2L: spBVal(targetH2L, st.sH2L, t),
      vH2L: spBVel(st.sH2L, t),
      lbl: spVal(scene.label, st.sLbl, t, W_POS),
      vLbl: spVel(st.sLbl, t, W_POS),
      b2: spVal(scene.base2, st.sB2, t, W_POS),
      vB2: spVel(st.sB2, t, W_POS),
      alpha: st.alpha,
      born: st.born,
    };
  }

  function mountBars(host, scene) {
    let canvas = host.querySelector(':scope > canvas.bar-canvas');
    const wantGl = GL.canUse();
    if (!canvas || !!canvas._gl !== wantGl) {
      if (canvas) { barScenes.delete(canvas); canvas.remove(); }
      canvas = document.createElement('canvas');
      canvas.className = 'bar-canvas';
      canvas._gl = wantGl;
      host.append(canvas);
    }
    const dpr = devicePixelRatio || 1;
    const w = Math.max(1, Math.round(scene.w)), h = Math.max(1, Math.round(scene.h));
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw; canvas.height = ph;
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    }
    const prev = barScenes.get(canvas);
    const itemsMap = new Map();
    const ghosts = [];
    let moving = false;

    if (prev && prev.scene && timing.smooth && scene.sameMode && prev.scene.items.length && scene.items.length) {
      const old = prev.scene;
      const now = prev.moving && prev.last ? prev.last : performance.now();
      const oldT = prev.moving ? (prev.t0 !== null ? Math.max(0, (now - prev.t0) / 1000 * timing.speed) : 0) : 10;
      const oldMap = new Map();
      for (const b of old.items) oldMap.set(b.slug, { b, st: evalBarState(b, prev.items.get(b.slug), oldT, old) });
      const newSlugs = new Set(scene.items.map(b => b.slug));

      for (const b of scene.items) {
        const hit = oldMap.get(b.slug);
        if (!hit) {
          itemsMap.set(b.slug, { sPos: null, sH: null, sHL: null, sH2: null, sH2L: null, sLbl: null, sB2: null, alpha: 1, born: true });
          moving = true;
          continue;
        }
        const cur = hit.st;
        const targetPos = b.i * scene.step;
        const targetH = scene.vert ? Math.max(3, b.p * scene.span) : Math.max(3, b.p * scene.rowW);
        const targetHL = b.hasLocalMain ? Math.max(3, b.pLocal * scene.span) : 0;
        const targetH2 = b.priced ? Math.max(2, b.q * scene.span2) : 0;
        const targetH2L = b.local2 ? Math.max(2, b.q2 * scene.span2) : 0;
        const sPos = spNew(cur.pos, targetPos, cur.vPos, W_POS);
        const sH = spBNew(cur.h, targetH, cur.vH);
        const sHL = (b.hasLocalMain || hit.b.hasLocalMain) ? spBNew(cur.hL, targetHL, cur.vHL) : null;
        const sH2 = (b.priced || hit.b.priced) ? spBNew(cur.h2, targetH2, cur.vH2) : null;
        const sH2L = (b.local2 || hit.b.local2) ? spBNew(cur.h2L, targetH2L, cur.vH2L) : null;
        const sLbl = spNew(cur.lbl, scene.label, cur.vLbl, W_POS);
        const sB2 = spNew(cur.b2, scene.base2, cur.vB2, W_POS);
        if (sPos || sH || sHL || sH2 || sH2L || sLbl || sB2) moving = true;
        itemsMap.set(b.slug, { sPos, sH, sHL, sH2, sH2L, sLbl, sB2, alpha: cur.alpha, born: false });
      }

      // Carry forward still-fading ghosts + capture newly exiting visible bars
      const carry = g => { const nextAge = (g.age0 ?? 0) + oldT; return nextAge < 0.085 ? { ...g, age0: nextAge } : null; };
      for (const g of prev.ghosts) { const c = carry(g); if (c) { ghosts.push(c); moving = true; } }
      const viewSpan = old.vert ? old.w : old.h;
      const visLo = old.scroll - old.step * 2, visHi = old.scroll + viewSpan + old.step * 2;
      for (const b of old.items) {
        if (newSlugs.has(b.slug)) continue;
        const cur = oldMap.get(b.slug).st;
        if (cur.pos + old.step < visLo || cur.pos > visHi) continue;
        ghosts.push({
          b, pos: cur.pos, h: cur.h, h2: cur.h2, lbl: cur.lbl, b2: cur.b2,
          col: old.col, step: old.step, rowW: old.rowW, pad: old.pad, vert: old.vert,
          alpha: cur.alpha, age0: 0,
        });
        moving = true;
      }
    } else {
      for (const b of scene.items) itemsMap.set(b.slug, { sPos: null, sH: null, sHL: null, sH2: null, sH2L: null, sLbl: null, sB2: null, alpha: 1, born: false });
    }

    const bs = {
      canvas, scene,
      items: itemsMap,
      ghosts,
      moving,
      t0: moving && prev?.moving && prev.last ? prev.last : null,
      last: moving && prev?.moving && prev.last ? prev.last : 0,
      propLast: prev?.propLast ?? 0,
      hovered: prev?.hovered ?? null,
      dirty: true, busy: moving,
    };
    barScenes.set(canvas, bs);
    wake();
    return bs;
  }

  function scrollBars(host, scroll) {
    const canvas = host?.querySelector(':scope > canvas.bar-canvas');
    const bs = canvas && barScenes.get(canvas);
    if (!bs || bs.scene.scroll === scroll) return;
    bs.scene.scroll = scroll;
    bs.dirty = true;
    wake();
  }

  function hoverBar(host, slug) {
    const canvas = host?.querySelector(':scope > canvas.bar-canvas');
    const bs = canvas && barScenes.get(canvas);
    if (!bs || bs.hovered === slug) return;
    bs.hovered = slug;
    bs.dirty = true;
    wake();
  }

  function barAt(host, localX, localY) {
    const canvas = host?.querySelector(':scope > canvas.bar-canvas');
    const bs = canvas && barScenes.get(canvas);
    if (!bs || !bs.scene.items.length) return null;
    const sc = bs.scene;
    if (sc.vert) {
      const idx = Math.floor((localX + sc.scroll - sc.pad) / sc.step);
      return idx >= 0 && idx < sc.items.length ? sc.items[idx] : null;
    }
    if (localY < sc.pad) return null;
    const idx = Math.floor((localY + sc.scroll - sc.pad) / sc.step);
    return idx >= 0 && idx < sc.items.length ? sc.items[idx] : null;
  }

  function paintBarsGL(canvas, bs, now, ov = null) {
    const began = performance.now();
    const st = GL.initCanvas(canvas);
    if (!st) {
      canvas._gl = false;
      return paintBars2D(canvas, bs, now, ov);
    }
    const prevCurve = activeCurve;
    if (ov) activeCurve = ov.curve ?? null;
    try {
    const gl = st.gl, dark = ov?.dark ?? night.matches, pal = ov?.dark !== undefined ? paletteFor(dark) : colours();
    const dpr = ov?.dpr ?? (devicePixelRatio || 1), n = dark ? 1 : 0;
    const bgL = lin(pal.bg), textL = lin(pal.text), dimL = lin(pal.dim), accL = lin(pal.accent), hoverL = lin(pal.hover);
    const sc = bs.scene, items = sc.items, vert = sc.vert;
    GL.ensureSize(st, canvas.width, canvas.height);
    GL.checkAtlas(st);

    // Empty bars message
    if (!items.length) {
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.slice.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.clearColor(bgL[0], bgL[1], bgL[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const sp = makeTextSprite(`11.5px ${pal.family}`, sc.empty || 'No model has a value for this metric.', false, dpr);
      const x = Math.round((sc.w / 2 - sp.pad - sp.w / 2) * dpr), y = Math.round((30 - sp.up) * dpr);
      const c = pushSprite(st, 0, sp, x, y, x, y, dimL, 1, 1);
      GL.flushSprites(st, st.sprArr, c, bgL);
      GL.resolve(st, st.slice.tex, 1, bgL);
      bs.dirty = false; bs.busy = false;
      stats.painted++; stats.ms += performance.now() - began;
      return false;
    }

    const dtProp = ov ? 1 : (bs.propLast && timing.smooth ? Math.min(0.05, Math.max(0.001, (now - bs.propLast) / 1000)) * timing.speed : 1);
    bs.propLast = now;
    const propStep = ov ? 1 : (timing.smooth ? 1 - Math.exp(-W_PROP * dtProp) : 1);

    let busy = false;
    let tHead = 0, tTail = 0, moving = ov ? (!ov.settled && bs.moving) : bs.moving;
    const strength = timing.smooth ? timing.blur : 0;
    const shutterSec = ov ? Math.max(0, ov.shutterSec ?? 0) : (moving && strength > 0 ? (frameMs * strength * timing.speed) / 1000 : 0);

    if (ov) {
      if (moving) {
        tHead = Math.max(0, ov.tHead ?? 0);
        tTail = Math.max(0, ov.tTail ?? Math.max(0, tHead - shutterSec));
      }
    } else if (moving) {
      if (bs.t0 === null) bs.t0 = now - Math.min(frameMs * 0.5, 8);
      tHead = Math.max(0, (now - bs.t0) / 1000 * timing.speed);
      tTail = Math.max(0, tHead - shutterSec);
      if (tTail >= 0.30) {
        moving = bs.moving = false;
        bs.ghosts.length = 0;
        for (const it of bs.items.values()) { it.sPos = it.sH = it.sHL = it.sH2 = it.sH2L = it.sLbl = it.sB2 = null; it.born = false; }
      } else {
        busy = true;
      }
    }
    bs.last = now;

    // Smooth interactive dimming (legend spotlight & hover)
    const { hot: ringed, lit: keeps } = state;
    const anyHot = !!ringed;
    const viewSpan = vert ? sc.w : sc.h;
    const visLo = sc.scroll - sc.step * 2, visHi = sc.scroll + viewSpan + sc.step * 2;

    // Collect visible items & compute peak motion for adaptive slicing
    const visItems = [];
    let maxMove = 0;
    if (!moving) {
      const i0 = Math.max(0, Math.floor((sc.scroll - sc.pad) / sc.step) - 1);
      const i1 = Math.min(items.length - 1, Math.ceil((sc.scroll + viewSpan - sc.pad) / sc.step) + 1);
      for (let i = i0; i <= i1; i++) {
        const b = items[i], it = bs.items.get(b.slug);
        const tgtA = keeps && !keeps(b) ? 0.18 : (anyHot && b.model !== ringed ? 0.6 : 1);
        if (it && Math.abs(it.alpha - tgtA) > 0.004) {
          it.alpha += (tgtA - it.alpha) * propStep;
          if (Math.abs(it.alpha - tgtA) <= 0.004) it.alpha = tgtA; else busy = true;
        }
        visItems.push(b);
      }
    } else {
      for (let i = 0; i < items.length; i++) {
        const b = items[i], it = bs.items.get(b.slug);
        const tgtA = keeps && !keeps(b) ? 0.18 : (anyHot && b.model !== ringed ? 0.6 : 1);
        if (it && Math.abs(it.alpha - tgtA) > 0.004) {
          it.alpha += (tgtA - it.alpha) * propStep;
          if (Math.abs(it.alpha - tgtA) <= 0.004) it.alpha = tgtA; else busy = true;
        }
        const targetPos = i * sc.step;
        const p0 = it?.sPos ? spVal(targetPos, it.sPos, tTail, W_POS) : targetPos;
        const p1 = it?.sPos ? spVal(targetPos, it.sPos, tHead, W_POS) : targetPos;
        if (Math.max(p0, p1) + sc.step < visLo || Math.min(p0, p1) > visHi) continue;
        visItems.push(b);
        const dp = Math.abs(p1 - p0);
        if (dp > maxMove) maxMove = dp;
        if (it?.sH) {
          const th = vert ? Math.max(3, b.p * sc.span) : Math.max(3, b.p * sc.rowW);
          const dh = Math.abs(spBVal(th, it.sH, tHead) - spBVal(th, it.sH, tTail));
          if (dh > maxMove) maxMove = dh;
        }
        if (it?.sHL) {
          const th = b.hasLocalMain ? Math.max(3, b.pLocal * sc.span) : 0;
          const dh = Math.abs(spBVal(th, it.sHL, tHead) - spBVal(th, it.sHL, tTail));
          if (dh > maxMove) maxMove = dh;
        }
        if (it?.sH2) {
          const th = b.priced ? Math.max(2, b.q * sc.span2) : 0;
          const dh = Math.abs(spBVal(th, it.sH2, tHead) - spBVal(th, it.sH2, tTail));
          if (dh > maxMove) maxMove = dh;
        }
        if (it?.sH2L) {
          const th = b.local2 ? Math.max(2, b.q2 * sc.span2) : 0;
          const dh = Math.abs(spBVal(th, it.sH2L, tHead) - spBVal(th, it.sH2L, tTail));
          if (dh > maxMove) maxMove = dh;
        }
      }
    }

    const spanSec = moving ? tHead - tTail : 0;
    const maxS = st.rw * st.rh > 2.5e6 ? 12 : 16;
    const S = spanSec > 1e-4 && maxMove > 0.25 ? clamp(Math.max(Math.ceil(spanSec / 0.0025), Math.ceil(maxMove / 5)), 4, maxS) : 1;

    if (S > 1) {
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.accum.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    // Fonts
    const fam = pal.family;
    const fDia = `9px ${fam}`;
    // Standing bars' text is fitted to the bar itself (a score bar is col - 14 wide, a price bar col - 22): the largest size up to
    // `max` at which the widest word, measured, is no wider than the bar; never below `min`. Measured once per size and text.
    const ruler = document.createElement('canvas').getContext('2d'), fits = new Map();
    const fit = (weight, max, min, text, width) => {
      const key = `${fam}|${weight}|${max}|${min}|${text}|${width}`;
      let px = fits.get(key);
      if (px === undefined) {
        const words = String(text).split(/\s+/);
        for (px = max; px > min; px -= 0.5) {
          ruler.font = `${weight} ${px}px ${fam}`;
          if (Math.max(...words.map(w => ruler.measureText(w).width)) <= width) break;
        }
        fits.set(key, px);
      }
      return `${weight} ${px}px ${fam}`;
    };
    const valV = (text, col) => fit(650, 20, 10, text, col - 14), prV = (text, col) => fit(600, 13, 9, text, col - 22);
    const halfV = (text, w) => fit(600, 12.5, 8.5, text, Math.max(20, w));
    const nameV = (text, col) => fit(600, 12, 10, text, col - 14), effV = (text, col) => fit(500, 11, 9, text, col - 14);
    const fNameH = `11.5px ${fam}`, fValH = `650 11.5px ${fam}`;
    const padL = 14, nameW = clamp(sc.w * 0.21, 150, 260);
    const frX = padL + nameW + 4 + 7, vRight = padL + nameW + 4 + 14 + 4 + 70, sRight = vRight + 4 + 78;

    const pushWord = (cnt, font, text, x0, y0, x1, y1, align, inkL, a0, a1, snap) => {
      if (!text || (a0 <= 0.002 && a1 <= 0.002)) return cnt;
      const sp = makeTextSprite(font, text, false, dpr);
      const anchor = sp.pad + (align === 'left' ? 0 : align === 'right' ? sp.w : sp.w / 2);
      const px0 = snap ? Math.round((x0 - anchor) * dpr) : (x0 - anchor) * dpr;
      const py0 = snap ? Math.round((y0 - sp.up) * dpr) : (y0 - sp.up) * dpr;
      const px1 = snap ? px0 : (x1 - anchor) * dpr;
      const py1 = snap ? py0 : (y1 - sp.up) * dpr;
      return pushSprite(st, cnt, sp, px0, py0, px1, py1, inkL, a0, a1);
    };

    const pushWrap = (cnt, font, text, maxW, maxLines, lineH, align, x0, top0, x1, top1, inkL, a0, a1, snap) => {
      if (!text || (a0 <= 0.002 && a1 <= 0.002)) return { cnt, lines: 0 };
      const sp = makeWrappedTextSprite(font, text, maxW, maxLines, lineH, align, dpr);
      const px0 = snap ? Math.round((x0 - sp.pad) * dpr) : (x0 - sp.pad) * dpr;
      const py0 = snap ? Math.round((top0 - sp.pad) * dpr) : (top0 - sp.pad) * dpr;
      const px1 = snap ? px0 : (x1 - sp.pad) * dpr;
      const py1 = snap ? py0 : (top1 - sp.pad) * dpr;
      return { cnt: pushSprite(st, cnt, sp, px0, py0, px1, py1, inkL, a0, a1), lines: sp.lines };
    };

    for (let sIdx = 0; sIdx < S; sIdx++) {
      const t0s = S > 1 ? tTail + spanSec * (sIdx / S) : tHead;
      const t1s = S > 1 ? tTail + spanSec * ((sIdx + 1) / S) : tHead;

      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.slice.fbo);
      gl.viewport(0, 0, st.rw, st.rh);
      gl.clearColor(bgL[0], bgL[1], bgL[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      // Clip below horizontal sticky header (18px) when in horizontal mode
      if (!vert && sc.pad > 0) {
        const clipH = Math.max(0, st.rh - Math.floor(sc.pad * dpr));
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, 0, st.rw, clipH);
      }

      let rc = 0, dc = 0, spc = 0;

      // 1) Exiting ghost bars (fade out early in 0..85ms)
      if (moving && bs.ghosts.length) {
        for (const g of bs.ghosts) {
          const dt0 = g.age0 + t0s, dt1 = g.age0 + t1s;
          const a0 = g.alpha * leaveAt(dt0), a1 = g.alpha * leaveAt(dt1);
          if (a0 <= 0.002 && a1 <= 0.002) continue;
          const b = g.b, colL = lin(b.color[n]);
          if (g.vert) {
            const x = g.pad + g.pos - sc.scroll;
            const by = sc.h - g.lbl - g.h;
            const flags = (b.hollow ? 4 : 1) | 32 | (b.pinned ? 8 : 0);
            rc = pushRect(st, rc, x + 7, by, g.col - 14, g.h, x + 7, by, g.col - 14, g.h, colL, b.hollow ? 0.09 : 0.30, colL, 1, a0, a1, 2, flags);
            if (b.priced && g.h2 > 0.5) {
              const py = sc.h - g.b2 - g.h2;
              const pFlags = (b.hollow ? 4 : 1) | 32 | (b.clip ? 16 : 0);
              rc = pushRect(st, rc, x + 11, py, g.col - 22, g.h2, x + 11, py, g.col - 22, g.h2, colL, b.hollow ? 0 : 0.22, colL, 0.70, a0, a1, 2, pFlags);
            }
            spc = pushWord(spc, valV(b.vText, g.col), b.vText, x + g.col / 2, by - 4, x + g.col / 2, by - 4, 'center', textL, a0, a1, true);
          } else {
            const y = g.pad + g.pos - sc.scroll;
            const flags = (b.hollow ? 4 : 2) | (b.pinned ? 8 : 0);
            rc = pushRect(st, rc, padL, y + 1.5, g.h, sc.step - 3, padL, y + 1.5, g.h, sc.step - 3, colL, b.hollow ? 0.09 : 0.30, colL, 1, a0, a1, 2, flags);
          }
        }
      }

      // 2) Active visible bars
      for (let vi = 0; vi < visItems.length; vi++) {
        const b = visItems[vi], it = bs.items.get(b.slug);
        const colL = lin(b.color[n]);
        const targetPos = b.i * sc.step;
        const born = moving && it?.born;
        const enter0 = born ? enterDotAt(t0s) : 1, enter1 = born ? enterDotAt(t1s) : 1;
        const baseA = it ? it.alpha : 1;
        const a0 = baseA * enter0, a1 = baseA * enter1;
        if (a0 <= 0.002 && a1 <= 0.002) continue;

        const p0 = moving && it?.sPos ? spVal(targetPos, it.sPos, t0s, W_POS) : targetPos;
        const p1 = moving && it?.sPos ? spVal(targetPos, it.sPos, t1s, W_POS) : targetPos;
        const isHot = b.slug === bs.hovered || (ringed && b.model === ringed);
        const stillPos = !moving || !it?.sPos;

        if (vert) {
          const targetH = Math.max(3, b.p * sc.span);
          const h0 = moving && it?.sH ? Math.max(2, spBVal(targetH, it.sH, t0s)) : (born ? targetH * enter0 : targetH);
          const h1 = moving && it?.sH ? Math.max(2, spBVal(targetH, it.sH, t1s)) : (born ? targetH * enter1 : targetH);
          const lbl0 = moving && it?.sLbl ? spVal(sc.label, it.sLbl, t0s, W_POS) : sc.label;
          const lbl1 = moving && it?.sLbl ? spVal(sc.label, it.sLbl, t1s, W_POS) : sc.label;
          const rise0 = born ? (1 - enter0) * 10 : 0, rise1 = born ? (1 - enter1) * 10 : 0;

          const x0 = sc.pad + p0 - sc.scroll, x1 = sc.pad + p1 - sc.scroll;
          const by0 = sc.h - lbl0 - h0 + rise0, by1 = sc.h - lbl1 - h1 + rise1;

          // Hover/hot column tint & top accent bar
          if (isHot) {
            rc = pushRect(st, rc, x0, 0, sc.col, sc.h, x1, 0, sc.col, sc.h, hoverL, 1, hoverL, 0, a0, a1, 3, 0);
            rc = pushRect(st, rc, x0 + 7, 0, sc.col - 14, 2, x1 + 7, 0, sc.col - 14, 2, accL, 1, accL, 0, a0, a1, 1, 0);
          }

          // Score bar (or paired API/Sub + Local main bars when local overlay is active on a speed/cost Y axis)
          const flags = (b.hollow ? 4 : 1) | 32 | (b.pinned ? 8 : 0);
          const stillVal = stillPos && (!moving || (!it?.sH && !it?.sLbl && !born));
          if (b.hasLocalMain) {
            const bw = Math.max(8, (sc.col - 16) / 2);
            const targetHL = Math.max(3, b.pLocal * sc.span);
            const hl0 = moving && it?.sHL ? Math.max(2, spBVal(targetHL, it.sHL, t0s)) : (born ? targetHL * enter0 : targetHL);
            const hl1 = moving && it?.sHL ? Math.max(2, spBVal(targetHL, it.sHL, t1s)) : (born ? targetHL * enter1 : targetHL);
            const byl0 = sc.h - lbl0 - hl0 + rise0, byl1 = sc.h - lbl1 - hl1 + rise1;
            const lx0 = x0 + 7 + bw + 2, lx1 = x1 + 7 + bw + 2;
            rc = pushRect(st, rc, x0 + 7, by0, bw, h0, x1 + 7, by1, bw, h1, colL, b.hollow ? 0.09 : 0.30, colL, 1, a0, a1, 2, flags);
            rc = pushRect(st, rc, lx0, byl0, bw, hl0, lx1, byl1, bw, hl1, accL, 0.16, accL, 0.95, a0, a1, 2, 4 | 32);
            spc = pushWord(spc, halfV(b.vText, bw + 4), b.vText, x0 + 7 + bw / 2, by0 - 4, x1 + 7 + bw / 2, by1 - 4, 'center', textL, a0, a1, stillVal);
            const stillL = stillPos && (!moving || (!it?.sHL && !it?.sLbl && !born));
            spc = pushWord(spc, halfV(b.vLocalText, bw + 4), b.vLocalText, lx0 + bw / 2, byl0 - 4, lx1 + bw / 2, byl1 - 4, 'center', accL, a0, a1, stillL);
            if (b.front) spc = pushWord(spc, fDia, '◆', x0 + sc.col / 2, Math.min(by0, byl0) - 22, x1 + sc.col / 2, Math.min(by1, byl1) - 22, 'center', accL, a0, a1, stillVal && stillL);
          } else {
            rc = pushRect(st, rc, x0 + 7, by0, sc.col - 14, h0, x1 + 7, by1, sc.col - 14, h1, colL, b.hollow ? 0.09 : 0.30, colL, 1, a0, a1, 2, flags);
            spc = pushWord(spc, valV(b.vText, sc.col), b.vText, x0 + sc.col / 2, by0 - 4, x1 + sc.col / 2, by1 - 4, 'center', textL, a0, a1, stillVal);
            if (b.front) spc = pushWord(spc, fDia, '◆', x0 + sc.col / 2, by0 - 25, x1 + sc.col / 2, by1 - 25, 'center', accL, a0, a1, stillVal);
          }

          // Model name (2 lines max) + effort under baseline
          const nameTop0 = sc.h - lbl0 + 5 + rise0, nameTop1 = sc.h - lbl1 + 5 + rise1;
          const stillName = stillPos && (!moving || (!it?.sLbl && !born));
          const wr = pushWrap(spc, nameV(b.fam, sc.col), b.fam, sc.col - 14, 2, 14, 'center', x0 + 7, nameTop0, x1 + 7, nameTop1, textL, a0, a1, stillName);
          spc = wr.cnt;
          if (b.effort) {
            const effOff = wr.lines * 14;
            spc = pushWrap(spc, effV(b.effort, sc.col), b.effort, sc.col - 14, 1, 13, 'center', x0 + 7, nameTop0 + effOff, x1 + 7, nameTop1 + effOff, dimL, a0, a1, stillName).cnt;
          }

          // Upper bar (price or tok/s over score bar; paired API/Sub + Local when local2 is present)
          if (b.priced || b.local2) {
            const b2_0 = moving && it?.sB2 ? spVal(sc.base2, it.sB2, t0s, W_POS) : sc.base2;
            const b2_1 = moving && it?.sB2 ? spVal(sc.base2, it.sB2, t1s, W_POS) : sc.base2;
            const paired = b.priced && b.local2;
            const pw = paired ? Math.max(8, (sc.col - 18) / 2) : sc.col - 22;
            const pxL0 = paired ? x0 + 8 : x0 + 11, pxL1 = paired ? x1 + 8 : x1 + 11;
            const pxR0 = paired ? pxL0 + pw + 2 : x0 + 11, pxR1 = paired ? pxL1 + pw + 2 : x1 + 11;
            if (b.priced) {
              const targetH2 = Math.max(2, b.q * sc.span2);
              const ph0 = moving && it?.sH2 ? Math.max(1.5, spBVal(targetH2, it.sH2, t0s)) : (born ? targetH2 * enter0 : targetH2);
              const ph1 = moving && it?.sH2 ? Math.max(1.5, spBVal(targetH2, it.sH2, t1s)) : (born ? targetH2 * enter1 : targetH2);
              const py0 = sc.h - b2_0 - ph0 + rise0, py1 = sc.h - b2_1 - ph1 + rise1;
              const pFlags = (b.hollow ? 4 : 1) | 32 | (b.clip ? 16 : 0);
              rc = pushRect(st, rc, pxL0, py0, pw, ph0, pxL1, py1, pw, ph1, colL, b.hollow ? 0 : 0.22, colL, 0.70, a0, a1, 2, pFlags);
              const stillPr = stillPos && (!moving || (!it?.sH2 && !it?.sB2 && !born));
              const f2 = paired ? halfV(b.v2Text, pw + 4) : prV(b.v2Text, sc.col);
              spc = pushWord(spc, f2, b.v2Text, pxL0 + pw / 2, py0 - 4, pxL1 + pw / 2, py1 - 4, 'center', textL, a0, a1, stillPr);
            }
            if (b.local2) {
              const targetH2L = Math.max(2, b.q2 * sc.span2);
              const pl0 = moving && it?.sH2L ? Math.max(1.5, spBVal(targetH2L, it.sH2L, t0s)) : (born ? targetH2L * enter0 : targetH2L);
              const pl1 = moving && it?.sH2L ? Math.max(1.5, spBVal(targetH2L, it.sH2L, t1s)) : (born ? targetH2L * enter1 : targetH2L);
              const ply0 = sc.h - b2_0 - pl0 + rise0, ply1 = sc.h - b2_1 - pl1 + rise1;
              const lFlags = 4 | 32 | (b.clip2 ? 16 : 0);
              rc = pushRect(st, rc, pxR0, ply0, pw, pl0, pxR1, ply1, pw, pl1, accL, 0.16, accL, 0.95, a0, a1, 2, lFlags);
              const stillL2 = stillPos && (!moving || (!it?.sH2L && !it?.sB2 && !born));
              const f2l = paired ? halfV(b.v2LocalText, pw + 4) : prV(b.v2LocalText, sc.col);
              spc = pushWord(spc, f2l, b.v2LocalText, pxR0 + pw / 2, ply0 - 4, pxR1 + pw / 2, ply1 - 4, 'center', accL, a0, a1, stillL2);
            }
          }
        } else {
          // Horizontal list row
          const targetW = Math.max(3, b.p * sc.rowW);
          const w0 = moving && it?.sH ? Math.max(2, spBVal(targetW, it.sH, t0s)) : (born ? targetW * enter0 : targetW);
          const w1 = moving && it?.sH ? Math.max(2, spBVal(targetW, it.sH, t1s)) : (born ? targetW * enter1 : targetW);
          const slideX0 = born ? (1 - enter0) * 10 : 0, slideX1 = born ? (1 - enter1) * 10 : 0;
          const y0 = sc.pad + p0 - sc.scroll, y1 = sc.pad + p1 - sc.scroll;
          const mid0 = y0 + sc.step * 0.5, mid1 = y1 + sc.step * 0.5;
          const baseY0 = mid0 + 4, baseY1 = mid1 + 4;

          if (isHot) {
            rc = pushRect(st, rc, padL, y0, sc.rowW, sc.step, padL, y1, sc.rowW, sc.step, hoverL, 1, hoverL, 0, a0, a1, 3, 0);
            rc = pushRect(st, rc, padL - 8, y0 + 2, 3, sc.step - 4, padL - 8, y1 + 2, 3, sc.step - 4, accL, 1, accL, 0, a0, a1, 1.5, 0);
          }
          const flags = (b.hollow ? 4 : 2) | (b.pinned ? 8 : 0);
          rc = pushRect(st, rc, padL + slideX0, y0 + 1.5, w0, sc.step - 3, padL + slideX1, y1 + 1.5, w1, sc.step - 3, colL, b.hollow ? 0.09 : 0.30, colL, 1, a0, a1, 2, flags);
          dc = pushDot(st, st.dotArr, dc, padL + 12 + slideX0, mid0, padL + 12 + slideX1, mid1, 3.6, 3.6, a0, a1, colL, SHAPE_ID[b.shape] ?? 0, b.hollow ? 1 : 0, 0, 0, 0, 1, false, 0);

          const stillRow = stillPos && !born;
          const fullText = b.effort ? `${b.fam} ${b.effort}` : b.fam;
          spc = pushWrap(spc, fNameH, fullText, nameW - 22, 1, sc.step, 'left', padL + 20 + slideX0, mid0 - 6, padL + 20 + slideX1, mid1 - 6, textL, a0, a1, stillRow).cnt;
          if (b.front) spc = pushWord(spc, fDia, '◆', frX + slideX0, mid0 + 2.5, frX + slideX1, mid1 + 2.5, 'center', accL, a0, a1, stillRow);
          spc = pushWord(spc, fValH, b.vText, vRight + slideX0, baseY0, vRight + slideX1, baseY1, 'right', textL, a0, a1, stillRow);
          spc = pushWord(spc, fNameH, b.sText, sRight + slideX0, baseY0, sRight + slideX1, baseY1, 'right', dimL, a0, a1, stillRow);
        }
      }

      GL.flushRects(st, st.rectArr, rc, dpr, textL);
      if (dc) GL.flushDots(st, st.dotArr, dc, dpr, bgL, textL);
      GL.flushSprites(st, st.sprArr, spc, bgL);

      if (S > 1) GL.addSlice(st);
    }

    GL.resolve(st, S > 1 ? st.accum.tex : st.slice.tex, S, bgL);
    bs.dirty = false;
    bs.busy = busy;
    stats.painted++;
    stats.ms += performance.now() - began;
    return busy;
    } finally {
      activeCurve = prevCurve;
    }
  }

  // Lightweight Canvas2D fallback for bars when WebGL2 is unavailable
  function paintBars2D(canvas, bs, now, ov = null) {
    const began = performance.now();
    const ctx = canvas.getContext('2d'), dark = ov?.dark ?? night.matches, pal = ov?.dark !== undefined ? paletteFor(dark) : colours();
    const dpr = ov?.dpr ?? (devicePixelRatio || 1), n = dark ? 1 : 0;
    const sc = bs.scene, items = sc.items, vert = sc.vert;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, sc.w, sc.h);
    if (!items.length) {
      ctx.font = `11.5px ${pal.family}`; ctx.fillStyle = pal.dim; ctx.textAlign = 'center';
      ctx.fillText(sc.empty || 'No model has a value for this metric.', sc.w / 2, 30);
      bs.dirty = false; bs.busy = false;
      stats.painted++; stats.ms += performance.now() - began;
      return false;
    }
    const { hot: ringed, lit: keeps } = state;
    const viewSpan = vert ? sc.w : sc.h;
    const i0 = Math.max(0, Math.floor((sc.scroll - sc.pad) / sc.step) - 1);
    const i1 = Math.min(items.length - 1, Math.ceil((sc.scroll + viewSpan - sc.pad) / sc.step) + 1);
    const padL = 14, nameW = clamp(sc.w * 0.21, 150, 260);
    const frX = padL + nameW + 11, vRight = padL + nameW + 92, sRight = vRight + 82;
    for (let i = i0; i <= i1; i++) {
      const b = items[i], col = b.color[n];
      ctx.globalAlpha = keeps && !keeps(b) ? 0.18 : (ringed && b.model !== ringed ? 0.6 : 1);
      if (vert) {
        const x = sc.pad + i * sc.step - sc.scroll;
        const baseAlpha = keeps && !keeps(b) ? 0.18 : (ringed && b.model !== ringed ? 0.6 : 1);
        const bh = Math.max(3, b.p * sc.span), by = sc.h - sc.label - bh;
        if (b.hasLocalMain) {
          const bw = Math.max(8, (sc.col - 16) / 2), bhL = Math.max(3, b.pLocal * sc.span), byL = sc.h - sc.label - bhL;
          ctx.fillStyle = col; ctx.globalAlpha = baseAlpha * (b.hollow ? 0.09 : 0.30); ctx.fillRect(x + 7, by, bw, bh);
          ctx.globalAlpha = baseAlpha; ctx.fillStyle = col; ctx.fillRect(x + 7, by, bw, 2);
          ctx.fillStyle = pal.accent; ctx.globalAlpha = baseAlpha * 0.16; ctx.fillRect(x + 9 + bw, byL, bw, bhL);
          ctx.globalAlpha = baseAlpha; ctx.strokeStyle = pal.accent; ctx.lineWidth = 1.2; ctx.strokeRect(x + 9.5 + bw, byL + 0.5, bw - 1, bhL - 1);
          ctx.font = `600 10px ${pal.family}`; ctx.textAlign = 'center';
          ctx.fillStyle = pal.text; ctx.fillText(b.vText, x + 7 + bw / 2, by - 4);
          ctx.fillStyle = pal.accent; ctx.fillText(b.vLocalText, x + 9 + bw * 1.5, byL - 4);
        } else {
          ctx.fillStyle = col; ctx.globalAlpha = baseAlpha * (b.hollow ? 0.09 : 0.30);
          ctx.fillRect(x + 7, by, sc.col - 14, bh);
          ctx.globalAlpha = baseAlpha;
          ctx.fillStyle = col; ctx.fillRect(x + 7, by, sc.col - 14, 2);
          if (b.pinned) { ctx.strokeStyle = pal.text; ctx.lineWidth = 2; ctx.strokeRect(x + 6, by - 1, sc.col - 12, bh + 2); }
          ctx.font = `650 ${Math.min(20, Math.max(10, Math.floor((sc.col - 14) / (b.vText.length * 0.6))))}px ${pal.family}`; ctx.fillStyle = pal.text; ctx.textAlign = 'center';
          ctx.fillText(b.vText, x + sc.col / 2, by - 4);
        }
        ctx.globalAlpha = baseAlpha; ctx.fillStyle = pal.text;
        ctx.font = `600 12px ${pal.family}`; ctx.fillText(b.fam.slice(0, 10), x + sc.col / 2, sc.h - sc.label + 17);
        if (b.priced || b.local2) {
          const paired = b.priced && b.local2, pw = paired ? Math.max(8, (sc.col - 18) / 2) : sc.col - 22;
          const pxL = paired ? x + 8 : x + 11, pxR = paired ? pxL + pw + 2 : x + 11;
          ctx.font = `600 10px ${pal.family}`; ctx.textAlign = 'center';
          if (b.priced) {
            const ph = Math.max(2, b.q * sc.span2), py = sc.h - sc.base2 - ph;
            ctx.fillStyle = col; ctx.globalAlpha = baseAlpha * 0.22; ctx.fillRect(pxL, py, pw, ph);
            ctx.globalAlpha = baseAlpha; ctx.fillStyle = col; ctx.fillRect(pxL, py, pw, 2);
            ctx.fillStyle = pal.text; ctx.fillText(b.v2Text, pxL + pw / 2, py - 4);
          }
          if (b.local2) {
            const pl = Math.max(2, b.q2 * sc.span2), ply = sc.h - sc.base2 - pl;
            ctx.fillStyle = pal.accent; ctx.globalAlpha = baseAlpha * 0.16; ctx.fillRect(pxR, ply, pw, pl);
            ctx.globalAlpha = baseAlpha; ctx.strokeStyle = pal.accent; ctx.lineWidth = 1.2; ctx.strokeRect(pxR + 0.5, ply + 0.5, pw - 1, pl - 1);
            ctx.fillStyle = pal.accent; ctx.fillText(b.v2LocalText, pxR + pw / 2, ply - 4);
          }
        }
      } else {
        const y = sc.pad + i * sc.step - sc.scroll, bw = Math.max(3, b.p * sc.rowW);
        ctx.fillStyle = col; ctx.globalAlpha *= (b.hollow ? 0.09 : 0.30);
        ctx.fillRect(padL, y + 1.5, bw, sc.step - 3);
        ctx.globalAlpha = keeps && !keeps(b) ? 0.18 : (ringed && b.model !== ringed ? 0.6 : 1);
        ctx.font = `11.5px ${pal.family}`; ctx.fillStyle = pal.text; ctx.textAlign = 'left';
        ctx.fillText(b.fam, padL + 20, y + sc.step * 0.5 + 4);
        ctx.textAlign = 'right'; ctx.fillText(b.vText, vRight, y + sc.step * 0.5 + 4);
        ctx.fillStyle = pal.dim; ctx.fillText(b.sText, sRight, y + sc.step * 0.5 + 4);
      }
    }
    ctx.globalAlpha = 1;
    bs.dirty = false; bs.busy = false;
    stats.painted++; stats.ms += performance.now() - began;
    return false;
  }

  // Paint the large chart (or bars) first, then small thumbnails within a 6ms frame budget
  const BUDGET = 6;
  function tick(now) {
    raf = 0;
    stats.frames++;
    if (lastTick) {
      const d = now - lastTick;
      if (d > 2 && d < 50) { frameMs = measured ? frameMs + (d - frameMs) * 0.25 : d; measured = true; }
    }
    lastTick = now;
    const started = performance.now();
    let again = false;
    for (const [canvas, bs] of barScenes) {
      if (canvas._studio) continue;
      if (!canvas.isConnected) { barScenes.delete(canvas); continue; }
      if (!bs.dirty && !bs.busy) continue;
      if (canvas._gl) paintBarsGL(canvas, bs, now); else paintBars2D(canvas, bs, now);
      again ||= bs.busy;
    }
    for (const big of [true, false]) for (const [canvas, scene] of scenes) {
      if (canvas._studio) continue;
      if (!canvas.isConnected) { scenes.delete(canvas); watcher.unobserve(canvas); continue; }
      if (scene.big !== big || !scene.visible || (!scene.dirty && !scene.busy)) continue;
      if (!big && performance.now() - started > BUDGET) { again = true; continue; }
      if (canvas._gl) paintGL(canvas, scene, now); else paint2D(canvas, scene, now);
      again ||= scene.busy;
      if (big && !scene.busy && !scene.warmed && !scene.empty) {
        scene.warmed = true;
        warm(canvas, scene, colours(), night.matches, devicePixelRatio || 1);
      }
    }
    if (again) wake();
  }

  // ---- Deterministic Offline & Studio Rendering API (virtual clock + pluggable splines) ----
  const studio = {
    compileCurve,
    palette: paletteFor,
    createCanvas(w, h, dpr = 1) {
      const canvas = document.createElement('canvas');
      canvas._gl = GL.canUse();
      canvas._studio = true;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      return canvas;
    },
    mountScene(canvas, drawing, beforeDrawing = null) {
      const scene = drawing.scene;
      scene.visible = true; scene.dirty = true; scene.busy = false; scene.preview = null;
      const run = freshRun(scene);
      runs.set(scene, run);
      scenes.set(canvas, scene);
      if (beforeDrawing?.scene) {
        const old = beforeDrawing.scene;
        const oldRun = runs.get(old) ?? freshRun(old);
        const before = { scene: old, run: oldRun, t: 10 };
        const fakeHost = { firstElementChild: canvas };
        const prevSmooth = timing.smooth;
        timing.smooth = true;
        try { glide(fakeHost, before); } finally { timing.smooth = prevSmooth; }
        run.moving = true;
      }
      return { scene, run };
    },
    mountBars(canvas, scene, prevScene = null) {
      const itemsMap = new Map(), ghosts = [];
      let moving = false;
      if (prevScene && prevScene.items?.length && scene.items?.length && prevScene.vert === scene.vert) {
        const oldMap = new Map();
        for (const b of prevScene.items) oldMap.set(b.slug, { b, st: evalBarState(b, null, 10, prevScene) });
        const newSlugs = new Set(scene.items.map(b => b.slug));
        for (const b of scene.items) {
          const hit = oldMap.get(b.slug);
          if (!hit) { itemsMap.set(b.slug, { sPos: null, sH: null, sH2: null, sLbl: null, sB2: null, alpha: 1, born: true }); moving = true; continue; }
          const cur = hit.st, targetPos = b.i * scene.step;
          const targetH = scene.vert ? Math.max(3, b.p * scene.span) : Math.max(3, b.p * scene.rowW);
          const targetH2 = b.priced ? Math.max(2, b.q * scene.span2) : 0;
          const sPos = spNew(cur.pos, targetPos, 0, W_POS), sH = spBNew(cur.h, targetH, 0);
          const sH2 = (b.priced || hit.b.priced) ? spBNew(cur.h2, targetH2, 0) : null;
          const sLbl = spNew(cur.lbl, scene.label, 0, W_POS), sB2 = spNew(cur.b2, scene.base2, 0, W_POS);
          if (sPos || sH || sH2 || sLbl || sB2) moving = true;
          itemsMap.set(b.slug, { sPos, sH, sH2, sLbl, sB2, alpha: 1, born: false });
        }
        const viewSpan = prevScene.vert ? prevScene.w : prevScene.h;
        const visLo = prevScene.scroll - prevScene.step * 2, visHi = prevScene.scroll + viewSpan + prevScene.step * 2;
        for (const b of prevScene.items) {
          if (newSlugs.has(b.slug)) continue;
          const cur = oldMap.get(b.slug).st;
          if (cur.pos + prevScene.step < visLo || cur.pos > visHi) continue;
          ghosts.push({ b, pos: cur.pos, h: cur.h, h2: cur.h2, lbl: cur.lbl, b2: cur.b2, col: prevScene.col, step: prevScene.step, rowW: prevScene.rowW, pad: prevScene.pad, vert: prevScene.vert, alpha: 1, age0: 0 });
          moving = true;
        }
      } else {
        for (const b of scene.items) itemsMap.set(b.slug, { sPos: null, sH: null, sH2: null, sLbl: null, sB2: null, alpha: 1, born: false });
      }
      const bs = { canvas, scene, items: itemsMap, ghosts, moving, t0: 0, last: 0, propLast: 0, hovered: null, dirty: true, busy: moving };
      barScenes.set(canvas, bs);
      return bs;
    },
    renderSceneAt(canvas, ov) {
      const scene = scenes.get(canvas);
      if (!scene) return;
      if (canvas._gl) paintGL(canvas, scene, 0, ov);
      else paint2D(canvas, scene, 0, ov);
    },
    renderBarsAt(canvas, ov) {
      const bs = barScenes.get(canvas);
      if (!bs) return;
      if (canvas._gl) paintBarsGL(canvas, bs, 0, ov);
      else paintBars2D(canvas, bs, 0, ov);
    },
    disposeCanvas(canvas) {
      if (!canvas) return;
      scenes.delete(canvas);
      barScenes.delete(canvas);
      if (canvas._gl) {
        try { canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
      }
    },
  };

  return { mount, mountBars, scrollBars, hoverBar, barAt, places, glide, hot, lit, preview, refresh, timing, stats, trace, ease, frameMs: () => frameMs, studio };
})();
