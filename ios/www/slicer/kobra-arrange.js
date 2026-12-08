// Posizione dei modelli sul piatto: rotazioni, orientamento automatico, copie e disposizione.
// Coordinate stampante: X, Y sul piatto, Z in alto. I triangoli sono Float32Array (9 float per triangolo).
import { BED } from './kobra-profile.js';

export const IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mul(a, b) { // a·b (3x3, righe)
  const r = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
}

export function rotZ(deg) { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; }
export function rotX(deg) { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; }
export function rotY(deg) { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; }

/** Rotazione che porta il versore n su t (entrambi normalizzati). */
export function fromTo(n, t) {
  const [ax, ay, az] = n, [bx, by, bz] = t;
  const c = ax * bx + ay * by + az * bz;
  if (c > 0.999999) return IDENT.slice();
  if (c < -0.999999) { // opposti: mezzo giro attorno a un asse perpendicolare
    const p = Math.abs(ax) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let ux = ay * p[2] - az * p[1], uy = az * p[0] - ax * p[2], uz = ax * p[1] - ay * p[0];
    const l = Math.hypot(ux, uy, uz); ux /= l; uy /= l; uz /= l;
    return [2 * ux * ux - 1, 2 * ux * uy, 2 * ux * uz, 2 * uy * ux, 2 * uy * uy - 1, 2 * uy * uz, 2 * uz * ux, 2 * uz * uy, 2 * uz * uz - 1];
  }
  const vx = ay * bz - az * by, vy = az * bx - ax * bz, vz = ax * by - ay * bx, k = 1 / (1 + c);
  return [
    vx * vx * k + c, vx * vy * k - vz, vx * vz * k + vy,
    vy * vx * k + vz, vy * vy * k + c, vy * vz * k - vx,
    vz * vx * k - vy, vz * vy * k + vx, vz * vz * k + c,
  ];
}

export function transform(tris, M, f = 1) {
  const o = new Float32Array(tris.length);
  const [a, b, c, d, e, g, h, i, j] = M;
  for (let k = 0; k < tris.length; k += 3) {
    const x = tris[k], y = tris[k + 1], z = tris[k + 2];
    o[k] = (a * x + b * y + c * z) * f; o[k + 1] = (d * x + e * y + g * z) * f; o[k + 2] = (h * x + i * y + j * z) * f;
  }
  return o;
}

