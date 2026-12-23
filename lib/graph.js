// Grafo del mapa de conceptos: modelo (puro), distribución por fuerzas y dibujo en SVG.
import { tr } from './i18n.js';

const R = { m: 14, t: 10, s: 7, c: 6 };
const LEN = { tree: 50, rel: 80, sim: 120, cross: 140 };

/** Nodos materia → tema → subtema → concepto, más relaciones y enlaces por parecido. */
export function buildModel(g, links) {
  const nodes = new Map(), edges = [], seen = new Set();
  const add = (id, label, kind, extra) => nodes.has(id) || nodes.set(id, { id, label, kind, ...extra });
  const link = (a, b, kind, label) => {
    const k = `${a}>${b}`;
    if (!seen.has(k) && nodes.has(a) && nodes.has(b)) { seen.add(k); edges.push({ a, b, kind, label }); }
  };
  for (const c of Object.values(g.concepts)) {
    const m = 'm:' + c.materia, t = `${m}|${c.tema}`;
    add(m, c.materia, 'm'); add(t, c.tema, 't'); link(m, t, 'tree');
    let parent = t;
    if (c.subtema) { parent = `${t}|${c.subtema}`; add(parent, c.subtema, 's'); link(t, parent, 'tree'); }
    add('c:' + c.key, c.name, 'c', { concept: c });
    link(parent, 'c:' + c.key, 'tree');
  }
  for (const r of g.rels) link('c:' + r.a, 'c:' + r.b, 'rel', r.type);
  for (const l of links) link('c:' + l.a, 'c:' + l.b, l.cross ? 'cross' : 'sim', tr('parecido {0}%', Math.round(l.sim * 100)));
  return { nodes: [...nodes.values()], edges };
}

/** Distribución simple por fuerzas: repulsión entre nodos, resortes en las aristas y gravedad al centro. */
export function layout(nodes, edges, iters = 250) {
  nodes.forEach((n, i) => { n.x = Math.cos(i) * (40 + i * 3); n.y = Math.sin(i) * (40 + i * 3); });
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  for (let it = 0; it < iters; it++) {
    const temp = 12 * (1 - it / iters) + 0.5, fx = new Float64Array(nodes.length), fy = new Float64Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const dx = nodes[i].x - nodes[j].x, dy = nodes[i].y - nodes[j].y, d2 = dx * dx + dy * dy + 0.01;
        const f = 4000 / (d2 * Math.sqrt(d2));
        fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
      }
    }
    for (const e of edges) {
      const a = idx.get(e.a), b = idx.get(e.b);
      const dx = nodes[b].x - nodes[a].x, dy = nodes[b].y - nodes[a].y, d = Math.hypot(dx, dy) || 1;
      const f = (d - LEN[e.kind]) * (e.kind === 'tree' ? 0.1 : 0.03) / d;
      fx[a] += dx * f; fy[a] += dy * f; fx[b] -= dx * f; fy[b] -= dy * f;
    }
    nodes.forEach((n, i) => {
      const mx = fx[i] - n.x * 0.01, my = fy[i] - n.y * 0.01, m = Math.hypot(mx, my) || 1, s = Math.min(m, temp) / m;
      n.x += mx * s; n.y += my * s;
    });
  }
  return nodes;
}

const NS = 'http://www.w3.org/2000/svg';
function mk(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent.append(e);
  return e;
}

/** Dibuja el grafo con arrastre y zoom (rueda, pellizco o botones). Devuelve zoom(factor). */
export function drawGraph(svg, { nodes, edges }, onPick) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  svg.replaceChildren();
  const root = mk('g', {}, svg);
  for (const e of edges) {
    const a = byId.get(e.a), b = byId.get(e.b);
    const l = mk('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'e-' + e.kind }, root);
    if (e.label) mk('title', {}, l).textContent = e.label;
  }
  for (const n of nodes) {
    const g = mk('g', { class: 'n-' + n.kind, transform: `translate(${n.x},${n.y})` }, root);
    mk('circle', { r: R[n.kind] }, g);
    mk('text', { y: -R[n.kind] - 3 }, g).textContent = n.label;
    if (n.concept) {
      g.setAttribute('tabindex', 0);
      g.setAttribute('role', 'button');
      g.onclick = () => onPick(n);
      g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(n); } };
    }
  }

  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
  const vb = nodes.length
    ? [Math.min(...xs) - 60, Math.min(...ys) - 40, Math.max(...xs) - Math.min(...xs) + 120, Math.max(...ys) - Math.min(...ys) + 80]
    : [0, 0, 100, 100];
  const set = () => svg.setAttribute('viewBox', vb.join(' '));
  const zoom = f => {
    const cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
    vb[2] *= f; vb[3] *= f; vb[0] = cx - vb[2] / 2; vb[1] = cy - vb[3] / 2;
    set();
  };
  set();

  const pts = new Map();
  svg.onpointerdown = e => pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  svg.onpointermove = e => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    if (pts.size === 1) {
      const k = vb[2] / (svg.clientWidth || 1);
      vb[0] -= (e.clientX - p.x) * k; vb[1] -= (e.clientY - p.y) * k;
      set();
    } else {
      const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
      const d0 = dist();
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      zoom(d0 / dist());
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  svg.onpointerup = svg.onpointercancel = svg.onpointerleave = e => pts.delete(e.pointerId);
  svg.onwheel = e => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15); };
  return zoom;
}
