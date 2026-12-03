// Injected before the page's own scripts (Playwright add_init_script). Pure measurement: nothing here changes what the page draws.
//   __perf.frames   one record per animation frame while __perf.on: { ts, t0, cpu (ms in rAF callbacks), cbs, drew, q: [timer queries] }
//   GPU time        EXT_disjoint_timer_query_webgl2 around the GL work of each frame (first draw/clear -> start of the next frame)
//   __perf.count    when set, every GL call is counted per frame (draws, instances, uploaded bytes, binds, ...): a separate pass,
//                   because counting itself costs CPU time
//   __perf.marks    input events: when they arrived and how long their handlers ran
(() => {
  if (window.__perf) return;
  const P = window.__perf = { on: false, count: false, frames: [], cur: null, last: -1, marks: [], longtasks: [], lastCb: 0, pending: [], fn: new Map(), t0: 0 };
  const now = () => performance.now();
  const raf = window.requestAnimationFrame.bind(window);
  P.detail = false;  // per-pass GPU timing: one timer query around every draw and clear, labelled by the program that ran
  const progLabels = new WeakMap();
  function labelOf(gl, name) {
    if (name === 'clear') return 'clear';
    const prog = gl.getParameter(gl.CURRENT_PROGRAM);
    let l = progLabels.get(prog);
    if (!l) {
      let src = '';
      try { for (const sh of gl.getAttachedShaders(prog)) src += gl.getShaderSource(sh); } catch {}
      l = src.includes('sdRoundRect') ? 'rect' : src.includes('sampleSprite') ? 'sprite' : src.includes('dashCDF') ? 'line' : src.includes('evalDot') ? 'dot' : src.includes('toSRGB') ? 'resolve' : src.includes('texelFetch') ? 'add' : 'other';
      progLabels.set(prog, l);
    }
    return l;
  }
  const TIME_ELAPSED = 0x88BF, DISJOINT = 0x8FBB, AVAIL = 0x8867, RESULT = 0x8866;  // QUERY_RESULT_AVAILABLE, QUERY_RESULT

  function endFrame() {
    const f = P.cur;
    if (!f) return;
    for (const s of f.qs) if (!s.ended) { s.ended = true; try { s.gl.endQuery(TIME_ELAPSED); } catch {} }
    P.frames.push(f);
    P.cur = null;
  }
  function poll() {
    // resolve finished timer queries (a result is ready a frame or two after its commands ran)
    for (const f of P.frames) {
      if (!f.pend) continue;
      let left = 0;
      for (const d of f.det) {
        if (d.done) continue;
        try {
          if (!d.gl.getQueryParameter(d.q, AVAIL)) { left++; continue; }
          d.done = true; d.ns = d.gl.getQueryParameter(d.q, RESULT); d.gl.deleteQuery(d.q);
        } catch { d.done = true; }
      }
      for (const s of f.qs) {
        if (s.done) continue;
        try {
          const gl = s.gl;
          if (!gl.getQueryParameter(s.q, AVAIL)) { left++; continue; }
          s.done = true;
          if (gl.getParameter(DISJOINT)) f.disjoint = true; else f.gpuNs = (f.gpuNs || 0) + gl.getQueryParameter(s.q, RESULT);
          gl.deleteQuery(s.q);
        } catch { s.done = true; }
      }
      if (!left) f.pend = false;
    }
  }
  window.requestAnimationFrame = cb => raf(ts => {
    P.lastCb = now();
    if (!P.on) return cb(ts);
    const t0 = now();
    if (ts !== P.last) {
      endFrame();
      poll();
      P.last = ts;
      P.cur = { ts, t0, cpu: 0, cbs: 0, drew: false, qs: [], det: [], pend: false, gl: P.count ? {} : null };
    }
    const f = P.cur;
    try { cb(ts); } finally { f.cpu += now() - t0; f.cbs++; }
  });

  // GPU timer: one query per context per frame, begun at the first draw or clear
  const proto = window.WebGL2RenderingContext?.prototype;
  if (proto) {
    const wrap = (name, fn) => { const o = proto[name]; if (!o) return; proto[name] = function (...a) { return fn.call(this, o, a); }; };
    const begin = gl => {
      const f = P.cur;
      if (!f) return;
      f.drew = true;
      if (f.qs.some(s => s.gl === gl)) return;
      try {
        gl.__ext ??= gl.getExtension('EXT_disjoint_timer_query_webgl2');
        if (!gl.__ext) return;
        const q = gl.createQuery();
        gl.beginQuery(TIME_ELAPSED, q);
        const s = { gl, q, done: false, ended: false };
        f.qs.push(s);
        f.pend = true;
        // end it as soon as the callback that drew has returned: the commands the page itself queued are all there is to time (ending it at the
        // next frame would also time whatever the compositor ran on the same device in between)
        queueMicrotask(() => { if (!s.ended) { s.ended = true; try { gl.endQuery(TIME_ELAPSED); } catch {} } });
      } catch {}
    };
    for (const name of ['drawArrays', 'drawArraysInstanced', 'clear']) {
      wrap(name, function (o, a) {
        if (P.on && P.cur && P.detail) {
          const f = P.cur, gl = this;
          f.drew = true;
          gl.__ext ??= gl.getExtension('EXT_disjoint_timer_query_webgl2');
          const l = labelOf(gl, name), q = gl.createQuery();
          gl.beginQuery(TIME_ELAPSED, q);
          const r = o.apply(gl, a);
          gl.endQuery(TIME_ELAPSED);
          f.det.push({ gl, q, l, n: name === 'drawArraysInstanced' ? a[3] : 0, done: false });
          f.pend = true;
          return r;
        }
        if (P.on && P.cur) {
          begin(this);
          const g = P.cur.gl;
          if (g) {
            g[name] = (g[name] || 0) + 1;
            if (name === 'drawArraysInstanced') g.instances = (g.instances || 0) + a[3];
            else if (name === 'drawArrays') g.fullDraws = (g.fullDraws || 0) + (a[2] === 4 ? 1 : 0);
          }
        }
        return o.apply(this, a);
      });
    }
    // counters (only in a counting pass)
    const bytesOf = x => (x == null ? 0 : typeof x === 'number' ? x : x.byteLength ?? (x.width && x.height ? x.width * x.height * 4 : 0));
    const counted = ['bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'bindFramebuffer', 'useProgram', 'bindTexture', 'bindVertexArray', 'bindBuffer',
      'uniform1f', 'uniform2f', 'uniform3fv', 'uniform4fv', 'uniform1i', 'enable', 'disable', 'blendFunc', 'viewport', 'readPixels', 'finish', 'flush', 'getError', 'getParameter', 'createTexture', 'createBuffer', 'pixelStorei', 'scissor'];
    // detail pass: uploads are timed like draws (label "up:<call>"), since a frame's GPU time is not only its draws
    for (const name of ['texSubImage2D', 'texImage2D', 'bufferSubData', 'bufferData']) {
      wrap(name, function (o, a) {
        if (P.on && P.cur && P.detail) {
          const f = P.cur, gl = this;
          gl.__ext ??= gl.getExtension('EXT_disjoint_timer_query_webgl2');
          const q = gl.createQuery();
          gl.beginQuery(TIME_ELAPSED, q);
          const r = o.apply(gl, a);
          gl.endQuery(TIME_ELAPSED);
          f.det.push({ gl, q, l: 'up:' + name, n: 0, done: false });
          f.pend = true;
          return r;
        }
        return o.apply(this, a);
      });
    }
    for (const name of counted) {
      wrap(name, function (o, a) {
        if (P.count && P.on && P.cur) {
          const g = P.cur.gl;
          g[name] = (g[name] || 0) + 1;
          if (name === 'bufferData') g.bufBytes = (g.bufBytes || 0) + bytesOf(a[1]);
          else if (name === 'bufferSubData') g.bufBytes = (g.bufBytes || 0) + bytesOf(a[2]);
          else if (name === 'texSubImage2D' || name === 'texImage2D') g.texCalls = (g.texCalls || 0) + 1;
        }
        return o.apply(this, a);
      });
    }
  }

  // inputs: when they came and how long their handlers took (the page's handlers run between our capture and bubble listeners)
  for (const type of ['click', 'keydown', 'pointerup', 'pointerdown']) {
    let t = 0;
    addEventListener(type, () => { t = now(); }, true);
    addEventListener(type, e => { if (P.on) P.marks.push({ type, t0: t, dt: now() - t, key: e.key }); }, false);
  }
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) P.longtasks.push({ t: e.startTime, d: e.duration }); }).observe({ entryTypes: ['longtask'] }); } catch {}

  // Wrap page functions (global function declarations or members of an object) to total their time: a profiling pass.
  P.wrap = (obj, name, label = name) => {
    const o = obj[name];
    if (typeof o !== 'function' || o.__w) return;
    const rec = P.fn.get(label) ?? P.fn.set(label, { n: 0, total: 0, max: 0, all: [] }).get(label);
    const w = function (...a) { const t = now(); try { return o.apply(this, a); } finally { const d = now() - t; if (P.on) { rec.n++; rec.total += d; if (d > rec.max) rec.max = d; rec.all.push(d); } } };
    w.__w = true;
    obj[name] = w;
  };

  P.start = (count = false, detail = false) => {
    P.detail = detail;
    P.frames = []; P.cur = null; P.last = -1; P.marks = []; P.longtasks = []; P.count = count; P.t0 = now();
    for (const r of P.fn.values()) { r.n = 0; r.total = 0; r.max = 0; r.all = []; }
    P.on = true;
  };
  P.stop = async () => {
    endFrame();
    P.on = false;
    for (let i = 0; i < 60 && P.frames.some(f => f.pend); i++) { await new Promise(r => setTimeout(r, 30)); poll(); }
    const out = P.frames.map(f => ({ det: f.det.map(d => ({ l: d.l, n: d.n, ms: d.ns != null ? d.ns / 1e6 : null })), ts: f.ts, t0: f.t0, cpu: f.cpu, cbs: f.cbs, drew: f.drew, gpu: f.gpuNs != null ? f.gpuNs / 1e6 : null, dis: !!f.disjoint, gl: f.gl }));
    return { frames: out, marks: P.marks, longtasks: P.longtasks, fn: Object.fromEntries([...P.fn].map(([k, r]) => [k, { n: r.n, total: r.total, max: r.max, all: r.all }])), t0: P.t0, t1: now() };
  };

  // Deterministic pan: drives scrollLeft from inside the frame loop (one step per frame), bouncing end to end.
  P.pan = (frames, step) => new Promise(res => {
    const box = document.getElementById('bars');
    let i = 0, x = box.scrollLeft, dir = 1;
    const far = () => box.scrollWidth - box.clientWidth;
    const f = () => {
      x += dir * step;
      if (x > far()) { x = far(); dir = -1; } else if (x < 0) { x = 0; dir = 1; }
      box.scrollLeft = x;
      if (++i < frames) requestAnimationFrame(f); else res({ far: far(), at: box.scrollLeft });
    };
    requestAnimationFrame(f);
  });
  P.idleFor = ms => P.lastCb && now() - P.lastCb > ms;
})();
