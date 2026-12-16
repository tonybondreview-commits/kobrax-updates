// Lettura dei modelli: STL (binario/testo) e 3MF (anche i progetti MakerWorld/Bambu
// con più piastre e oggetti in file separati). Restituisce triangoli pronti per lo slicer.
import { unzipSync, strFromU8 } from './fflate.js';
import { BED } from './kobra-profile.js';

// ---------------------------------------------------------------- STL
export function parseSTL(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength >= 84) {
    const n = dv.getUint32(80, true);
    if (84 + n * 50 === buf.byteLength) {
      const t = new Float32Array(n * 9);
      for (let i = 0; i < n; i++) {
        const o = 84 + i * 50 + 12;
        for (let j = 0; j < 9; j++) t[i * 9 + j] = dv.getFloat32(o + j * 4, true);
      }
      return t;
    }
  }
  const text = new TextDecoder().decode(new Uint8Array(buf));
  const v = [];
  const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  let m;
  while ((m = re.exec(text))) v.push(+m[1], +m[2], +m[3]);
  if (!v.length) throw new Error('File STL non valido');
  return new Float32Array(v);
}

// ---------------------------------------------------------------- 3MF
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
function parseMatrix(s) {
  if (!s) return IDENTITY;
  const a = s.trim().split(/\s+/).map(Number);
  return a.length === 12 ? a : IDENTITY;
}
// convenzione 3MF: vettore riga, x' = x*m00 + y*m10 + z*m20 + m30
function mul(a, b) { // a poi b
  const r = new Array(12);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  for (let j = 0; j < 3; j++) r[9 + j] = a[9] * b[j] + a[10] * b[3 + j] + a[11] * b[6 + j] + b[9 + j];
  return r;
}

function children(el, name) { return Array.from(el.children).filter(c => c.localName === name); }
function child(el, name) { return children(el, name)[0]; }

