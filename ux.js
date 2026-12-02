// Motion and feedback: what moves glides there, what changed flashes, a short message offers the way
// back, and hovering picks one model out of every chart. Nothing here changes which data is shown.
const UX = (() => {
  // Two settings, one switch: Smooth, or Instant (every change at once, nothing moves). It starts Smooth, whatever
  // the system's reduced-motion setting, and the switch is remembered. Durations match Paint.timing and CSS --fast / --move.
  const FAST = Paint.timing.fast, MOVE = Paint.timing.move, EASE = 'cubic-bezier(.16, .84, .24, 1)';
  let smooth = true;
  const setMotion = on => { smooth = Paint.timing.smooth = on; document.documentElement.dataset.motion = on ? 'smooth' : 'instant'; };
  const animate = (el, frames, options) => { if (smooth) return el.animate(frames, { easing: EASE, ...options }); };

  // Scatter & bar charts both live in Paint (linear-light WebGL2 multi-slice analytic motion blur + C1 spring physics).
  const places = drawing => drawing?.scene ? Paint.places(drawing.scene) : null;
  const glide = Paint.glide;

  function flash(el) {
    animate(el, [
      { boxShadow: '0 0 0 2px var(--accent)', backgroundColor: 'color-mix(in srgb, var(--accent) 35%, transparent)' },
      { boxShadow: '0 0 0 2px var(--accent)', offset: 0.35 },
      { boxShadow: '0 0 0 5px transparent', backgroundColor: 'transparent' },
    ], { duration: 2 * FAST / Paint.timing.speed });
  }

  let timer = 0;
  function toast(text, action, run) {
    const box = document.getElementById('toast');
    box.replaceChildren(text);
    if (action) {
      const button = Object.assign(document.createElement('button'), { className: 'b', textContent: action });
      button.onclick = () => { box.hidden = true; run(); };
      box.append(button);
    }
    box.hidden = false;
    animate(box, [{ opacity: 0, translate: '0 10px', filter: 'blur(3px)' }, { opacity: 1, translate: '0 0', filter: 'blur(0)' }], { duration: MOVE / Paint.timing.speed });
    clearTimeout(timer);
    const hide = () => {
      if (box.matches(':hover')) timer = setTimeout(hide, 1500); else box.hidden = true;
    };
    timer = setTimeout(hide, 5000);
  }

  const dismiss = () => { clearTimeout(timer); document.getElementById('toast').hidden = true; };
  const spotlight = keeps => { Paint.lit(keeps); };

  let shown = '';
  function trace(host, drawing, hit, { number, mark, tier } = {}) {
    const key = hit ? `${host.id} ${hit.slug}` : '';
    if (key === shown) return;
    shown = key;
    Paint.preview(null);
    Paint.hot(hit?.model ?? null);
    if (!hit || !drawing || drawing.compared || drawing.bars) return;
    const { area, sx, sy } = drawing;
    const efforts = drawing.every.filter(r => r.model === hit.model)
      .sort((a, b) => (a.effort ?? +a.reasoning) - (b.effort ?? +b.reasoning))
      .map(r => ({ r, x: area.l + sx.at(number(r, drawing.x)) * area.w, y: area.t + (1 - sy.at(number(r, drawing.y))) * area.h }))
      .filter(p => p.x >= area.l - 1 && p.x <= area.l + area.w + 1 && p.y >= area.t - 1 && p.y <= area.t + area.h + 1);
    if (efforts.length < 2) return;
    const { pair, shape } = mark(hit);
    Paint.preview(host, { pts: efforts.map(p => [p.x, p.y]), c: pair, shape, dim: true,
      tiers: efforts.filter(p => p.r !== hit && tier(p.r)).map(p => ({ x: p.x + 7, y: p.y + 13, text: tier(p.r) })) });
  }
  const forget = () => { shown = ''; };

  return { places, glide, flash, toast, dismiss, spotlight, trace, forget, setMotion, smooth: () => smooth };
})();