export function bbox(t) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < t.length; i += 3) {
    const x = t[i], y = t[i + 1], z = t[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  return { min: [x0, y0, z0], max: [x1, y1, z1], size: [x1 - x0, y1 - y0, z1 - z0] };
}

/** Normale (normalizzata) e area del triangolo k. */
function triN(t, k) {
  const p = k * 9;
  const ux = t[p + 3] - t[p], uy = t[p + 4] - t[p + 1], uz = t[p + 5] - t[p + 2];
  const vx = t[p + 6] - t[p], vy = t[p + 7] - t[p + 1], vz = t[p + 8] - t[p + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l, l / 2] : null;
}

/**
 * Orientamento automatico: prova le facce piatte più grandi (e i 6 lati) come base.
 * Premia l'area appoggiata sul piatto, penalizza gli sbalzi (che vorrebbero supporti) e un po' l'altezza.
 * Restituisce la matrice di rotazione da applicare ai triangoli così come sono.
 */
export function autoOrient(tris) {
  const n = tris.length / 9;
  const step = Math.max(1, Math.floor(n / 60000)); // modelli enormi: campiono
  const N = [];
  // direzioni candidate: normali delle facce, raggruppate (area totale per direzione)
  const bins = new Map();
  for (let k = 0; k < n; k += step) {
    const r = triN(tris, k); if (!r) continue;
    N.push(r);
    const key = Math.round(r[0] * 20) + ',' + Math.round(r[1] * 20) + ',' + Math.round(r[2] * 20);
    const b = bins.get(key);
    if (b) { b[0] += r[0] * r[3]; b[1] += r[1] * r[3]; b[2] += r[2] * r[3]; b[3] += r[3]; } else bins.set(key, [r[0] * r[3], r[1] * r[3], r[2] * r[3], r[3]]);
  }
  const cand = [...bins.values()].sort((a, b) => b[3] - a[3]).slice(0, 24).map(b => { const l = Math.hypot(b[0], b[1], b[2]) || 1; return [b[0] / l, b[1] / l, b[2] / l]; });
  cand.push([0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]);
  // vertici campionati per altezza e contatto
  const V = [];
  for (let k = 0; k < n; k += step) { const p = k * 9; V.push(tris[p], tris[p + 1], tris[p + 2], tris[p + 3], tris[p + 4], tris[p + 5], tris[p + 6], tris[p + 7], tris[p + 8]); }
  let total = 0; for (const r of N) total += r[3];
  const cos45 = Math.cos(45 * Math.PI / 180);
  let best = null, bestS = -Infinity;
  for (const d of cand) {
    // d = direzione che va in basso (-Z)
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < V.length; i += 3) { const h = -(V[i] * d[0] + V[i + 1] * d[1] + V[i + 2] * d[2]); if (h < lo) lo = h; if (h > hi) hi = h; }
    let contact = 0, over = 0;
    for (let k = 0, j = 0; k < n; k += step, j++) {
      const r = triN(tris, k); if (!r) continue;
      const down = r[0] * d[0] + r[1] * d[1] + r[2] * d[2]; // 1 = faccia rivolta verso il piatto
      if (down < cos45) continue;
      const p = k * 9;
      const hz = -((tris[p] + tris[p + 3] + tris[p + 6]) * d[0] + (tris[p + 1] + tris[p + 4] + tris[p + 7]) * d[1] + (tris[p + 2] + tris[p + 5] + tris[p + 8]) * d[2]) / 3;
      if (down > 0.996 && hz - lo < 0.15) contact += r[3]; else if (hz - lo > 0.3) over += r[3] * (down - cos45) / (1 - cos45);
    }
    const height = hi - lo;
    const s = contact / total * 3 - over / total * 4 - height / 260 * 0.4;
    if (s > bestS) { bestS = s; best = d; }
  }
  const R = fromTo(best, [0, 0, -1]);
  // giro attorno a Z per occupare meno piatto (rettangolo più piccolo)
  let bestA = 0, bestArea = Infinity;
  for (let a = 0; a < 90; a += 3) {
    const M = mul(rotZ(a), R);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < V.length; i += 3) {
      const x = M[0] * V[i] + M[1] * V[i + 1] + M[2] * V[i + 2], y = M[3] * V[i] + M[4] * V[i + 1] + M[5] * V[i + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const ar = (x1 - x0) * (y1 - y0);
    if (ar < bestArea - 1e-6) { bestArea = ar; bestA = a; }
  }
  return mul(rotZ(bestA), R);
}

/** Rotazione per appoggiare sul piatto la faccia con normale n (coord. stampante). */
export function layFlat(nrm) {
  const l = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1;
  return fromTo([nrm[0] / l, nrm[1] / l, nrm[2] / l], [0, 0, -1]);
}

/**
 * Dispone sul piatto più oggetti (ognuno ripetuto n volte), centrati sul piano.
 * items: [{ tris (già ruotati e scalati), n }]. Restituisce { tris, size, fits, counts: [triangoli per copia] }.
 * Le copie restano nell'ordine: item0 copia 1..n, item1 copia 1..n, …
 */
export function arrange(items, gap = 6) {
  const W = BED.x - 6, D = BED.y - 6;
  const boxes = [];
  items.forEach((it, idx) => { const b = bbox(it.tris); for (let c = 0; c < it.n; c++) boxes.push({ idx, b, w: b.size[0], d: b.size[1] }); });
  // a ripiani: righe da sinistra a destra, partendo dai pezzi più profondi
  const order = boxes.map((b, i) => i).sort((a, b) => boxes[b].d - boxes[a].d || boxes[b].w - boxes[a].w);
  let x = 0, y = 0, rowD = 0, maxW = 0;
  for (const i of order) {
    const bx = boxes[i];
    if (x > 0 && x + bx.w > W) { y += rowD + gap; x = 0; rowD = 0; }
    bx.x = x; bx.y = y; x += bx.w + gap; rowD = Math.max(rowD, bx.d); maxW = Math.max(maxW, bx.x + bx.w);
  }
  const totD = y + rowD, ox = -maxW / 2, oy = totD / 2; // la prima riga va dietro (Y alta)
  let len = 0; for (const bx of boxes) len += items[bx.idx].tris.length;
  const out = new Float32Array(len);
  let o = 0, maxH = 0;
  for (const bx of boxes) {
    const t = items[bx.idx].tris, b = bx.b;
    const dx = ox + bx.x - b.min[0], dy = oy - bx.y - bx.d - b.min[1], dz = -b.min[2];
    for (let i = 0; i < t.length; i += 3) { out[o + i] = t[i] + dx; out[o + i + 1] = t[i + 1] + dy; out[o + i + 2] = t[i + 2] + dz; }
    o += t.length; maxH = Math.max(maxH, b.size[2]);
  }
  const size = [maxW, totD, maxH];
  return { tris: out, size, fits: maxW <= W + 2 && totD <= D + 2 && maxH <= BED.z, count: boxes.length };
}

/** Quante copie stanno al massimo sul piatto (stima veloce). */
export function maxCopies(tris, gap = 6) {
  const b = bbox(tris), W = BED.x - 6, D = BED.y - 6;
  const c = Math.floor((W + gap) / (b.size[0] + gap)), r = Math.floor((D + gap) / (b.size[1] + gap));
  return Math.max(1, c * r);
}
