// Anteprima degli strati: legge il G-code e ricava i segmenti in cui l'ugello estrude,
// strato per strato, con il colore del tipo di percorso (o del filamento, nel multicolore).
import { BED } from './kobra-profile.js';

export const TYPE_COLORS = {
  'WALL-OUTER': '#FF9F0A', 'WALL-INNER': '#FFD60A', 'SKIN': '#64D2FF', 'FILL': '#BF5AF2',
  'SUPPORT': '#8E8E93', 'SUPPORT-INTERFACE': '#AEAEB2', 'SKIRT': '#30D158', 'PRIME-TOWER': '#FF6961',
};
export const TYPE_NAMES = {
  'WALL-OUTER': 'Parete esterna', 'WALL-INNER': 'Pareti interne', 'SKIN': 'Superfici piene', 'FILL': 'Riempimento',
  'SUPPORT': 'Supporti', 'SUPPORT-INTERFACE': 'Supporti', 'SKIRT': 'Gonna / tesa',
};

// nomi usati da Anycubic Slicer Next / Orca nei file già preparati
const ORCA = { 'outer wall': 'WALL-OUTER', 'inner wall': 'WALL-INNER', 'overhang wall': 'WALL-OUTER', 'sparse infill': 'FILL',
  'internal solid infill': 'SKIN', 'solid infill': 'SKIN', 'top surface': 'SKIN', 'bottom surface': 'SKIN', 'bridge': 'SKIN', 'ironing': 'SKIN',
  'support': 'SUPPORT', 'support interface': 'SUPPORT-INTERFACE', 'support transition': 'SUPPORT', 'skirt': 'SKIRT', 'brim': 'SKIRT', 'prime tower': 'PRIME-TOWER' };
const rgb = hex => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const v = m ? parseInt(m[1], 16) : 0x9aa0b0;
  return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255];
};

/**
 * gcode: testo; toolColors: colori dei filamenti per T0..Tn (multicolore) oppure null (colori per tipo).
 * Restituisce { pos, col, layers: [{ start, end, z, change }], types: [tipi presenti], count }.
 * pos/col: 6 float per segmento (due vertici), in coordinate del visore (centro piatto = 0).
 */
export function parseToolpath(gcode, toolColors, maxSegments = 1200000) {
  let cap = 1 << 16;
  let pos = new Float32Array(cap * 6), col = new Float32Array(cap * 6);
  let n = 0;
  const grow = () => {
    cap *= 2;
    const p = new Float32Array(cap * 6); p.set(pos); pos = p;
    const c = new Float32Array(cap * 6); c.set(col); col = c;
  };
  const ox = BED.x / 2, oy = BED.y / 2;
  const layers = [], typesSeen = new Set();
  let x = 0, y = 0, z = 0, e = 0, relE = false, relXYZ = false;
  let type = '', tool = 0, layer = null, layerZ = 0, changed = false, fillSkip = 0;
  const tc = toolColors ? toolColors.map(rgb) : null;
  let cur = rgb(TYPE_COLORS.FILL);
  const setColor = () => { cur = tc ? (tc[tool] || tc[0]) : rgb(TYPE_COLORS[type] || '#9aa0b0'); };

  const closeLayer = () => { if (layer) { layer.end = n; if (layer.end > layer.start) layers.push(layer); } };
  const L = gcode.split('\n');
  for (let i = 0; i < L.length; i++) {
    const s = L[i];
    const c0 = s.charCodeAt(0);
    if (c0 === 59) { // ';'
      if (s.startsWith(';LAYER:') || s.startsWith(';LAYER_CHANGE')) {
        closeLayer();
        layer = { start: n, end: n, z: layerZ, change: changed, idx: +s.slice(7) };
        changed = false;
      } else if (s.startsWith(';TYPE:')) { const t = s.slice(6).trim(); type = ORCA[t.toLowerCase()] || t; setColor(); }
      else if (s.startsWith('; FLUSH_START') && layer) layer.change = true;
      continue;
    }
    if (c0 === 84) { // 'T'
      const m = /^T(\d+)/.exec(s);
      if (m) { tool = +m[1]; setColor(); if (layer) layer.change = true; else changed = true; }
      continue;
    }
    if (c0 === 77) { // 'M'
      if (s.startsWith('M82')) relE = false; else if (s.startsWith('M83')) relE = true;
      continue;
    }
    if (c0 !== 71) continue; // 'G'
    const d3 = s.charCodeAt(3), cmd3 = !(d3 > 47 && d3 < 58); // G90 sì, G9111 (comando Anycubic) no
    if (cmd3 && s.startsWith('G90')) { relXYZ = false; continue; }
    if (cmd3 && s.startsWith('G91')) { relXYZ = true; continue; }
    if (cmd3 && s.startsWith('G92')) { const m = /E(-?[\d.]+)/.exec(s); if (m) e = +m[1]; continue; }
    const g = s.charCodeAt(1);
    if ((g !== 48 && g !== 49) || (s.charCodeAt(2) > 47 && s.charCodeAt(2) < 58)) continue; // solo G0/G1
    let nx = x, ny = y, nz = z, ne = null;
    const parts = s.split(' ');
    for (let k = 1; k < parts.length; k++) {
      const p = parts[k], ch = p.charCodeAt(0);
      if (ch === 59) break;
      const v = +p.slice(1);
      if (ch === 88) nx = relXYZ ? x + v : v;
      else if (ch === 89) ny = relXYZ ? y + v : v;
      else if (ch === 90) nz = relXYZ ? z + v : v;
      else if (ch === 69) ne = v;
    }
    let extr = false;
    if (ne !== null) {
      const d = relE ? ne : ne - e;
      extr = d > 1e-5;
      e = relE ? e + ne : ne;
    }
    if (extr && (nx !== x || ny !== y) && layer) {
      if (layer.z === 0 || nz > layer.z) layer.z = nz;
      typesSeen.add(type);
      // modelli enormi: dopo il limite salto metà del riempimento (l'anteprima resta leggibile)
      if (n >= maxSegments && (type === 'FILL' ? (fillSkip++ & 1) : n >= maxSegments * 1.3)) { x = nx; y = ny; z = nz; continue; }
      if (n >= cap) grow();
      const o = n * 6;
      pos[o] = x - ox; pos[o + 1] = z; pos[o + 2] = -(y - oy);
      pos[o + 3] = nx - ox; pos[o + 4] = nz; pos[o + 5] = -(ny - oy);
      col[o] = col[o + 3] = cur[0]; col[o + 1] = col[o + 4] = cur[1]; col[o + 2] = col[o + 5] = cur[2];
      n++;
    }
    if (nz !== z) layerZ = nz;
    x = nx; y = ny; z = nz;
  }
  closeLayer();
  return { pos: pos.subarray(0, n * 6), col: col.subarray(0, n * 6), layers, types: [...typesSeen].filter(Boolean), count: n };
}
