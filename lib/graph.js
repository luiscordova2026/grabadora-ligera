// Mapa de conceptos, parte pura (sin DOM): qué conceptos hay, cuáles pesan más, qué temas forman y dónde va cada uno.
import { tr } from './i18n.js';

/** Relaciones en las que el destino es la idea más general o la que se aprende primero: va arriba en el mapa. */
const UP = /^(es (una? )?(parte|tipo|ejemplo|caso|clase|forma)|forma parte|pertenece|depende|requiere|necesita|se basa|is (an? )?(part|type|kind|example|case|form)|belongs|depends|requires|needs|is based)/i;
const FIRST = /^(depende|requiere|necesita|se basa|depends|requires|needs|is based)/i;

/** Nodos (conceptos) y aristas; cada nodo sale con su peso (0 a 1) y el tema al que pertenece. */
export function buildModel(g, links) {
  const nodes = Object.values(g.concepts).map(c => ({ id: c.key, label: c.name, concept: c }));
  const ids = new Set(nodes.map(n => n.id)), pairs = new Map();
  const link = (a, b, kind, label, weight) => {
    if (a === b || !ids.has(a) || !ids.has(b)) return;
    const k = a < b ? `${a}\n${b}` : `${b}\n${a}`, old = pairs.get(k);
    // La misma relación en varias clases es una sola línea, con más peso.
    if (old) { if (old.kind === 'rel' && kind === 'rel') old.weight += weight; return; }
    pairs.set(k, { a, b, kind, label, weight, up: UP.test(label || '') });
  };
  for (const r of g.rels) link(r.a, r.b, 'rel', r.type, 1);
  for (const l of links) link(l.a, l.b, l.cross ? 'cross' : 'sim', tr('se parece a'), l.sim * (l.cross ? 0.3 : 0.5));
  const edges = [...pairs.values()];
  const w = importance(nodes, edges);
  nodes.forEach((n, i) => { n.w = w[i]; });
  return { nodes, edges, groups: findGroups(nodes, edges) };
}

/** PageRank: pesa más el concepto al que apuntan otros que también pesan. Suma un poco si aparece en varias clases. */
export function importance(nodes, edges, rounds = 40) {
  const n = nodes.length, idx = new Map(nodes.map((x, i) => [x.id, i])), out = nodes.map(() => []);
  for (const e of edges) {
    const a = idx.get(e.a), b = idx.get(e.b), both = e.kind !== 'rel';
    out[a].push([b, e.weight]); out[b].push([a, e.weight * (both ? 1 : 0.5)]);
  }
  const sum = out.map(o => o.reduce((s, [, w]) => s + w, 0));
  let r = new Float64Array(n).fill(1 / n);
  for (let k = 0; k < rounds; k++) {
    const next = new Float64Array(n);
    let loose = 0;
    for (let i = 0; i < n; i++) {
      if (!sum[i]) { loose += r[i]; continue; }
      for (const [j, w] of out[i]) next[j] += 0.85 * r[i] * w / sum[i];
    }
    for (let i = 0; i < n; i++) next[i] += (0.15 + 0.85 * loose) / n;
    r = next;
  }
  const times = nodes.map(x => new Set((x.concept?.occ || []).map(o => o.recId)).size);
  const top = Math.max(...r, 1e-9), most = Math.max(...times, 1);
  return nodes.map((_, i) => 0.8 * r[i] / top + 0.2 * times[i] / most);
}

