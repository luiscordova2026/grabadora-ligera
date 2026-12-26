// Vista del mapa: las palabras son botones de verdad (se leen, se enfocan y se tocan) y las líneas van en un lienzo detrás.
// Como en un mapa de calles, el tamaño de letra no cambia al alejarse: se quedan las palabras que más pesan y el resto espera como una marca.
import { layout, neighbours } from './graph.js';

const INKS = 6;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function mapView(box, { onPick }) {
  const cv = document.createElement('canvas'), layer = document.createElement('div'), ctx = cv.getContext('2d');
  cv.setAttribute('aria-hidden', 'true');
  layer.className = 'words';
  box.replaceChildren(cv, layer);
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let model = { nodes: [], edges: [], groups: [] }, by = new Map(), W = 0, H = 0, fitK = 1, near = null, css = {}, pad = 0;
  const cam = { x: 0, y: 0, k: 1 }, goal = { x: 0, y: 0, k: 1 };
  let vx = 0, vy = 0, raf = 0, last = 0, sorted = 0;

  const colors = () => {
    const c = getComputedStyle(box), v = n => c.getPropertyValue(n).trim();
    css = { line: v('--edge'), text: v('--text'), paper: v('--paper'), muted: v('--muted'), font: c.fontFamily, tone: Array.from({ length: INKS }, (_, i) => v(`--tone-${i}`)), mark: Array.from({ length: INKS }, (_, i) => v(`--mark-${i}`)) };
  };
  const wake = () => { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } };
  const sx = n => (n.px - cam.x) * cam.k + W / 2, sy = n => (n.py - cam.y) * cam.k + H / 2;

  function resize() {
    const r = box.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2.5);
    if (!r.width || (r.width === W && r.height === H)) return;
    W = r.width; H = r.height;
    cv.width = W * d; cv.height = H * d;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    if (near) focus(near.id); else if (model.nodes.length) fit(true);
  }
  new ResizeObserver(resize).observe(box);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { colors(); wake(); });
  document.fonts?.ready.then(() => { if (model.nodes.length) set(model); });

  function set(m, old) {
    colors();
    model = m; near = null;
    by = new Map(m.nodes.map(n => [n.id, n]));
    const rank = [...m.nodes].sort((a, b) => b.w - a.w), at = new Map(rank.map((n, i) => [n.id, i / m.nodes.length]));
    layer.replaceChildren(
      ...m.groups.map(g => { const e = document.createElement('div'); e.className = `topic ink-${g.id % INKS}`; e.textContent = g.label; e.hidden = m.groups.length < 2; g.el = e; return e; }),
      ...m.nodes.map(n => {
        const e = document.createElement('button'), s = document.createElement('span');
        e.type = 'button';
        e.className = `word ink-${n.group % INKS} ${at.get(n.id) < 0.14 ? 'big' : at.get(n.id) < 0.5 ? 'mid' : 'small'}`;
        s.textContent = n.label; e.append(s);
        e.onclick = () => { if (!moved) onPick(n); };
        // Con el teclado, la palabra enfocada siempre se ve.
        e.onfocus = () => { if (e.matches(':focus-visible') && !near) { goal.x = n.x; goal.y = n.y; goal.k = Math.max(goal.k, 1); wake(); } };
        n.el = e;
        return e;
      }));
    const sizes = new Map([...m.nodes, ...m.groups].map(n => [n, n.el.hidden ? { w: 0, h: 0 } : { w: n.el.offsetWidth, h: n.el.offsetHeight }]));
    resize();
    layout(m, { size: n => sizes.get(n), w: W || 360, h: H || 480, old });
    for (const n of [...m.nodes, ...m.groups]) { const d = sizes.get(n); Object.assign(n, { bw: d.w, bh: d.h, px: n.x, py: n.y, tx: n.x, ty: n.y, a: 0, ta: 1 }); }
    fit(true);
  }

  function fit(now) {
    const all = [...model.nodes, ...model.groups];
    if (!all.length || !W) return;
    const x0 = Math.min(...all.map(n => n.x - n.bw / 2)), x1 = Math.max(...all.map(n => n.x + n.bw / 2));
    const y0 = Math.min(...all.map(n => n.y - n.bh / 2)), y1 = Math.max(...all.map(n => n.y + n.bh / 2));
    fitK = Math.min((W - 24) / (x1 - x0), (H - 24) / (y1 - y0), 1.15);
    goal.x = (x0 + x1) / 2; goal.y = (y0 + y1) / 2; goal.k = fitK;
    if (now) Object.assign(cam, goal);
    sorted = 0; wake();
  }

  /** De cerca: el concepto al centro, lo general arriba, lo demás en filas alrededor, y el verbo escrito en cada línea. */
  function focus(id, sheet = pad) {
    const n = by.get(id);
    if (!n) return;
    pad = sheet;
    const small = W < 600, per = small ? 2 : 4, ns = neighbours(model, id, small ? 6 : 12);
    const up = ns.filter(x => x.side < 0), down = ns.filter(x => x.side > 0);
    for (const x of ns) if (!x.side) (up.length < down.length ? up : down).push(x);
    const rows = list => Array.from({ length: Math.ceil(list.length / per) }, (_, i) => list.slice(i * per, i * per + per));
    const U = rows(up), D = rows(down), free = Math.max(H - pad, 200), step = Math.min((free - 56) / Math.max(U.length + D.length, 1), small ? 118 : 150);
    for (const o of [...model.nodes, ...model.groups]) { o.ta = 0; o.tx = o.x; o.ty = o.y; }
    Object.assign(n, { ta: 1, tx: n.x, ty: n.y });
    const wide = Math.min(W, 1040), at = new Map();
    for (const [side, set] of [[-1, U], [1, D]]) {
      set.forEach((row, r) => row.forEach((x, i) => {
        // La fila de más lejos va corrida: su línea pasa entre las palabras de la fila de cerca.
        const slot = wide / (row.length + (r % 2 && row.length > 1 ? 0.6 : 0)), half = W / 2 - 8 - x.node.bw / 2;
        Object.assign(x.node, { ta: 1, tx: n.x + clamp((i - (row.length - 1) / 2) * slot, -half, half), ty: n.y + side * step * (r + 1) });
        at.set(x.e, { far: r > 0, to: x.node });
      }));
    }
    near = { id, edges: at };
    vx = vy = 0;
    goal.k = 1; goal.x = n.x; goal.y = n.y + (D.length - U.length) * step / 2 + pad / 2;
    sorted = 0; wake();
  }
  function overview() {
    if (!near) return;
    const n = by.get(near.id);
    near = null; pad = 0;
    for (const o of [...model.nodes, ...model.groups]) { o.ta = 1; o.tx = o.x; o.ty = o.y; }
    fit();
    return n;
  }

  /** Reparte el espacio: gana la palabra que más pesa y las que se pisarían con ella quedan como marca. */
  function sort() {
    // Los botones de zoom también ocupan sitio: ninguna palabra queda debajo.
    const taken = near ? [] : [{ x: W - 40, y: H - 62, w: 60, h: 104 }], z = near ? 0 : cam.k;
    const free = (x, y, w, h) => !taken.some(t => Math.abs(t.x - x) < (t.w + w) / 2 && Math.abs(t.y - y) < (t.h + h) / 2);
    const put = (n, forced) => {
      const x = sx(n), y = sy(n), on = n.ta > 0 && (forced || free(x, y, n.bw + (n.on ? 0 : 6), n.bh + (n.on ? 0 : 4)));
      if (on) taken.push({ x, y, w: n.bw, h: n.bh });
      n.on = on;
      n.el.classList.toggle('off', !on);
      if (n.concept) n.el.tabIndex = on ? 0 : -1;
    };
    const order = [...model.nodes].sort((a, b) => b.w - a.w), top = Math.ceil(order.length * 0.14);
    for (const n of order.slice(0, top)) put(n, !!near && n.ta > 0);
    if (z) for (const g of model.groups) if (!g.el.hidden) put(g);
    for (const n of order.slice(top)) put(n, !!near && n.ta > 0);
    if (!z) for (const g of model.groups) { g.on = false; g.el.classList.add('off'); }
  }

  const curve = e => {
    const a = by.get(e.a), b = by.get(e.b), x1 = sx(a), y1 = sy(a), x2 = sx(b), y2 = sy(b), dx = x2 - x1, dy = y2 - y1;
    const bend = near ? 0.05 : 0.12, mx = (x1 + x2) / 2 - dy * bend, my = (y1 + y2) / 2 + dx * bend;
    return { a, b, x1, y1, x2, y2, mx, my, qx: (x1 + 2 * mx + x2) / 4, qy: (y1 + 2 * my + y2) / 4, d: Math.hypot(dx, dy) };
  };
  /** Punto donde la línea sale del rectángulo de una palabra, para no dibujar la flecha debajo. */
  const rim = (n, x, y, fromX, fromY) => {
    const dx = fromX - x, dy = fromY - y, s = Math.min((n.bw / 2 + 5) / (Math.abs(dx) || 1e-6), (n.bh / 2 + 4) / (Math.abs(dy) || 1e-6), 1);
    return [x + dx * s, y + dy * s];
  };

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round';
    const labels = [];
    for (const e of model.edges) {
      const main = near?.edges.has(e);
      if (!near && e.kind === 'sim') continue;
      const c = curve(e), alpha = Math.min(c.a.a, c.b.a) * (near ? (main ? 1 : 0.28) : e.kind === 'cross' ? 0.8 : 0.55);
      if (alpha < 0.02) continue;
      const same = c.a.group === c.b.group;
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = same && !near ? css.tone[c.a.group % INKS] : main ? css.text : css.line;
      ctx.lineWidth = main ? 1.75 : 1.25;
      ctx.setLineDash(e.kind === 'rel' ? [] : [1, 5]);
      ctx.beginPath(); ctx.moveTo(c.x1, c.y1); ctx.quadraticCurveTo(c.mx, c.my, c.x2, c.y2); ctx.stroke();
      if (main && e.kind === 'rel') {
        const [ax, ay] = rim(c.b, c.x2, c.y2, c.mx, c.my), t = Math.atan2(c.y2 - c.my, c.x2 - c.mx);
        ctx.setLineDash([]); ctx.beginPath();
        for (const s of [-1, 1]) { ctx.moveTo(ax, ay); ctx.lineTo(ax - Math.cos(t + s * 0.45) * 9, ay - Math.sin(t + s * 0.45) * 9); }
        ctx.stroke();
      }
      if (e.label && (main || (!near && cam.k > 1.3 && c.a.on && c.b.on && e.kind === 'rel'))) labels.push({ c, e, alpha: near ? Math.min(c.a.a, c.b.a) : 1 });
    }
    ctx.setLineDash([]);
    if (!near) {
      for (const n of model.nodes) {
        if (n.on || n.a < 0.05) continue;
        const x = sx(n), y = sy(n);
        ctx.globalAlpha = n.a; ctx.fillStyle = css.tone[n.group % INKS];
        ctx.beginPath(); ctx.roundRect(x - 7, y - 2.5, 14, 5, 2.5); ctx.fill();
      }
    }
    ctx.font = `500 13px ${css.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const { c, e, alpha } of labels) {
      // El verbo va a media línea entre los bordes de las dos palabras, no entre sus centros.
      const [ax, ay] = rim(c.a, c.x1, c.y1, c.x2, c.y2), [bx, by2] = rim(c.b, c.x2, c.y2, c.x1, c.y1);
      const t = e.label.length > 26 ? `${e.label.slice(0, 25)}…` : e.label, w = ctx.measureText(t).width;
      if (!near && c.d < w + 60) continue;
      const o = near?.edges.get(e), s = !o?.far ? 0.5 : o.to === c.b ? 0.76 : 0.24, bow = 4 * s * (1 - s);
      const x = ax + (bx - ax) * s + (c.qx - (c.x1 + c.x2) / 2) * bow, y = ay + (by2 - ay) * s + (c.qy - (c.y1 + c.y2) / 2) * bow;
      ctx.globalAlpha = alpha; ctx.fillStyle = css.paper; ctx.fillRect(x - w / 2 - 4, y - 9, w + 8, 18);
      ctx.fillStyle = near ? css.text : css.muted; ctx.fillText(t, x, y + 0.5);
    }
    ctx.globalAlpha = 1;
    for (const n of [...model.nodes, ...model.groups]) n.el.style.transform = `translate(${sx(n).toFixed(1)}px,${sy(n).toFixed(1)}px) translate(-50%,-50%)`;
  }

  function frame(now) {
    raf = 0;
    if (!W) return;
    const dt = last ? Math.min(now - last, 50) : 16, f = still.matches ? 1 : 1 - Math.exp(-dt / 85);
    last = now;
    let busy = false;
    if (!pts.size && (Math.abs(vx) > 0.02 || Math.abs(vy) > 0.02)) {
      goal.x -= vx * dt / cam.k; goal.y -= vy * dt / cam.k; cam.x = goal.x; cam.y = goal.y;
      const s = Math.exp(-dt / 220); vx *= s; vy *= s; busy = true;
    }
    for (const k of ['x', 'y', 'k']) {
      const d = goal[k] - cam[k], eps = k === 'k' ? 0.001 : 0.15 / cam.k;
      if (Math.abs(d) > eps) { cam[k] += d * f; busy = true; } else cam[k] = goal[k];
    }
    for (const n of [...model.nodes, ...model.groups]) {
      const dx = n.tx - n.px, dy = n.ty - n.py, da = n.ta - n.a;
      if (Math.abs(dx) + Math.abs(dy) > 0.2 || Math.abs(da) > 0.01) { n.px += dx * f; n.py += dy * f; n.a += da * f; busy = true; } else { n.px = n.tx; n.py = n.ty; n.a = n.ta; }
    }
    if (!busy || now - sorted > 90) { sort(); sorted = now; }
    draw();
    if (busy) raf = requestAnimationFrame(frame);
  }

  function zoomAt(f, x = W / 2, y = H / 2, now) {
    const k = clamp(goal.k * f, Math.min(fitK, 1) * 0.8, 3), wx = goal.x + (x - W / 2) / goal.k, wy = goal.y + (y - H / 2) / goal.k;
    goal.k = k; goal.x = wx - (x - W / 2) / k; goal.y = wy - (y - H / 2) / k;
    if (now) Object.assign(cam, goal);
    wake();
  }

  // ---------- dedos, ratón y rueda
  const pts = new Map();
  let moved = false, start = null, tick = 0;
  const local = e => { const r = box.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  box.onpointerdown = e => {
    if (e.button) return;
    if (!pts.size) { moved = false; start = local(e); vx = vy = 0; tick = e.timeStamp; Object.assign(goal, cam); }
    pts.set(e.pointerId, local(e));
  };
  box.onpointermove = e => {
    const p = pts.get(e.pointerId), q = local(e);
    if (!p) return;
    if (pts.size === 1) {
      // Hasta 6 px es un toque, no un arrastre: así un dedo que tiembla abre la palabra.
      if (!moved && Math.hypot(q.x - start.x, q.y - start.y) < 6) return;
      if (!moved) { moved = true; box.setPointerCapture(e.pointerId); }
      const dx = q.x - p.x, dy = q.y - p.y, dt = Math.max(e.timeStamp - tick, 1);
      goal.x -= dx / cam.k; goal.y -= dy / cam.k; cam.x = goal.x; cam.y = goal.y;
      vx = vx * 0.6 + 0.4 * dx / dt; vy = vy * 0.6 + 0.4 * dy / dt; tick = e.timeStamp;
      pts.set(e.pointerId, q); wake();
    } else {
      moved = true;
      const [a, b] = [...pts.values()], d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1, m0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      pts.set(e.pointerId, q);
      const [c, d] = [...pts.values()], m1 = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
      goal.x -= (m1.x - m0.x) / goal.k; goal.y -= (m1.y - m0.y) / goal.k;
      vx = vy = 0;
      zoomAt((Math.hypot(c.x - d.x, c.y - d.y) || 1) / d0, m1.x, m1.y, true);
    }
  };
  const up = e => { if (pts.delete(e.pointerId) && e.timeStamp - tick > 60) vx = vy = 0; if (still.matches) vx = vy = 0; wake(); };
  box.onpointerup = box.onpointercancel = up;
  box.onclick = e => {
    if (moved || near || e.target.closest('button')) return;
    const p = local(e);
    let hit = null, best = 26;
    for (const n of model.nodes) { const d = Math.hypot(sx(n) - p.x, sy(n) - p.y); if (d < best) { best = d; hit = n; } }
    if (hit) onPick(hit);
  };
  box.ondblclick = e => { if (!near && !e.target.closest('button')) { const p = local(e); zoomAt(1.8, p.x, p.y); } };
  box.addEventListener('wheel', e => { e.preventDefault(); const p = local(e); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y); }, { passive: false });

  return { set, focus, overview, fit, zoom: f => zoomAt(f), positions: () => Object.fromEntries(model.nodes.map(n => [n.id, n.at])) };
}
