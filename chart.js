// One scatter plot as a scene of pixel geometry (paint.js draws it on a canvas), plus what hover and zoom need.
// Marks are still SVG where they sit beside a name (glyph). No dependencies.
const Chart = (() => {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const short = v => Math.abs(v) >= 1e9 ? +(v / 1e9).toPrecision(3) + 'B' : Math.abs(v) >= 1e6 ? +(v / 1e6).toPrecision(3) + 'M'
    : Math.abs(v) >= 1e4 ? +(v / 1e3).toPrecision(3) + 'k' : String(+v.toPrecision(3));
  // "Oct 26", worked out by hand: setting up an Intl formatter costs milliseconds before the first chart can draw
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthYear = v => { const t = new Date(v); return `${MONTHS[t.getUTCMonth()]} ${String(t.getUTCFullYear() % 100).padStart(2, '0')}`; };
  const TICK = {
    '%': v => short(v * 100) + '%', $: v => '$' + short(v), s: v => short(v) + 's', x: v => short(v) + 'x',
    b: v => v >= 1e3 ? short(v / 1e3) + 'T' : short(v) + 'B',
    F: v => v ? v.toExponential().replace('e+', 'e') : '0',  // every digit a tick needs: 2.5e26 is not 3e26
    d: monthYear,
  };
  // What it takes to go from one dot to another on the axis `c`: "+$0.42", "−12s", "+3.1 pts", "+4 mo". A cost or a time also says how
  // many times as much (as "×2.3", or "×0.43" when it is less), since that is how a price is compared.
  const signed = (d, c) => {
    const a = Math.abs(d), s = a === 0 ? '±' : d < 0 ? '−' : '+';
    if (c.f === 'd') { const days = a / 864e5; return s + (days >= 60 ? +(days / 30.44).toPrecision(2) + ' mo' : Math.round(days) + ' d'); }
    if (c.f === '%') return s + short(a * 100) + ' pts';
    if (c.f === 'n') return s + short(a) + ' pts';
    return s + (TICK[c.f] || short)(+a.toPrecision(a < 100 ? 2 : 3));
  };
  const times = (from, to, c) => c.f !== '$' && c.f !== 's' || !(from > 0 && to > 0) || Math.abs(Math.log(to / from)) < 0.05 ? '' : ` (×${+(to / from).toPrecision(2)})`;
  const deltaParts = (a, b, x, y) => [`${signed(b.x - a.x, x)}${times(a.x, b.x, x)}`, `${signed(b.y - a.y, y)}${times(a.y, b.y, y)}`];
  const deltaText = (a, b, x, y) => deltaParts(a, b, x, y).join(' · ');
  // day first, so "27 Oct" is not read as October 2027; only a span of a few weeks needs it, so its formatter waits until then
  let dayMonth;
  const dayText = v => (dayMonth ??= new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })).format(v);
  const tickText = (v, c) => v === 0 && c.free ? 'free' : (TICK[c.f] || short)(v);

  function linearTicks(lo, hi, n) {
    const raw = (hi - lo) / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), r = raw / p;
    const step = p * (r >= 7 ? 10 : r >= 3.5 ? 5 : r >= 2.25 ? 2.5 : r >= 1.5 ? 2 : 1), out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toPrecision(12));
    return out;
  }

  // Dates tick on the first of a month, every 1, 2, 3 or 6 months or whole years, so no label repeats.
  // A span too short for two of those ticks on whole days.
  function dateTicks(lo, hi, n) {
    const months = (hi - lo) / (30.44 * 864e5), step = [1, 2, 3, 6, 12, 24, 60].find(s => months / s <= n + 1) ?? 120;
    const first = new Date(lo), out = [];
    for (let m = Math.ceil((first.getUTCFullYear() * 12 + first.getUTCMonth()) / step) * step; ; m += step) {
      const at = Date.UTC(Math.floor(m / 12), m % 12, 1);
      if (at > hi) break;
      if (at >= lo) out.push(at);
    }
    if (out.length > 1) return out;
    const days = linearTicks(lo / 864e5, hi / 864e5, n).filter(Number.isInteger).map(day => day * 864e5);
    return Object.assign(days, { text: dayText });
  }

  function logTicks(lo, hi, n) {
    let out = [];
    for (const steps of [[1, 2, 5], [1, 3], [1]]) {
      out = [];
      for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++)
        for (const m of steps) { const v = +(m * 10 ** e).toPrecision(12); if (v >= lo && v <= hi) out.push(v); }
      if (out.length <= n + 1) break;
    }
    // a range inside one decade (ECI 145 to 175) has no 1-2-5 value: its nice linear values still sit at their log place
    return out.length > 1 ? out.filter((_, i) => i % Math.ceil(out.length / (n + 1)) === 0) : linearTicks(lo, hi, n);
  }

  // The toe: a linear axis with one gentle, fixed bend, a little more room at the low end and a little less at the high end, so a
  // crowded low end (free, on a price axis) opens up and nothing is cut off, folded or left out. The bend is a curve of where a
  // value lies along the axis, t (0 at the low end, 1 at the high end): ln(1 + b t) / ln(1 + b). With b = 3 the slope is 2.16 at the
  // low end and 0.54 at the high end, so the low end has four times the room of the high end (0.87 in the middle). b = 1, twice the room,
  // was too gentle: the warp could not be seen on the chart or in its strip (alpha 26 to 63%, LOG's 5 to 100%); b = 3 gives 13 to 87%.
  // It never looks at the data. The same curve goes over the range a linear axis would have on that chart (so the Edge outliers fit
  // that narrows a linear axis narrows a toe the same way, and a chart changes shape with its filters only as a linear one does).
  // The first toe took the frontier's range for a body, blended its bend with where the dots pile up and rolled the ends off in a
  // log; it was tuned against the frontier's end and the gaps in it, differed on every chart and every filter, and its strip was
  // a row of blotches. Past the axis (a far dot) the curve goes on: logarithmic above, and a straight line of the low end's slope below.
  const TOE = { bend: 3 };
  const bendOf = () => {
    const b = TOE.bend, k = Math.log1p(b), s0 = b / k;  // s0: the slope at the low end
    return {
      to: t => t < 0 ? s0 * t : Math.log1p(b * t) / k,
      from: u => u < 0 ? u / s0 : Math.expm1(u * k) / b,
      slope: t => t < 0 ? s0 : b / ((1 + b * t) * k),
    };
  };

  // Maps a value to 0..1. `want` is 'lin', 'log' or 'toe'; `mode` says what the axis really is, since a log needs values that
  // are not negative and a toe, like a linear axis, is not for dates.
  // On a log axis zeros (free plans) sit left of the smallest paid value.
  // A date has no zero, and the log of a calendar date is nearly a straight line, so LOG on a date axis is the log of the time
  // before the newest date: the latest releases, where there are most, get the room, and the oldest are folded together. The newest
  // itself (no time before it) sits at the right end, as a zero sits at the left end of a log axis.
  const AGE = [1, 2, 3, 7, 14, 30, 61, 91, 183, 365, 730, 1826, 3652].map(d => d * 864e5);
  const ageText = ms => { const d = ms / 864e5; return '−' + (d < 14 ? `${Math.round(d)}d` : d < 60 ? `${Math.round(d / 7)}w` : d < 700 ? `${Math.round(d / 30.44)}mo` : `${+(d / 365.25).toFixed(1)}y`); };
  // The data's own range always runs from `l` to `1 - r` of the axis (before a far dot's room, `zl` and `zr`, which is taken off each
  // end after the padding): the padding is in the axis's own length, not the data's, so a toe's bend never stretches it (it did, at the
  // low end: a 4% pad of the data became 7.3% of the width, space wasted exactly where the toe wants the room for the dots).
  // A zoom takes no padding. Default: 3.7% of the axis, the same as a 4% pad of the data on a linear one.
  const PAD = 0.04 / 1.08;
  function scale(values, want, zoom, dates, room) {
    const newest = dates && want === 'log' ? Math.max(...values) : 0, ages = newest ? values.map(v => newest - v).filter(a => a > 0) : [];
    const age = ages.length ? { newest, floor: Math.min(...ages) / 2 } : null;
    const log = !dates && want === 'log' && values.every(v => v >= 0) && values.some(v => v > 0), toe = want === 'toe' && !dates ? bendOf() : null;
    const least = log ? Math.min(...values.filter(v => v > 0)) : 0;
    const to = age ? v => -Math.log10(Math.max(age.newest - v, age.floor)) : log ? v => Math.log10(Math.max(v, least / 2)) : v => v;
    const from = age ? u => age.newest - 10 ** -u : log ? u => 10 ** u : u => u;
    let lo, hi;
    if (zoom) [lo, hi] = zoom.map(to);
    else {
      lo = values.reduce((a, v) => Math.min(a, to(v)), Infinity);
      hi = values.reduce((a, v) => Math.max(a, to(v)), -Infinity);
      if (!(hi > lo)) { const d = Math.abs(hi) * 0.04 || 0.04; lo -= d; hi += d; }  // one value alone
    }
    const zero = log && values.includes(0);
    const { l: padL = PAD, r: padR = PAD, zl = 0, zr = 0 } = zoom ? {} : room ?? {};
    // A toe axis (the only one) may have a TAIL: the dots far past the frontier's end, which it does not need an arrow for. The body
    // (the bend, over the data's own range) ends where the tail begins, `share` of the axis from the end, and the tail goes on from there
    // as a log of the distance past the body, in lengths of the body (the `away` of the far dots), so the farthest dot is at the end and
    // a tenth of a length past it is not lost beside ten.
    const tailTop = toe && !zoom && room?.tail > hi ? room.tail : 0, share = tailTop ? room.share : 0;
    const [from0, to1] = [(zoom ? 0 : padL) + zl, 1 - (zoom ? 0 : padR) - zr - share];  // where the data's own range lies on the axis, 0..1
    const TAIL_K = 10, tailLen = tailTop ? Math.log1p(TAIL_K * (tailTop - hi) / (hi - lo)) : 1;
    const line = v => (to(v) - lo) / (hi - lo), bend = toe ? v => toe.to(line(v)) : line;
    const at = v => tailTop && v > hi ? to1 + share * Math.log1p(TAIL_K * (v - hi) / (hi - lo)) / tailLen : from0 + (to1 - from0) * bend(v);
    const back = t => tailTop && t > to1 ? lo + (hi - lo) * (1 + Math.expm1((t - to1) / share * tailLen) / TAIL_K)
      : lo + (toe ? toe.from((t - from0) / (to1 - from0)) : (t - from0) / (to1 - from0)) * (hi - lo);  // the axis's 0..1 to a value in `to` terms
    const [seenLo, seenHi] = [back(zl), back(1 - zr)];  // what the ticks may name: the axis but for a far dot's room
    // a toe axis has the ticks a linear one would, but its high end is up to 0.72 as roomy, so a tick closer to the last than
    // 0.6 of the gap the count asks for is left out
    const toeTicks = n => {
      const out = [];
      let last = -Infinity;
      for (const v of linearTicks(seenLo, tailTop ? hi : seenHi, n)) { const p = at(v); if (p - last >= 0.6 / Math.max(1, n)) { out.push(v); last = p; } }
      if (tailTop) {  // round values along the tail, a label apart
        const steps = [];
        for (let e = Math.floor(Math.log10(Math.max(1e-9, (tailTop - hi) / 100))); e <= Math.ceil(Math.log10(tailTop)); e++) for (const f of [1, 2, 5]) steps.push(+(f * 10 ** e).toPrecision(12));
        for (const v of steps.filter(v => v > hi && v < tailTop).sort((a, b) => a - b)) { const p = at(v); if (p < 1 - padR && p - last >= 0.9 / Math.max(1, n)) { out.push(v); last = p; } }
      }
      return out;
    };
    // a date axis on LOG ticks at whole spans of time before the newest (a week, a month, a year), named by how long before it
    const ageTicks = n => {
      const out = [];
      let last = -Infinity;
      for (const span of AGE) {
        const v = age.newest - span, p = at(v);
        if (p < zl || p > 1 - zr || Math.abs(p - last) < 0.7 / Math.max(1, n)) continue;
        out.push(v); last = p;
      }
      return Object.assign(out.reverse(), { text: v => ageText(age.newest - v) });
    };
    return {
      mode: log || age ? 'log' : toe ? 'toe' : 'lin', log: log || !!age, at, inv: t => from(back(t)), span: [from0, to1],  // `span`: where the data's own range lies
      ticks: n => age ? ageTicks(n) : toe ? toeTicks(n) : log ? [...(zero ? [0] : []), ...logTicks(Math.max(from(seenLo), zero ? least * 0.8 : 0), from(seenHi), n)] : (dates ? dateTicks : linearTicks)(seenLo, seenHi, n),
    };
  }

  // How each scale spreads one axis's values, as a ramp of colour for the little strip under its switch: for each stretch of the
  // axis, how much room a step of the data gets there, compared with the typical stretch of that scale (its median). A stretch
  // that gets less (what is squeezed) is inked darker, one that gets more is fainter, and where the scale is linear it is one
  // flat tint: so LIN is flat, LOG a steep one (fainter at the low end, darker where the data is squeezed), and TOE a bump (faint at both ends, darkest in the middle: the user reads a toe that way, and it is not measured from the axis). `null` where the axis
  // cannot take that scale. Each is the colour stops of a gradient, for the caller to give a direction.
  const RAMP = { stops: 24, light: 0.05, flat: 0.4, dark: 1 };  // the ink of a stretched step, a flat one and a squeezed one: far apart, since the strip is a hairline
  function ramp(values, zoom, dates) {
    const e = 0.5 / RAMP.stops;
    const tint = m => {  // 0 for a flat step: more room is fainter, less darker, and a factor of about two and a half either way is as far as it goes
      const c = Math.max(-1, Math.min(1, Math.log2(m) / 1.25)), alpha = c >= 0 ? RAMP.flat - (RAMP.flat - RAMP.light) * c : RAMP.flat + (RAMP.dark - RAMP.flat) * -c;
      return `color-mix(in srgb, currentColor ${(alpha * 100).toFixed(0)}%, transparent)`;
    };
    const one = mode => {
      const s = scale(values, mode, zoom, dates, { l: 0, r: 0 });  // the data's own range, whatever room the chart leaves round it
      if (s.mode !== mode) return null;
      if (mode === 'lin') return `${tint(1)}, ${tint(1)}`;
      if (mode === 'toe') {  // the toe's bend is fixed, so its strip is a fixed shape: black at both ends, hot in the middle, as a toe curve is read (the ends give way, the middle holds)
        return Array.from({ length: RAMP.stops + 1 }, (_, i) => {
          const p = i / RAMP.stops, alpha = RAMP.light + (RAMP.dark - RAMP.light) * Math.sin(Math.PI * p);
          return `color-mix(in srgb, currentColor ${(alpha * 100).toFixed(0)}%, transparent) ${(p * 100).toFixed(1)}%`;
        }).join(',');
      }
      const room = Array.from({ length: RAMP.stops + 1 }, (_, i) => {  // room per step of the data at each stop (the slope of the axis)
        const p = i / RAMP.stops, lo = Math.max(0, p - e), hi = Math.min(1, p + e), dv = s.inv(hi) - s.inv(lo);
        return dv > 0 ? (hi - lo) / dv : 0;  // no step of the data fits (the end of a fold, past which the axis is infinite): as squeezed as it gets
      });
      const typical = room.filter(r => r > 0).sort((p, q) => p - q)[Math.floor(room.length / 2)] || 1;
      return room.map((r, i) => `${tint(r / typical)} ${(i / RAMP.stops * 100).toFixed(1)}%`).join(',');
    };
    return { lin: one('lin'), log: one('log'), toe: one('toe') };
  }

  // Non-dominated points. xs and ys are +1 where higher is better and -1 where lower is.
  function frontier(points, xs, ys) {
    let best = -Infinity;
    return [...points].sort((a, b) => (b.x - a.x) * xs || (b.y - a.y) * ys)
      .filter(p => p.y * ys > best && (best = p.y * ys, true))
      .sort((a, b) => a.x - b.x);
  }

  // Tukey's outer fences: further than three interquartile ranges below the first quartile or above the
  // third is an "extreme outlier" (NIST e-Handbook 7.1.6). They are taken the way the axis is drawn: on
  // the logarithms when it is log, where a free plan's zero has none and stays. Too few values, or a
  // middle half with no width, leave nothing out.
  function fences(values, log) {
    const to = log ? Math.log10 : v => v;
    const sorted = values.filter(v => !log || v > 0).map(v => to(v)).sort((a, b) => a - b);
    const quartile = p => {
      const at = (sorted.length - 1) * p, i = Math.floor(at);
      return sorted[i] + (at - i) * ((sorted[i + 1] ?? sorted[i]) - sorted[i]);
    };
    const first = quartile(0.25), third = quartile(0.75), span = 3 * (third - first);
    if (sorted.length < 8 || !(span > 0)) return () => true;
    return v => log && v <= 0 || to(v) >= first - span && to(v) <= third + span;
  }

  // ---- marks ----
  // Each shape as corners for r = 1, every one with a circle's area (pi), so none looks heavier.
  const turn = (n, radius, from) => Array.from({ length: n }, (_, i) => {
    const a = from + i * 2 * Math.PI / n, d = typeof radius === 'number' ? radius : radius(i);
    return [d * Math.cos(a), d * Math.sin(a)];
  });
  const arm = Math.sqrt(Math.PI / 5), thin = arm / 2, long = arm * 1.5;  // a plus is five squares of side `arm`
  const plus = [[-thin, -long], [thin, -long], [thin, -thin], [long, -thin], [long, thin], [thin, thin],
    [thin, long], [-thin, long], [-thin, thin], [-long, thin], [-long, -thin], [-thin, -thin]];
  const star = Math.sqrt(Math.PI / (2.5 * Math.sin(Math.PI / 5)));  // its inner corners at half the outer radius
  // A triangle must never point along an axis: it would read as an arrow, like the ones on far outliers. Its corners are 120
  // degrees apart, so the best any turn can do is keep all three 15 degrees from every axis, which is what TILT does. The two
  // turn opposite ways so that neither has a corner within 45 degrees of the right-hand axis, where those arrows point.
  const TILT = Math.PI / 12, three = Math.sqrt(4 * Math.PI / (3 * Math.sqrt(3)));
  const CORNERS = {
    circle: null,
    square: turn(4, Math.sqrt(Math.PI / 2), Math.PI / 4),
    triangle: turn(3, three, -Math.PI / 2 + TILT),
    diamond: turn(4, Math.sqrt(Math.PI / 2), -Math.PI / 2),
    down: turn(3, three, Math.PI / 2 - TILT),
    plus,
    cross: plus.map(([x, y]) => [(x - y) * Math.SQRT1_2, (x + y) * Math.SQRT1_2]),
    star: turn(10, i => i % 2 ? star / 2 : star, -Math.PI / 2),
  };
  const SHAPES = Object.keys(CORNERS);
  // What is far from the frontier (see draw): the padding round it, and the room a dot has past its end before it is far. There is no
  // limit to how many dots are far, and no least share of the data's length the frontier must be: the frontier is the filter, and
  // everything past its last dot is beaten by it. A least share (0.3) left 145 of the 250 Sub $/task charts unfitted (FrontierCode 2.0's
  // frontier is 17% of the length, all its other models dearer and beaten), and a budget of the dots that may be far (a fifth, then a
  // third) kept the nearer beaten ones in and the frontier short of the right: Briefcase Elo's ended at 40% of the width, 36 of 109 dots far.
  const REACH = { pad: 0.025, slack: 0.02 };
  const TAIL = 0.2;  // the share of a toe axis that its tail (the dots far past the frontier) has
  // A far outlier says so with one arrow, the same on every dot: a shaft and an open head (stroked, so it reads as an arrow and not as
  // a triangle), pointing out of the chart. It sits in a strip of room kept for the far dots at that end of the frame, unshaded and
  // without ticks of its own, and how far off it is is said by where it sits there, never by its arrow: the farther the dot, the
  // nearer the page's edge (see draw).
  const ARROW = {
    gap: 1.8,  // from the dot's rim to the arrow's tail
    length: (away, big) => big ? 11 : 5,  // tail to tip, the same for every dot
  };
  const reach = shape => CORNERS[shape] ? Math.max(...CORNERS[shape].map(([x, y]) => Math.hypot(x, y))) : 1;
  const DASHES = ['none', '7 3', '2 3', '9 3 2 3', '14 4', '4 2', '9 3 2 3 2 3', '1 3'];
  const outline = (shape, x, y, r) => CORNERS[shape]
    ? 'M' + CORNERS[shape].map(([u, v]) => `${(x + u * r).toFixed(2)} ${(y + v * r).toFixed(2)}`).join('L') + 'Z'
    : `M${(x - r).toFixed(2)} ${y.toFixed(2)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  // one mark as SVG: `m` is {color, shape, hollow}
  const path = (m, x, y, r, kind = '', data = '') =>
    `<path class="dot${kind}${m.hollow ? ' hollow' : ''}"${data} d="${outline(m.shape, x, y, +r.toFixed(2))}" style="--c:${m.color}"/>`;
  // the same mark beside a name, with a stretch of its line when asked
  const glyph = (m, line) => `<svg class="glyph" width="${line ? 22 : 12}" height="12" aria-hidden="true">`
    + (line ? `<path class="effort" d="M0 6H22" style="stroke:${m.color};stroke-dasharray:${m.dash}"/>` : '')
    + path(m, line ? 11 : 6, 6, 4.4 / Math.sqrt(reach(m.shape))) + '</svg>';

  // A dot is as large as it can be without its outline covering the nearest other dot's centre, never
  // above its usual size nor below a floor that keeps its shape readable: for a neighbour d px away,
  // r * reach + stroke / 2 + half a pixel of clear space <= d.
  // Sorted along x, each dot looks outward only while a neighbour could still be nearer than the best found.
  function fit(dots) {
    const along = [...dots].sort((a, b) => a.px - b.px);
    along.forEach((dot, i) => {
      let near = Infinity;  // squared
      const look = other => near = Math.min(near, (other.px - dot.px) ** 2 + (other.py - dot.py) ** 2);
      for (let j = i - 1; j >= 0 && (dot.px - along[j].px) ** 2 < near; j--) look(along[j]);
      for (let j = i + 1; j < along.length && (along[j].px - dot.px) ** 2 < near; j++) look(along[j]);
      dot.r = Math.max(dot.floor, Math.min(dot.size, (Math.sqrt(near) - dot.stroke / 2 - 0.5) / dot.reach));
    });
  }

  // Where a label may sit around its dot, as [side, dy]: side 0 starts at the dot, 1 ends at it,
  // 0.5 is centred on it. Family labels have more places to go, because every dot wants one.
  const SPOTS = [[0, -6], [1, -6], [0, 14], [1, 14], [0.5, -11], [0.5, 19]];
  const FAMILY_SPOTS = [[0, 4], [1, 4], [0.5, -9], [0.5, 17], [0, -7], [1, -7], [0, 15], [1, 15], [0.5, -21], [0.5, 29]];
  const NEAR = [[0, 4], [1, 4], ...SPOTS, [0.5, -9], [0.5, 17]];
  // further out, joined to the dot by a thin leader; only the strongest models are worth one
  const LED = [[0, -18, 16], [1, -18, 16], [0, 27, 16], [1, 27, 16], [0, -32, 12], [1, -32, 12], [0, 41, 12], [1, 41, 12]];
  const LEADS = 12;
  // a far outlier's name goes on the side of its dot away from its arrow, level with it and nowhere else: a name above or below
  // its dot, among the dozens in the strip, was a name nobody could tell the dot of (Muse Wonder), so it goes unsaid instead
  const AGAINST = [[1, 4]], WITH = [[0, 4]];
  const byEffort = (a, b) => (a.r.effort ?? +a.r.reasoning) - (b.r.effort ?? +b.r.reasoning) || a.x - b.x;

  // Boxes in a grid of cells, so asking whether one overlaps any takes a look at the few that are near, not at every dot
  const CELL = 40;
  function boxes() {
    const cells = new Map(), span = b => [Math.floor(b[0] / CELL), Math.floor(b[2] / CELL), Math.floor(b[1] / CELL), Math.floor(b[3] / CELL)];
    return {
      add(b) {
        const [i0, i1, j0, j1] = span(b);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = i * 8192 + j, c = cells.get(k); if (c) c.push(b); else cells.set(k, [b]); }
      },
      hits(b) {
        const [i0, i1, j0, j1] = span(b);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
          const c = cells.get(i * 8192 + j);
          if (c) for (const o of c) if (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) return true;
        }
        return false;
      },
    };
  }

  // `every` holds all effort levels. The frontier is taken over all of them and is always drawn;
  // `keep` says which other dots show. `mark(row)` is {pair, inkPair, shape, hollow, dash}: a colour for the light
  // page and one for the dark. With `compare`
  // the chart compares families instead: every dot shows, each family's efforts are joined and named,
  // and there is no frontier.
  function draw({ points: every, keep, w, h, margin: m, x, y, mode, zoom, big, show, pins, mark, compare, api, localTwins }) {
    // Over time the frontier is each new record, so there the earlier date is the better one. Two scores on
    // one scale (a domain ECI against ECI) have no trade-off between them: they get a line of equality instead.
    const twin = !!x.scale && x.scale === y.scale, way = c => c.low || c.f === 'd' ? -1 : 1;
    const front = compare || twin ? [] : frontier(every, way(x), way(y)), onFront = new Set(front);
    const points = every.filter(p => onFront.has(p) || keep(p.r)), edge = new Map(), tail = new Set();
    // A far outlier is still drawn: it sits in the room kept for it at the end of the chart that it lies beyond, with one arrow, and it
    // does not stretch the chart. Only the horizontal axis is treated so: the vertical one keeps
    // its origin and every dot. The chart is for the frontier, so while it is shown the axis is fitted to it, with
    // REACH.pad of the axis either side of it (less the far dots' room), and a dot that is not on it and lies past either
    // end of it (by more than REACH.slack of its length) is far, however many there are: everything past the frontier's last dot is
    // beaten by it, however little of the data's length the frontier is, so the frontier is the filter.
    // If the frontier is not shown (or has fewer than three dots), a dot past Tukey's outer fences is far instead. This holds for a
    // toe axis as for a linear one: the toe is a bend over the range that is left. The frontier itself is never far. `edge` has each far dot's way out as [across, down, how far
    // off it is]. Pinned dots, and a zoomed chart, show everything where it is.
    let focus = false;
    if ((show.trim || mode.x === 'toe') && !compare && !zoom && x.f !== 'd') {  // a toe axis always fits the frontier: that is what it is for
      const values = points.map(p => p.x), logged = mode.x === 'log' && values.every(v => v >= 0) && values.some(v => v > 0);
      const least = logged ? Math.min(...values.filter(v => v > 0)) : 0, at = p => logged ? Math.log10(Math.max(p.x, least / 2)) : p.x;
      const fence = fences(values, logged), others = points.filter(p => !onFront.has(p) && !pins.has(p.r.slug));
      const ends = front.map(at), lo = Math.min(...ends), hi = Math.max(...ends), slack = (hi - lo) * REACH.slack;
      focus = show.frontier && front.length > 2;
      const past = p => Math.max(lo - at(p), at(p) - hi);  // beyond an end of the frontier, in the axis's own units
      const gone = new Set(focus
        ? others.filter(p => past(p) > slack)  // all of them: the frontier is the filter
        : others.filter(p => !fence(p.x)));
      const kept = points.filter(p => !gone.has(p)).map(at), [k0, k1] = [Math.min(...kept), Math.max(...kept)];  // one inside that takes no room
      for (const p of gone) { const way = at(p) > k1 ? 1 : at(p) < k0 ? -1 : 0; if (way > 0 && mode.x === 'toe') tail.add(p); else if (way) edge.set(p, [way, 0, 0]); }  // on a toe axis the dots past the end are in its tail: no arrow
    }
    const far = [...edge.keys()].map(p => p.r);
    const iw = Math.max(10, w - m.l - m.r), ih = Math.max(10, h - m.t - m.b);
    // What paint.js draws: geometry in pixels, nothing about colour schemes or the page. `dots` are in drawing order.
    const scene = { w, h, big: !!big, area: { l: m.l, t: m.t, w: iw, h: ih }, empty: '', gridX: [], gridY: [], ticks: [], twin: null,
      lines: [], front: null, frontIds: null, dots: [], bySlug: big ? new Map() : null, notes: [], models: new Set(),
      pins: big ? pins : null };  // with pins, the large chart has depth: what is pinned is raised, the rest recedes (paint.js)
    if (!points.length) return { scene: { ...scene, empty: 'No model has both values' }, marks: [], far };
    // The far dots get room inside the frame, at the end each lies beyond: a strip `zone` px wide that the chart's own dots leave
    // free (the axis is fitted to what is left), plain like the rest of the frame. The chart is as wide as the dots that are not far (tight
    // round the frontier when it is what they are fitted to), and as tall as all. The data's left end is where the frame starts, give or
    // take a few px, on every scale: the padding is in the axis's own length, so a toe's bend does not stretch it.
    const side = e => [...edge.values()].some(v => v[0] === e);
    const zone = !edge.size ? 0 : big ? Math.round(Math.min(140, Math.max(80, iw * 0.08))) : Math.round(Math.min(32, Math.max(22, iw * 0.11)));
    const [zl, zr] = [side(-1) ? zone / iw : 0, side(1) ? zone / iw : 0];
    const near = edge.size || tail.size ? points.filter(p => !edge.has(p) && !tail.has(p)) : points;
    const twinPts = big && localTwins?.size ? near.map(p => { const tw = localTwins.get(p.r.slug); return tw ? { p, ...tw } : null; }).filter(Boolean) : [];
    const across0 = [...near.map(p => p.x), ...twinPts.map(t => t.lx)], up0 = [...points.map(p => p.y), ...twinPts.map(t => t.ly)];
    const room = { l: (big ? 10 : 4) / iw, r: zr || tail.size ? 0.012 : focus ? REACH.pad : undefined, zl, zr, tail: tail.size ? Math.max(...[...tail].map(p => p.x)) : 0, share: TAIL };  // a far dots' strip is gap enough at the right
    const sx = scale(across0, mode.x, zoom?.x, x.f === 'd', room), sy = scale(up0, mode.y, zoom?.y, y.f === 'd');
    // how far off the chart each far dot is, in lengths of the chart's own dots past their end (on the axis's own scale, log or not), and `away`,
    // how far along the far dots' strip that puts it, 0..1: the log of the distance, so a tenth of a chart past the end is not lost beside
    // ten, and the farthest dot of that end (at least one chart length off) is the farthest along
    const topOf = new Map(), away = n => Math.log10(1 + 10 * n), [s0, s1] = sx.span;
    for (const [p, way] of edge) { way[3] = Math.max(0, (way[0] > 0 ? sx.at(p.x) - s1 : s0 - sx.at(p.x)) / (s1 - s0)); topOf.set(way[0], Math.max(topOf.get(way[0]) ?? 1, way[3])); }
    for (const [, way] of edge) way[2] = Math.min(1, away(way[3]) / away(topOf.get(way[0])));
    const X = v => m.l + sx.at(v) * iw, Y = v => m.t + (1 - sy.at(v)) * ih;
    if (big) scene.axes = { x: x.k, y: y.k, X, Y };
    const inside = (px, py) => px >= m.l - 0.5 && px <= m.l + iw + 0.5 && py >= m.t - 0.5 && py <= m.t + ih + 0.5;
    const best = show.frontier ? front : [], ringed = new Set(best), radius = big ? 4.2 : 2.7;
    // pinned and frontier dots are drawn last so nothing covers them
    const rank = p => pins.has(p.r.slug) ? 2 : ringed.has(p) ? 1 : 0;
    const lengthOf = p => ARROW.length(p && edge.get(p)[2], big), rim = w - 2;  // an arrow's length, and where on the page the right-hand ones end
    const sizeOf = p => (radius + (rank(p) ? big ? 0.8 : 0.5 : 0)) * (edge.has(p) ? 1 - 0.3 * edge.get(p)[2] : 1);  // a far one recedes
    // Where a far outlier is drawn: along the strip of room kept for it by how far it is (the farther, the nearer the edge it lies beyond,
    // from the strip's start to where its arrow's tip is at the edge: the page's, on the right), at its own height, moved only as far as
    // it must be off any dot beside it. Never by the length of its arrow.
    const placed = new Map(), inset = big ? 8 : 3;
    const spot = (e, r, u) => {  // where along its strip a dot of radius r, `u` of the way out, sits
      const out = r + ARROW.gap + lengthOf(null), near = e > 0 ? m.l + iw * (1 - zr) + inset + r : m.l + iw * zl - inset - r, far = e > 0 ? rim - out : m.l + 2 + out;
      return near + (far - near) * u;
    };
    if (edge.size) {
      const apart = big ? 12 : 2 * radius + 2, close = big ? 13 : 2 * radius + 2, top = m.t + 5, bottom = m.t + ih - 5;
      for (const e of [1, -1]) {
        const group = [...edge.keys()].filter(p => edge.get(p)[0] === e);
        if (!group.length) continue;
        const spots = group.map(p => ({ p, x: spot(e, sizeOf(p), edge.get(p)[2]), y: Math.min(bottom, Math.max(top, Y(p.y))) })).sort((a, b) => a.y - b.y);
        const clash = (a, b) => Math.abs(a.x - b.x) < close;
        spots.forEach((s, i) => { for (let j = 0; j < i; j++) if (clash(s, spots[j])) s.y = Math.max(s.y, spots[j].y + apart); });
        for (let i = spots.length - 1; i >= 0; i--) {
          const s = spots[i];
          s.y = Math.min(s.y, bottom);
          for (let j = i + 1; j < spots.length; j++) if (clash(s, spots[j])) s.y = Math.min(s.y, spots[j].y - apart);
        }
        for (const s of spots) placed.set(s.p, [s.x, Math.max(top - 3, s.y)]);
      }
    }
    const ax = p => placed.get(p)?.[0] ?? X(p.x), ay = p => placed.get(p)?.[1] ?? Y(p.y);
    const trail = list => list.map(p => [ax(p), ay(p)]);
    let clearFrom = -Infinity;
    const across = sx.ticks(Math.max(2, Math.floor(iw / (big ? 110 : 80)))), up = sy.ticks(Math.max(2, Math.floor(ih / (big ? 70 : 50))));
    for (const v of across) {
      const px = X(v), text = across.text?.(v) ?? tickText(v, x), width = text.length * 5.8, at = px > w - 20 ? px - width : px - width / 2;
      if (!inside(px, m.t)) continue;
      scene.gridX.push({ at: px, v, key: text });  // `key` + numeric `v` let paint.js glide rules smoothly across scale/zoom changes
      if (at < clearFrom) continue;
      clearFrom = at + width + 3;
      scene.ticks.push({ x: px, y: m.t + ih + 11, v, axis: 'x', text, key: 'x|' + text, align: px > w - 20 ? 'right' : 'center' });
    }
    for (const v of up) {
      const py = Y(v);
      if (!inside(m.l, py)) continue;
      const text = up.text?.(v) ?? tickText(v, y);
      scene.gridY.push({ at: py, v, key: text });
      scene.ticks.push({ x: m.l - 4, y: py + 3.5, v, axis: 'y', text, key: 'y|' + text, align: 'right' });
    }
    if (twin) {
      const from = Math.max(sx.inv(0), sy.inv(0)), to = Math.min(sx.inv(1), sy.inv(1));
      if (to > from) scene.twin = { x1: X(from), y1: Y(from), x2: X(to), y2: Y(to), text: big ? `same as ${x.l}` : '' };  // the text at the sparse end
    }
    const families = () => Map.groupBy(points, p => p.r.model).values();
    if (compare || show.lines) {
      for (const all of families()) {
        const list = all;  // a far dot keeps its line (to where it is drawn, in the far strip: the arrow says it went further)
        if (list.length < 2) continue;
        const { pair, dash } = mark(list[0].r);
        list.sort(byEffort);
        scene.lines.push({ model: list[0].r.model, ids: list.map(p => p.r.slug), pts: trail(list), c: pair, dash, family: !!compare });
      }
    }
    if (best.length > 1) { scene.front = trail(best); scene.frontIds = best.map(p => p.r.slug); }
    // Pinned dots compare: a dashed chain through them from left to right (sorted by where they are on the screen, so the chain never doubles back: the across leg always runs rightwards; `pins` keeps the order they were pinned). Each link is the two legs of a
    // right triangle with no hypotenuse: across by what the x axis changes, then up (or down) by what the y axis does, each leg
    // saying its own change (see `deltas` below). The corner is an id of two slugs, the x of the first and the y of the second, so it
    // moves as they do.
    const chain = big && pins.size > 1 ? [...pins].map(s => points.find(p => p.r.slug === s)).filter(p => p && !edge.has(p) && inside(ax(p), ay(p))).sort((p, q) => ax(p) - ax(q) || ay(q) - ay(p)) : [];
    if (chain.length > 1) {
      const ids = [chain[0].r.slug], pts = [[ax(chain[0]), ay(chain[0])]];
      for (let i = 1; i < chain.length; i++) {
        const [a, b] = [chain[i - 1], chain[i]];
        ids.push([b.r.slug, a.r.slug], b.r.slug); pts.push([ax(b), ay(a)], [ax(b), ay(b)]);
      }
      scene.lines.push({ model: '·chain', ids, pts, c: ['', ''], dash: null, family: false, chain: true });
      scene.badges = chain.map((p, i) => ({ slug: p.r.slug, n: i + 1 }));  // paint.js numbers the pinned dots along the chain, left to right
    }
    const ordered = [...points].sort((a, b) => rank(a) - rank(b));
    const dots = ordered.map(p => {
      const m = mark(p.r), pinned = pins.has(p.r.slug), size = sizeOf(p);
      return { p, m, pinned, px: ax(p), py: ay(p), size, edge: edge.get(p) ?? null,
        floor: pinned ? size * 0.85 : big ? 2.2 : 1.5, reach: reach(m.shape), stroke: pinned ? 2.5 : m.hollow ? 1.6 : 1.2 };
    });
    fit(dots.filter(d => !d.edge && inside(d.px, d.py)));
    // The frontier is what the chart is about: when it is shown, its dots glow and every other dot is quieter (`soft`).
    const quiet = p => best.length > 0 && !ringed.has(p) && !pins.has(p.r.slug);
    // a dot says which model it is, and where; the large chart's are also what a redraw glides from
    const localPlaced = [];
    for (const d of dots) {
      const dot = { x: d.px, y: d.py, r: d.r ?? d.size, shape: d.m.shape, hollow: !!d.m.hollow, pinned: d.pinned, c: d.m.pair,
        slug: d.p.r.slug, model: d.p.r.model, front: ringed.has(d.p), soft: quiet(d.p), api: !!api?.(d.p.r), reach: d.reach, edge: d.edge && [d.edge[0], d.edge[1], lengthOf(d.p), d.edge[2]] };  // across, down, the arrow's length, how far off
      scene.dots.push(dot);
      scene.bySlug?.set(dot.slug, dot);  // the large chart's, which is what a drawing glides from and to
      scene.models.add(dot.model);
    }
    if (twinPts.length) {
      for (const t of twinPts) {
        const lpx = X(t.lx), lpy = Y(t.ly);
        if (!inside(lpx, lpy)) continue;
        const p = t.p, m = mark(p.r), pinned = pins.has(p.r.slug), r0 = Math.max(3.2, (scene.bySlug?.get(p.r.slug)?.r ?? radius));
        scene.lines.push({ model: p.r.model, ids: [p.r.slug, t.slug], pts: [[ax(p), ay(p)], [lpx, lpy]], c: m.pair, dash: '2 3', family: !!compare, localLink: true });
        const ldot = { x: lpx, y: lpy, r: r0, shape: m.shape, hollow: true, pinned, c: m.pair,
          slug: t.slug, model: p.r.model, front: false, soft: quiet(p), api: false, local: true, reach: reach(m.shape), edge: null };
        scene.dots.push(ldot);
        scene.bySlug?.set(ldot.slug, ldot);
        localPlaced.push({ p, t, px: lpx, py: lpy, r: r0, reach: ldot.reach });
      }
    }
    if (big) {
      const room = d => { const e = (d.r ?? d.size) * d.reach; return [d.px - e, d.py - e, d.px + e, d.py + e]; };
      const taken = boxes(), others = boxes(), legs = boxes(), pinRooms = boxes(), tagged = boxes();  // `legs`: where the chain runs, which no name sits on (its own tags do)
      for (let i = 1; i < chain.length; i++) {
        const [x1, y1, x2, y2] = [ax(chain[i - 1]), ay(chain[i - 1]), ax(chain[i]), ay(chain[i])];
        legs.add([Math.min(x1, x2) - 3, y1 - 3, Math.max(x1, x2) + 3, y1 + 3]);
        legs.add([x2 - 3, Math.min(y1, y2) - 3, x2 + 3, Math.max(y1, y2) + 3]);
      }
      for (const lp of localPlaced) {
        const x1 = ax(lp.p), y1 = ay(lp.p), x2 = lp.px, y2 = lp.py;
        legs.add([Math.min(x1, x2) - 3, Math.min(y1, y2) - 3, Math.max(x1, x2) + 3, Math.max(y1, y2) + 3]);
        taken.add([lp.px - lp.r * lp.reach - 3, lp.py - lp.r * lp.reach - 3, lp.px + lp.r * lp.reach + 3, lp.py + lp.r * lp.reach + 3]);
      }
      for (const d of dots) {
        (compare || rank(d.p) ? taken : others).add(room(d));
        if (d.pinned) pinRooms.add(room(d));
        if (chain.includes(d.p)) {  // its number badge (paint.js: a 13px disc up and to the left of the dot): no name or tag sits on it
          const k = (d.r ?? d.size) * 0.75 + 5.5, b = [d.px - k - 8, d.py - k - 8, d.px - k + 8, d.py - k + 8];
          taken.add(b); pinRooms.add(b);
        }
        if (d.edge) {  // no name sits on an arrow
          const tx = d.px + d.edge[0] * ((d.r ?? d.size) + ARROW.gap + lengthOf(d.p)), ty = d.py;
          taken.add([Math.min(d.px, tx) - 3, Math.min(d.py, ty) - 3, Math.max(d.px, tx) + 3, Math.max(d.py, ty) + 3]);
        }
      }
      const label = (p, text, spots, clear) => {  // true once the text has found a free place by its dot
        const px = ax(p), py = ay(p);
        if (edge.has(p)) text += ' · ' + edge.get(p).slice(0, 2).flatMap((way, i) => way ? [tickText(i ? p.y : p.x, i ? y : x)] : []).join(' · ');  // a far dot says how far
        const width = text.length * 5.8;
        if (!inside(px, py)) return false;
        if (edge.has(p)) spots = edge.get(p)[0] > 0 ? AGAINST : edge.get(p)[0] < 0 ? WITH : spots;
        for (const [side, dy, off] of spots) {
          const at = px + [1, 0, -1][side * 2] * (off ?? 8), left = at - width * side;
          const box = [left, py + dy - 9, left + width, py + dy + 3];
          if (box[0] < m.l || box[2] > w - 2 || box[1] < m.t - 8 || box[3] > m.t + ih) continue;
          if (taken.hits(box) || legs.hits(box) || clear && others.hits(box)) continue;
          taken.add(box);
          const { pair, inkPair } = mark(p.r);
          scene.notes.push({ x: at, y: py + dy, text, slug: p.r.slug, align: ['left', 'center', 'right'][side * 2], ink: inkPair, soft: !edge.has(p) && quiet(p), back: pins.size > 0 && !pins.has(p.r.slug),  // a far dot's name is the only way to tell it, so it is not dimmed
            lead: off ? { x1: px, y1: py, x2: at, y2: py + dy - 3.5, c: pair } : null });  // further out, a thin leader joins it to its dot
          return true;
        }
        return false;
      };
      const lineName = p => p.r.tier ? `${p.r.family} (${p.r.tier})` : p.r.family;
      // Each leg says what it adds ("+$0.42 (×2.3)" across, "+3.1 pts" up) in a tag (a pill with the page's colour behind it, which paint.js
      // draws). Its step, the numbers of the two pinned dots (painted on them) as two discs with an arrow between, is on both of a link's
      // tags, so a tag is never left to be matched to its leg by where it happens to sit. The tag sits ON its leg, as a measurement sits on a dimension line,
      // where it covers no pinned dot and no other tag (and, if it can, nothing else the chart draws: it is the top layer, and a frontier dot
      // under it is a lesser loss than a tag far from its leg); a leg too short to carry its tag has it just above or below (across) or
      // beside (up), so the leg itself stays seen. With nowhere free it is on the middle of its leg, kept on the chart.
      const deltas = () => {
        const put = (text, step, slug, leg, from, to, cands, fall) => {
          const half = text.length * 2.95 + 28;  // a tag is the two numbered discs of its step (44px), its text and 6px of padding either side; 16px tall, its text's baseline 4px below its middle
          const make = ([cx, mid]) => ({ cx, by: mid + 4, box: [cx - half - 2, mid - 10, cx + half + 2, mid + 10] });  // a couple of px of air round the tag
          const inside = s => s.box[0] >= m.l && s.box[2] <= w - 2 && s.box[1] >= m.t - 8 && s.box[3] <= m.t + ih;
          const open = s => inside(s) && !pinRooms.hits(s.box) && !tagged.hits(s.box), made = cands(half).map(make);
          let s = made.find(s => open(s) && !taken.hits(s.box)) ?? made.find(open);
          if (!s) {
            s = make(fall);
            const dx = Math.max(0, m.l - s.box[0]) - Math.max(0, s.box[2] - (w - 2)), dy = Math.max(0, m.t - 8 - s.box[1]) - Math.max(0, s.box[3] - (m.t + ih));
            s = make([s.cx + dx, s.box[1] + 10 + dy]);
          }
          taken.add(s.box);
          tagged.add(s.box);
          scene.notes.push({ x: s.cx, y: s.by, text, step, slug, leg, from, to, align: 'center', ink: null, soft: false, lead: null, delta: true });
        };
        const spread = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9], number = p => chain.indexOf(p) + 1;
        for (let i = 1; i < chain.length; i++) {
          const [a, b] = [chain[i - 1], chain[i]], [across, up] = deltaParts(a, b, x, y), step = [number(a), number(b)];
          const [x1, y1, x2, y2] = [ax(a), ay(a), ax(b), ay(b)];  // the corner is (x2, y1)
          put(across, step, a.r.slug, 'x', a.r.slug, b.r.slug, half => {
            const on = Math.abs(x2 - x1) >= 2 * half + 12, along = on ? spread : [0.5];  // the leg is long enough to carry the tag, or the tag stands off it
            return [...(on ? spread.map(t => [x1 + (x2 - x1) * t, y1]) : []), ...along.flatMap(t => [-15, 15, -30, 30].map(dy => [x1 + (x2 - x1) * t, y1 + dy]))];
          }, [(x1 + x2) / 2, y1]);
          put(up, step, b.r.slug, 'y', a.r.slug, b.r.slug, half => {
            const on = Math.abs(y2 - y1) >= 44, side = half + 8;
            return [...(on ? spread.map(t => [x2, y1 + (y2 - y1) * t]) : []), ...(on ? spread : [0.5, 0.3, 0.7, 0.1, -0.2]).flatMap(t => [side, -side].map(dx => [x2 + dx, y1 + (y2 - y1) * t]))];
          }, [x2, (y1 + y2) / 2]);
        }
      };
      if (compare && show.labels) {  // "Family (high)" once per line, then "(medium)", "(low)" along it
        deltas();
        const lines = [...families()].map(list => list.sort(byEffort).reverse());
        // every family is named before any other label takes room, at its highest effort that has space
        const named = new Set(lines.map(list => list.find(p => label(p, lineName(p), FAMILY_SPOTS))));
        for (const list of lines) for (const p of list) if (!named.has(p) && p.r.tier) label(p, `(${p.r.tier})`, FAMILY_SPOTS);
      } else if (!compare) {
        const named = new Set(), place = (p, text) => label(p, text, SPOTS, true) || label(p, text, SPOTS);
        const name = (p, text) => place(p, text) && !!named.add(p.r.model);
        // pinned dots, then the frontier from its best end; where lines join a model, its name is said once
        deltas();  // before any name: a tag has only its own leg to sit on, a name has many places
        for (const p of points.filter(p => pins.has(p.r.slug))) if (!name(p, p.r.name)) label(p, p.r.name, LED);  // a pinned dot is always named: further out, on a leader, if it must
        if (show.labels) {
          for (const p of [...best].sort((a, b) => (b.y - a.y) * (y.low ? -1 : 1))) if (!pins.has(p.r.slug)) {
            if (!show.lines || !named.has(p.r.model)) name(p, p.r.name);
            else if (p.r.tier) place(p, `(${p.r.tier})`);
          }
          // then every other model once, at its best dot with a place that covers nothing
          let leads = 0;  // families come strongest first
          for (const list of families()) if (!named.has(list[0].r.model)) {
            const best = [...list].sort((a, b) => (b.y - a.y) * (y.low ? -1 : 1));
            if (!best.some(p => label(p, lineName(p), NEAR, true)) && leads < LEADS) best.some(p => label(p, lineName(p), LED, true) && ++leads);
          }
        }
      }
      if (localPlaced.length && show.labels) {
        const showAllLoc = compare || points.length <= 24;
        for (const lp of localPlaced) {
          if (!showAllLoc && !pins.has(lp.p.r.slug) && !ringed.has(lp.p)) continue;
          const txt = lp.t.label || 'Local', width = txt.length * 5.8;
          const { pair, inkPair } = mark(lp.p.r);
          for (const [side, dy, off] of NEAR) {
            const at = lp.px + [1, 0, -1][side * 2] * (off ?? 8), left = at - width * side;
            const box = [left, lp.py + dy - 9, left + width, lp.py + dy + 3];
            if (box[0] < m.l || box[2] > w - 2 || box[1] < m.t - 8 || box[3] > m.t + ih) continue;
            if (taken.hits(box) || legs.hits(box)) continue;
            taken.add(box);
            scene.notes.push({ x: at, y: lp.py + dy, text: txt, slug: lp.t.slug, align: ['left', 'center', 'right'][side * 2], ink: inkPair, soft: quiet(lp.p), back: pins.size > 0 && !pins.has(lp.p.r.slug), lead: null });
            break;
          }
        }
      }
    }
    return {
      scene, sx, sy, area: scene.area, shown: points.length, far, apis: scene.dots.reduce((n, d) => n + d.api, 0),
      // what each scale would do to this chart's axes, for the strips on the switches (the large chart's only)
      ramps: big ? { x: ramp(across0, zoom?.x, x.f === 'd'), y: ramp(up0, zoom?.y, y.f === 'd') } : null,
      marks: [...ordered.map(p => ({ px: ax(p), py: ay(p), r: p.r })).filter(k => inside(k.px, k.py)),
        ...localPlaced.map(lp => ({ px: lp.px, py: lp.py, r: lp.p.r, localTwin: true }))],
    };
  }

  // The dot closest to the pointer, within reach.
  function nearest(marks, px, py, reach) {
    let hit = null, least = reach * reach;
    for (const mark of marks) {
      const d = (mark.px - px) ** 2 + (mark.py - py) ** 2;
      if (d <= least) { least = d; hit = mark; }
    }
    return hit;
  }

  return { draw, nearest, scale, ramp, frontier, fences, esc, path, outline, glyph, SHAPES, DASHES, CORNERS, ARROW, TOE, deltaText };
})();