/** Louvain: junta los nodos que tienen más enlaces entre sí que con el resto. adj[i] = Map(vecino → peso). */
export function louvain(adj) {
  let member = adj.map((_, i) => i), g = adj;
  for (;;) {
    const n = g.length, deg = g.map(m => [...m.values()].reduce((s, w) => s + w, 0)), m2 = deg.reduce((s, d) => s + d, 0);
    if (!m2) break;
    const com = g.map((_, i) => i), tot = [...deg];
    let moved = false;
    for (let pass = 0, again = true; again && pass < 20; pass++) {
      again = false;
      for (let i = 0; i < n; i++) {
        const to = new Map([[com[i], 0]]);
        for (const [j, w] of g[i]) if (j !== i) to.set(com[j], (to.get(com[j]) || 0) + w);
        tot[com[i]] -= deg[i];
        let best = com[i], gain = to.get(com[i]) - tot[com[i]] * deg[i] / m2;
        for (const [c, w] of to) {
          const v = w - tot[c] * deg[i] / m2;
          if (v > gain + 1e-9) { gain = v; best = c; }
        }
        tot[best] += deg[i];
        if (best !== com[i]) { com[i] = best; again = moved = true; }
      }
    }
    if (!moved) break;
    const ids = [...new Set(com)], at = new Map(ids.map((c, i) => [c, i]));
    member = member.map(i => at.get(com[i]));
    const next = ids.map(() => new Map());
    g.forEach((m, i) => { for (const [j, w] of m) { const a = at.get(com[i]), b = at.get(com[j]); next[a].set(b, (next[a].get(b) || 0) + w); } });
    g = next;
  }
  return member;
}

/** Temas del mapa: los que forman los propios enlaces, con el tema que puso la IA como pista. */
function findGroups(nodes, edges) {
  const idx = new Map(nodes.map((n, i) => [n.id, i])), adj = nodes.map(() => new Map());
  const join = (a, b, w) => { adj[a].set(b, (adj[a].get(b) || 0) + w); adj[b].set(a, (adj[b].get(a) || 0) + w); };
  for (const e of edges) join(idx.get(e.a), idx.get(e.b), e.weight);
  const hints = new Map();
  nodes.forEach((n, i) => {
    const k = `${n.concept.materia}\n${n.concept.tema}`;
    if (!hints.has(k)) { hints.set(k, adj.length); adj.push(new Map()); }
    join(i, hints.get(k), 0.9);
  });
  const member = louvain(adj), by = new Map();
  nodes.forEach((n, i) => { if (!by.has(member[i])) by.set(member[i], []); by.get(member[i]).push(n); });
  const groups = [...by.values()].sort((a, b) => b.length - a.length || (a[0].id < b[0].id ? -1 : 1));
  const used = new Set();
  return groups.map((ns, i) => {
    const votes = {};
    for (const n of ns) { n.group = i; votes[n.concept.tema] = (votes[n.concept.tema] || 0) + n.w; }
    const names = Object.keys(votes).filter(t => t && t !== tr('General')).sort((a, b) => votes[b] - votes[a]);
    const label = names.find(t => !used.has(t)) || [...ns].sort((a, b) => b.w - a.w)[0].label;
    used.add(label);
    return { id: i, label, nodes: ns };
  });
}

/** Qué conviene saber antes de este concepto, de lo más básico a lo más cercano. */
export function before(model, id, max = 5) {
  const need = new Map(), out = [];
  for (const e of model.edges) if (e.kind === 'rel' && FIRST.test(e.label || '')) need.set(e.a, [...(need.get(e.a) || []), e.b]);
  const seen = new Set([id]);
  const walk = k => { for (const b of need.get(k) || []) if (!seen.has(b)) { seen.add(b); walk(b); out.push(b); } };
  walk(id);
  return out.slice(-max);
}

/** Separa rectángulos (w × h con centro x, y) que se pisan; los que traen `fixed` no se mueven. */
export function unstack(boxes, gapX = 14, gapY = 12, rounds = 200) {
  for (let r = 0; r < rounds; r++) {
    let hit = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j], dx = b.x - a.x, dy = b.y - a.y;
        const ox = (a.w + b.w) / 2 + gapX - Math.abs(dx), oy = (a.h + b.h) / 2 + gapY - Math.abs(dy);
        if (ox <= 0 || oy <= 0 || (a.fixed && b.fixed)) continue;
        hit = true;
        const sa = a.fixed ? 0 : b.fixed ? 1 : 0.5, sb = 1 - sa;
        if (ox < oy) { const s = (dx || i - j) < 0 ? -1 : 1; a.x -= s * ox * sa; b.x += s * ox * sb; }
        else { const s = (dy || i - j) < 0 ? -1 : 1; a.y -= s * oy * sa; b.y += s * oy * sb; }
      }
    }
    if (!hit) break;
  }
  return boxes;
}