function readModelDoc(files, path) {
  const key = path.replace(/^\//, '');
  const f = files[key] || files[Object.keys(files).find(k => k.toLowerCase() === key.toLowerCase())];
  if (!f) return null;
  // le mesh (la parte enorme del file) le tolgo prima del DOMParser e le leggo a mano: molto più veloce
  const meshes = [];
  const txt = strFromU8(f).replace(/<((?:[\w-]+:)?mesh)\b[^>]*>([\s\S]*?)<\/\1>/g, (m, tag, inner) => { meshes.push(inner); return `<${tag} data-k="${meshes.length - 1}"/>`; });
  const doc = new DOMParser().parseFromString(txt, 'application/xml');
  doc.__meshes = meshes;
  return doc;
}

// lettura veloce di <vertices> e <triangles> senza DOM
function num(s, from, to, name) {
  const k = s.indexOf(name, from);
  if (k < 0 || k > to) return NaN;
  const a = k + name.length, q = s.indexOf('"', a);
  return +s.slice(a, q);
}
function fastMesh(inner) {
  const vx = [];
  let i = inner.indexOf('<vertex');
  while (i >= 0) {
    const e = inner.indexOf('>', i);
    vx.push(num(inner, i, e, ' x="'), num(inner, i, e, ' y="'), num(inner, i, e, ' z="'));
    i = inner.indexOf('<vertex', e);
  }
  const idx = [];
  const hasPaint = inner.indexOf('paint_color=') >= 0 || inner.indexOf('mmu_segmentation=') >= 0;
  const paints = hasPaint ? new Map() : null;
  let j = inner.indexOf('<triangle ');
  while (j >= 0) {
    const e = inner.indexOf('>', j);
    if (hasPaint) {
      // colori dipinti: stringa esadecimale della suddivisione del triangolo (PrusaSlicer / Bambu / Orca)
      let k = inner.indexOf(' paint_color="', j); let L = 14;
      if (k < 0 || k > e) { k = inner.indexOf(' slic3rpe:mmu_segmentation="', j); L = 28; }
      if (k >= 0 && k < e) { const a = k + L; const str = inner.slice(a, inner.indexOf('"', a)); if (str) paints.set(idx.length / 3, str); }
    }
    idx.push(num(inner, j, e, ' v1="'), num(inner, j, e, ' v2="'), num(inner, j, e, ' v3="'));
    j = inner.indexOf('<triangle ', e);
  }
  const base = new Float32Array(idx.length * 3);
  for (let t = 0, o = 0; t < idx.length; t++, o += 3) { const v = idx[t] * 3; base[o] = vx[v]; base[o + 1] = vx[v + 1]; base[o + 2] = vx[v + 2]; }
  return { base, painted: !!(paints && paints.size), paints };
}

/**
 * Decodifica la pittura di un triangolo (come TriangleSelector::deserialize di PrusaSlicer):
 * nibble letti dall'ultimo carattere; ogni nodo è diviso (1–3 lati) o una foglia con il suo stato (0 = colore del pezzo).
 * I figli arrivano in ordine inverso. emit(9 coordinate, stato) per ogni foglia.
 */
export function decodePaint(str, v, emit) {
  const nib = [];
  for (let i = str.length - 1; i >= 0; i--) nib.push(parseInt(str[i], 16) || 0);
  let p = 0;
  const next = () => (p < nib.length ? nib[p++] : 0);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const node = (t, depth) => {
    const code = next();
    const sides = code & 3;
    if (!sides || depth > 24) {
      let st = code >> 2;
      if ((code & 12) === 12) { const n2 = next(); st = n2 !== 14 ? n2 + 3 : ((next() | (next() << 4)) + 17); }
      emit(t, st);
      return;
    }
    const sp = code >> 2;
    const v0 = t[sp % 3], v1 = t[(sp + 1) % 3], v2 = t[(sp + 2) % 3];
    let ch;
    if (sides === 1) { const m = mid(v2, v1); ch = [[v0, v1, m], [m, v2, v0]]; }
    else if (sides === 2) { const m01 = mid(v1, v0), m02 = mid(v0, v2); ch = [[v0, m01, m02], [m01, v1, m02], [v1, v2, m02]]; }
    else { const m01 = mid(v1, v0), m12 = mid(v2, v1), m02 = mid(v0, v2); ch = [[v0, m01, m02], [m01, v1, m12], [m12, v2, m02], [m01, m12, m02]]; }
    for (let k = ch.length - 1; k >= 0; k--) node(ch[k], depth + 1);
  };
  node([[v[0], v[1], v[2]], [v[3], v[4], v[5]], [v[6], v[7], v[8]]], 0);
}

/**
 * Le zone dipinte diventano volumi: ogni triangolo colorato è "estruso" verso l'interno di `depth` mm.
 * Nello slicer questi volumi tagliano il pezzo principale e si stampano col loro colore.
 */
export function paintPrisms(leaves, depth = 1.0, lift = 0.03) {
  const out = new Float32Array(leaves.length / 9 * 8 * 9);
  let o = 0;
  const put = (a, b, c) => { out.set(a, o); out.set(b, o + 3); out.set(c, o + 6); o += 9; };
  for (let i = 0; i < leaves.length; i += 9) {
    const a = [leaves[i], leaves[i + 1], leaves[i + 2]], b = [leaves[i + 3], leaves[i + 4], leaves[i + 5]], c = [leaves[i + 6], leaves[i + 7], leaves[i + 8]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) continue;
    nx /= len; ny /= len; nz /= len;
    const up = p => [p[0] + nx * lift, p[1] + ny * lift, p[2] + nz * lift];
    const dn = p => [p[0] - nx * depth, p[1] - ny * depth, p[2] - nz * depth];
    const A = up(a), B = up(b), C = up(c), A2 = dn(a), B2 = dn(b), C2 = dn(c);
    put(A, B, C); put(A2, C2, B2);
    put(A, A2, B2); put(A, B2, B);
    put(B, B2, C2); put(B, C2, C);
    put(C, C2, A2); put(C, A2, A);
  }
  return out.slice(0, o);
}

export function parse3MF(buf) {
  const files = unzipSync(new Uint8Array(buf));
  const names = Object.keys(files);

  // file principale dal .rels, altrimenti 3D/3dmodel.model
  let mainPath = '3D/3dmodel.model';
  const rels = files['_rels/.rels'];
  if (rels) {
    const m = strFromU8(rels).match(/Target="([^"]+\.model)"/i);
    if (m) mainPath = m[1].replace(/^\//, '');
  }
  const docs = {};
  const getDoc = p => (docs[p] ??= readModelDoc(files, p));
  const main = getDoc(mainPath);
  if (!main) throw new Error('Nel 3MF manca il modello 3D');

  const meshCache = {};
  // PrusaSlicer: Metadata/Slic3r_PE_model.config
  const prusaVol = {};
  const pcfg = files['Metadata/Slic3r_PE_model.config'];
  if (pcfg) {
    try {
      const x = new DOMParser().parseFromString(strFromU8(pcfg), 'application/xml');
      for (const o of Array.from(x.getElementsByTagName('object'))) {
        const vm = (el, k) => { const m = Array.from(el.children).find(c => c.localName === 'metadata' && c.getAttribute('key') === k); return m ? m.getAttribute('value') : null; };
        const oe = +vm(o, 'extruder') || 0;
        prusaVol[o.getAttribute('id')] = Array.from(o.getElementsByTagName('volume')).map(v => {
          const vt = vm(v, 'volume_type') || 'ModelPart';
          return { first: +v.getAttribute('firstid'), last: +v.getAttribute('lastid'), ext: +vm(v, 'extruder') || oe || 0, skip: vt !== 'ModelPart' };
        });
      }
    } catch (e) { }
  }
  // triangoli (già trasformati) di un oggetto, con i suoi componenti
  // colore (estrusore 1..n) e tipo di ogni pezzo, da Metadata/model_settings.config (Bambu/Orca)
  const objExt = {}, partInfo = {};
  let painted = false;
  function objectTris(docPath, id, transform, out, depth = 0, ext = 1, top = null) {
    if (depth > 8) return;
    const doc = getDoc(docPath);
    if (!doc) return;
    const obj = Array.from(doc.getElementsByTagName('object')).find(o => o.getAttribute('id') === String(id));
    if (!obj) return;
    const mesh = child(obj, 'mesh');
    if (mesh) {
      const ck = docPath + '#' + id;
      let fm = meshCache[ck];
      if (!fm) {
        fm = fastMesh(doc.__meshes[+mesh.getAttribute('data-k')] || '');
        meshCache[ck] = fm;
      }
      const base = fm.base;
      const m = transform, r = new Float32Array(base.length);
      for (let i = 0; i < base.length; i += 3) {
        const x = base[i], y = base[i + 1], z = base[i + 2];
        r[i] = x * m[0] + y * m[3] + z * m[6] + m[9];
        r[i + 1] = x * m[1] + y * m[4] + z * m[7] + m[10];
        r[i + 2] = x * m[2] + y * m[5] + z * m[8] + m[11];
      }
      const pv = docPath === mainPath ? prusaVol[id] : null;
      if (pv && pv.length) {
        // un pezzo per volume PrusaSlicer
        for (const v of pv) { if (v.skip) continue; out.push({ ext: v.ext || ext, tris: r.slice(v.first * 9, (v.last + 1) * 9) }); }
      } else out.push({ ext, tris: r });
      if (fm.paints && fm.paints.size) {
        // zone dipinte a pennello → un volume per colore (lo stato 0 è il colore del pezzo)
        const byState = new Map();
        for (const [ti, str] of fm.paints) {
          decodePaint(str, r.subarray(ti * 9, ti * 9 + 9), (t, st) => {
            const e = st > 0 ? st : ext;
            if (e === ext) return;
            let a = byState.get(e); if (!a) byState.set(e, a = []);
            a.push(t[0][0], t[0][1], t[0][2], t[1][0], t[1][1], t[1][2], t[2][0], t[2][1], t[2][2]);
          });
        }
        for (const [e, a] of byState) { out.push({ ext: e, tris: paintPrisms(new Float32Array(a)), cut: true }); painted = true; }
      }
    }
    const comps = child(obj, 'components');
    if (comps) for (const c of children(comps, 'component')) {
      const path = c.getAttribute('p:path') || c.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'path') || '/' + docPath;
      const cid = c.getAttribute('objectid');
      const pi = top != null && partInfo[top] ? partInfo[top][cid] : null;
      if (pi && pi.skip) continue; // modificatori, volumi negativi, blocchi supporti: non si stampano
      objectTris(path.replace(/^\//, ''), cid, mul(parseMatrix(c.getAttribute('transform')), transform), out, depth + 1, pi && pi.ext ? pi.ext : ext, top);
    }
  }

  // oggetti sulla piastra
  const build = main.getElementsByTagName('build')[0];
  const items = build ? Array.from(build.getElementsByTagName('item')) : [];
  const objNames = {};
  for (const o of Array.from(main.getElementsByTagName('object'))) objNames[o.getAttribute('id')] = o.getAttribute('name') || '';

  // piastre Bambu/Orca (Metadata/model_settings.config)
  const plates = [];
  const cfg = files['Metadata/model_settings.config'];
  const mdv = (el, k) => { const m = Array.from(el.children).find(c => c.localName === 'metadata' && c.getAttribute('key') === k); return m ? m.getAttribute('value') : null; };
  if (cfg) {
    const x = new DOMParser().parseFromString(strFromU8(cfg), 'application/xml');
    for (const o of Array.from(x.getElementsByTagName('object'))) {
      const oid = o.getAttribute('id');
      const nm = mdv(o, 'name');
      if (nm) objNames[oid] = nm;
      const e = +mdv(o, 'extruder'); if (e > 0) objExt[oid] = e;
      const parts = partInfo[oid] = {};
      for (const pt of Array.from(o.children).filter(c => c.localName === 'part')) {
        const sub = pt.getAttribute('subtype') || 'normal_part';
        const pe = +mdv(pt, 'extruder');
        parts[pt.getAttribute('id')] = { ext: pe > 0 ? pe : null, skip: sub !== 'normal_part' };
      }
    }
    for (const p of Array.from(x.getElementsByTagName('plate'))) {
      const meta = k => (Array.from(p.children).find(c => c.localName === 'metadata' && c.getAttribute('key') === k) || {}).getAttribute?.('value');
      const ids = Array.from(p.getElementsByTagName('model_instance')).map(mi => {
        const md = Array.from(mi.children).find(c => c.getAttribute('key') === 'object_id');
        return md && md.getAttribute('value');
      }).filter(Boolean);
      const n = meta('plater_id') || String(plates.length + 1);
      plates.push({ id: n, name: meta('plater_name') || '', objectIds: ids, thumb: files[`Metadata/plate_${n}.png`] || null, gcode: files[`Metadata/plate_${n}.gcode`] || null });
    }
  }
  if (!plates.length) plates.push({ id: '1', name: '', objectIds: items.map(i => i.getAttribute('objectid')), thumb: files['Metadata/plate_1.png'] || files['Metadata/thumbnail.png'] || null, gcode: files['Metadata/plate_1.gcode'] || null });

  // per quale stampante è stato preparato?
  let printerModel = '', filamentColors = [];
  const ps = files['Metadata/project_settings.config'];
  let fileSettings = null;
  if (ps) { try { const j = JSON.parse(strFromU8(ps)); printerModel = j.printer_model || ''; filamentColors = (j.filament_colour || j.filament_color || []).map(c => c && (c[0] === '#' ? c : '#' + c)); fileSettings = readFileSettings(j); } catch (e) { } }

  const result = [];
  for (const pl of plates) {
    const parts = [];
    const names = [];
    for (const it of items) {
      const oid = it.getAttribute('objectid');
      if (!pl.objectIds.includes(oid)) continue;
      if (it.getAttribute('printable') === '0') continue;
      objectTris(mainPath, oid, parseMatrix(it.getAttribute('transform')), parts, 0, objExt[oid] || 1, oid);
      if (objNames[oid]) names.push(objNames[oid]);
    }
    if (!parts.length) continue;
    // raggruppo per colore: i triangoli restano in fila per colore (serve all'anteprima)
    // gruppi: pezzi pieni per colore, poi le zone dipinte (volumi che "tagliano") per colore
    const byKey = new Map();
    for (const p of parts) { const k = (p.cut ? 1000 : 0) + p.ext; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(p.tris); }
    const keys = [...byKey.keys()].sort((a, b) => a - b);
    const total = parts.reduce((s, p) => s + p.tris.length, 0);
    const tris = new Float32Array(total);
    const groups = [];
    let o = 0;
    for (const k of keys) { const st = o; for (const t of byKey.get(k)) { tris.set(t, o); o += t.length; } groups.push({ ext: k % 1000, cut: k >= 1000, start: st / 9, count: (o - st) / 9 }); }
    result.push({
      id: pl.id,
      name: pl.name || (names.length ? names.slice(0, 2).join(', ') + (names.length > 2 ? '…' : '') : 'Piastra ' + pl.id),
      tris, groups,
      thumb: pl.thumb ? URL.createObjectURL(new Blob([pl.thumb], { type: 'image/png' })) : null,
      gcode: pl.gcode,
    });
  }
  if (!result.length) throw new Error('Nel 3MF non ci sono oggetti stampabili');
  return { plates: result, printerModel, filamentColors, painted, files: names.length, fileSettings };
}

// ---------------------------------------------------------------- posizionamento
export function bounds(t) {
  const b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < t.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = t[i + k]; if (v < b.min[k]) b.min[k] = v; if (v > b.max[k]) b.max[k] = v;
  }
  b.size = [0, 1, 2].map(k => b.max[k] - b.min[k]);
  return b;
}

/**
 * Impostazioni di stampa salvate nel 3MF da Orca / Bambu Studio / Anycubic Slicer Next
 * (chi ha preparato il file ha già deciso supporti, pareti, riempimento…): le riuso al posto delle mie scelte automatiche.
 */
function readFileSettings(j) {
  const v = k => { const x = j[k]; return Array.isArray(x) ? x[0] : x; };
  if (v('layer_height') == null && v('enable_support') == null) return null;
  const r = {};
  const lh = +v('layer_height');
  if (lh > 0) r.quality = lh <= 0.13 ? 'fine' : lh <= 0.18 ? 'quality' : lh <= 0.23 ? 'standard' : 'draft';
  const w = parseInt(v('wall_loops')); if (w > 0) r.walls = Math.min(6, w);
  const inf = parseFloat(v('sparse_infill_density')); if (isFinite(inf)) r.infill = Math.max(0, Math.min(100, Math.round(inf)));
  const pat = { grid: 'grid', gyroid: 'gyroid', cubic: 'cubic', triangles: 'triangles', line: 'lines', lightning: 'lightning', rectilinear: 'lines', alignedrectilinear: 'lines' }[v('sparse_infill_pattern')];
  if (pat) r.pattern = pat;
  if (v('enable_support') != null) {
    const on = String(v('enable_support')) === '1';
    r.supports = !on ? 'none' : String(v('support_on_build_plate_only')) === '1' ? 'buildplate' : 'everywhere';
    r.supportTree = on && /tree/.test(String(v('support_type') || ''));
  }
  const bt = v('brim_type'), sk = +v('skirt_loops');
  if (bt != null) r.adhesion = bt && bt !== 'no_brim' ? 'brim' : sk > 0 ? 'skirt' : 'none';
  if (v('ironing_type') != null) r.ironing = v('ironing_type') !== 'no ironing';
  return r;
}

/** Centra in X/Y sull'origine (CuraEngine poi lo sposta al centro del piano) e appoggia a Z=0. */
export function placeOnBed(t) {
  const b = bounds(t);
  const dx = -(b.min[0] + b.max[0]) / 2, dy = -(b.min[1] + b.max[1]) / 2, dz = -b.min[2];
  const r = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 3) { r[i] = t[i] + dx; r[i + 1] = t[i + 1] + dy; r[i + 2] = t[i + 2] + dz; }
  const fits = b.size[0] <= BED.x - 4 && b.size[1] <= BED.y - 4 && b.size[2] <= BED.z;
  return { tris: r, size: b.size, fits };
}