/** Reparte los valores entre -half y half: mezcla la posición real con el orden, para que no queden huecos ni montones. */
function spread(list, axis, half, even) {
  const by = [...list].sort((a, b) => a[axis] - b[axis]), lo = by[0][axis], len = by.at(-1)[axis] - lo || 1;
  const at = by.map((x, i) => (1 - even) * ((x[axis] - lo) / len) + even * (by.length > 1 ? i / (by.length - 1) : 0.5));
  by.forEach((x, i) => { x[axis] = (at[i] * 2 - 1) * half; });
}

/**
 * Coloca cada concepto dentro de la pantalla (w × h); si no caben todos, en una hoja más grande con la misma forma.
 * Enlaces cortos, temas separados, lo general arriba y ninguna palabra encima de otra.
 * `size(n)` da el ancho y alto de cada palabra; `old`, las posiciones de la última vez.
 */
export function layout({ nodes, edges, groups }, { size = () => ({ w: 100, h: 28 }), w = 360, h = 480, old = {}, rounds = 260 } = {}) {
  const n = nodes.length, idx = new Map(nodes.map((x, i) => [x.id, i]));
  if (!n) return nodes;
  const dim = new Map([...nodes, ...groups].map(x => [x, size(x)]));
  const area = [...dim.values()].reduce((s, d) => s + (d.w + 22) * (d.h + 30), 0);
  const grow = Math.max(1, Math.sqrt(area * 1.15 / (w * h))), W = w * grow, H = h * grow, L = Math.sqrt(W * H / n), aspect = W / H;
  // Los temas arrancan en círculo y sus conceptos alrededor, siempre igual: el mapa no cambia entre visitas.
  groups.forEach((g, k) => {
    const a = k * 2.39996, r = groups.length > 1 ? Math.sqrt((k + 0.5) / groups.length) * 0.38 : 0, gx = Math.cos(a) * r * W, gy = Math.sin(a) * r * H;
    [...g.nodes].sort((x, y) => y.w - x.w).forEach((x, i) => { const b = i * 2.39996, q = L * 0.6 * Math.sqrt(i); x.x = gx + Math.cos(b) * q; x.y = gy + Math.sin(b) * q; });
  });
  // Si ya se vio antes, cada concepto vuelve a su sitio (guardado como fracción de la hoja) y solo se mueven los nuevos,
  // que arrancan junto a sus vecinos. Quien estudia se acuerda de dónde estaba cada cosa.
  const kept = nodes.filter(x => old[x.id]).length > n * 0.6, pinned = nodes.map(x => kept && !!old[x.id]);
  if (kept) {
    for (const x of nodes) if (old[x.id]) { x.x = old[x.id][0] * W; x.y = old[x.id][1] * H; }
    nodes.forEach((x, i) => {
      if (pinned[i]) return;
      const near = edges.flatMap(e => (e.a === x.id ? [idx.get(e.b)] : e.b === x.id ? [idx.get(e.a)] : [])).filter(j => pinned[j]).map(j => nodes[j]);
      if (near.length) { x.x = near.reduce((s, y) => s + y.x, 0) / near.length + Math.cos(i) * 20; x.y = near.reduce((s, y) => s + y.y, 0) / near.length + Math.sin(i) * 20; }
    });
    if (pinned.every(Boolean)) rounds = 0;
  }
  const fx = new Float64Array(n), fy = new Float64Array(n), sx = Math.sqrt(aspect);
  for (let it = 0; it < rounds; it++) {
    const heat = L * 0.35 * (1 - it / rounds) + 0.5;
    fx.fill(0); fy.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = nodes[i].x - nodes[j].x || 0.1, dy = nodes[i].y - nodes[j].y, d2 = dx * dx + dy * dy + 25;
        const f = L * L * (nodes[i].group === nodes[j].group ? 0.7 : 1.5) / d2;
        fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
      }
    }
    for (const e of edges) {
      const i = idx.get(e.a), j = idx.get(e.b), dx = nodes[j].x - nodes[i].x, dy = nodes[j].y - nodes[i].y, d = Math.hypot(dx, dy) || 1;
      const f = d / L * (e.kind === 'rel' ? 0.75 : 0.12);
      fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
      if (e.up) { const lift = Math.max(0, L * 0.5 + dy) * 0.25; fy[i] += lift; fy[j] -= lift; }
    }
    for (const g of groups) {
      let cx = 0, cy = 0;
      for (const x of g.nodes) { cx += x.x / g.nodes.length; cy += x.y / g.nodes.length; }
      for (const x of g.nodes) { const i = idx.get(x.id); fx[i] += (cx - x.x) * 0.55; fy[i] += (cy - x.y) * 0.55; }
    }
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue;
      const mx = fx[i] - nodes[i].x * 0.22 / sx, my = fy[i] - nodes[i].y * 0.22 * sx, m = Math.hypot(mx, my) || 1, s = Math.min(m, heat) / m;
      nodes[i].x += mx * s; nodes[i].y += my * s;
    }
  }
  if (!kept) { spread(nodes, 'x', W * 0.4, 0.4); spread(nodes, 'y', H * 0.44, 0.4); }
  // El título de cada tema ocupa su sitio encima de sus conceptos.
  const boxes = nodes.map(x => ({ x: x.x, y: x.y, ...dim.get(x), o: x }));
  for (const g of groups) {
    const own = boxes.filter(b => b.o.group === g.id && b.o !== g);
    boxes.push({ x: own.reduce((s, b) => s + b.x, 0) / own.length, y: Math.min(...own.map(b => b.y - b.h / 2)) - 14, ...dim.get(g), o: g, title: true });
  }
  // Se separan sin salir de la hoja; si no hay forma, la hoja crece un poco y se intenta otra vez.
  for (let k = 1; k < 4; k *= 1.07) {
    const inside = () => { for (const b of boxes) { const mx = Math.max(0, (W * k - b.w) / 2 - 8), my = Math.max(0, (H * k - b.h) / 2 - 8); b.x = Math.min(mx, Math.max(-mx, b.x)); b.y = Math.min(my, Math.max(-my, b.y)); } };
    for (let r = 0; r < 60; r++) { unstack(boxes, 12, 14, 1); inside(); }
    if (!boxes.some((a, i) => boxes.some((b, j) => j > i && Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 2))) break;
    for (const b of boxes) { b.x *= 1.04; b.y *= 1.04; }
  }
  for (const b of boxes) { b.o.x = b.x; b.o.y = b.y; }
  // Lugar de cada concepto como fracción de la hoja: sirve igual en otra pantalla o cuando el mapa crece.
  for (const x of nodes) x.at = [+(x.x / W).toFixed(4), +(x.y / H).toFixed(4)];
  return nodes;
}

/** Vecinos de un concepto para verlo de cerca: primero lo que dijo la clase, después lo parecido. side: -1 va arriba, 1 abajo, 0 da igual. */
export function neighbours({ nodes, edges }, id, max = 8) {
  const by = new Map(nodes.map(n => [n.id, n]));
  return edges.filter(e => e.a === id || e.b === id)
    .map(e => ({ e, node: by.get(e.a === id ? e.b : e.a), side: e.up ? (e.a === id ? -1 : 1) : 0 }))
    .sort((x, y) => (y.e.kind === 'rel') - (x.e.kind === 'rel') || y.node.w - x.node.w)
    .slice(0, max);
}