export function toBinarySTL(t) {
  const n = t.length / 9;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50;
    const p = i * 9;
    const ux = t[p + 3] - t[p], uy = t[p + 4] - t[p + 1], uz = t[p + 5] - t[p + 2];
    const vx = t[p + 6] - t[p], vy = t[p + 7] - t[p + 1], vz = t[p + 8] - t[p + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    for (let j = 0; j < 9; j++) dv.setFloat32(o + 12 + j * 4, t[p + j], true);
  }
  return buf;
}

// ---------------------------------------------------------------- anteprima
/** Disegna il modello in vista isometrica con ombreggiatura piatta. */
export function drawPreview(canvas, t, color = '#5E5CE6') {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const n = t.length / 9;
  const step = Math.max(1, Math.ceil(n / 120000));
  const ca = Math.cos(Math.PI / 4), sa = Math.sin(Math.PI / 4), ce = Math.cos(0.6), se = Math.sin(0.6);
  const P = (x, y, z) => { const rx = x * ca - y * sa, ry = x * sa + y * ca; return [rx, -(z * ce - ry * se), ry * ce + z * se]; };
  const faces = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const L = [0.35, -0.55, 0.75]; const ll = Math.hypot(...L);
  for (let i = 0; i < n; i += step) {
    const p = i * 9;
    const a = P(t[p], t[p + 1], t[p + 2]), b = P(t[p + 3], t[p + 4], t[p + 5]), c = P(t[p + 6], t[p + 7], t[p + 8]);
    const ux = t[p + 3] - t[p], uy = t[p + 4] - t[p + 1], uz = t[p + 5] - t[p + 2];
    const vx = t[p + 6] - t[p], vy = t[p + 7] - t[p + 1], vz = t[p + 8] - t[p + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const light = Math.max(0, (nx * L[0] + ny * L[1] + nz * L[2]) / nl / ll);
    faces.push([a, b, c, (a[2] + b[2] + c[2]) / 3, 0.35 + 0.65 * light]);
    for (const q of [a, b, c]) { if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0]; if (q[1] < minY) minY = q[1]; if (q[1] > maxY) maxY = q[1]; }
  }
  faces.sort((f, g) => f[3] - g[3]);
  const sc = 0.86 * Math.min(W / (maxX - minX || 1), H / (maxY - minY || 1));
  const ox = W / 2 - sc * (minX + maxX) / 2, oy = H / 2 - sc * (minY + maxY) / 2;
  const r = parseInt(color.slice(1, 3), 16), g = parseInt(color.slice(3, 5), 16), bl = parseInt(color.slice(5, 7), 16);
  for (const f of faces) {
    const k = f[4];
    ctx.fillStyle = `rgb(${r * k | 0},${g * k | 0},${bl * k | 0})`;
    ctx.beginPath();
    ctx.moveTo(ox + sc * f[0][0], oy + sc * f[0][1]);
    ctx.lineTo(ox + sc * f[1][0], oy + sc * f[1][1]);
    ctx.lineTo(ox + sc * f[2][0], oy + sc * f[2][1]);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.6; ctx.stroke();
  }
}
