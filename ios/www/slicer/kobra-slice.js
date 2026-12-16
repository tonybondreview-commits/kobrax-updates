// Slicing nel telefono. Motore principale: OrcaSlicer in WebAssembly (kobra-orca.js).
// Motore classico (riserva e calibrazioni): CuraEngine compilato in WebAssembly (progetto cura-wasm).
import { CuraWASM } from './cura-engine.js';
import { buildDefinition, slicerFooter, MATERIALS, QUALITIES } from './kobra-profile.js';
import { toBinarySTL } from './kobra-model.js';

// CuraEngine in WebAssembly regge un solo slicing per istanza: ne tengo sempre una pronta in anticipo,
// così quando premi "Prepara" il motore è già caricato (sul telefono avviarlo costa diversi secondi).
let ready = null;

function spawn() {
  const s = new CuraWASM({ definition: buildDefinition({}), overrides: [], transfer: false });
  const p = s.load().then(() => s);
  p.catch(() => { if (ready === p) ready = null; });
  return p;
}

function warmUpCura() { if (!ready) ready = spawn(); return ready.then(() => true, () => false); }

/** Prepara il motore in anticipo (mentre l'utente sceglie le impostazioni). */
export function warmUp(engine) {
  if (engine === 'classic') return warmUpCura();
  return import('./kobra-orca.js').then(o => o.warmUp()).then(ok => ok || warmUpCura(), () => warmUpCura());
}

/**
 * Sceglie il motore: Orca (predefinito) oppure il classico. Le calibrazioni usano il classico
 * (le loro modifiche al G-code sono fatte su quel formato). Se Orca non riesce, riprovo col classico
 * e lo segnalo nel risultato (fallback).
 */
export async function sliceModel(tris, opts, onProgress) {
  if (opts.engine !== 'classic' && !opts.calib) {
    try {
      const o = await import('./kobra-orca.js');
      return await o.sliceOrca(tris, opts, onProgress);
    } catch (e) {
      if ((opts.signal && opts.signal.aborted) || /annullato/.test(e && e.message)) throw e;
      const r = await sliceCura(tris, opts, onProgress);
      r.fallback = String(e && e.message || e);
      return r;
    }
  }
  return sliceCura(tris, opts, onProgress);
}

async function takeEngine() {
  const p = ready || spawn();
  ready = null;
  try { return await p; } catch (e) { return spawn(); }
}

// impostazioni che ogni estrusore in più deve avere (il primo le prende dal profilo base)
const EXTRUDER_KEYS = {
  extruder_prime_pos_x: 0, extruder_prime_pos_y: 0, extruder_prime_pos_z: 0, machine_extruder_cooling_fan_number: 0,
  machine_extruder_end_pos_x: 0, machine_extruder_end_pos_y: 0, machine_extruder_end_pos_abs: false,
  machine_extruder_start_pos_x: 0, machine_extruder_start_pos_y: 0, machine_extruder_start_pos_abs: false,
  machine_nozzle_offset_x: 0, machine_nozzle_offset_y: 0, machine_nozzle_size: 0.4, material_diameter: 1.75,
  machine_nozzle_id: 'unknown', machine_extruder_start_code: '', machine_extruder_end_code: '',
};

function command(n, globals) {
  const a = ['slice', '-j', 'definitions/printer.def.json', '-o', 'Model.gcode'];
  for (const [k, v] of Object.entries(globals)) a.push('-s', `${k}=${v}`);
  for (let e = 0; e < n; e++) {
    a.push(`-e${e}`);
    for (const [k, v] of Object.entries(e === 0 ? { material_diameter: 1.75, machine_nozzle_size: 0.4 } : EXTRUDER_KEYS)) a.push('-s', `${k}=${v}`);
  }
  return a;
}

/**
 * Modelli molto dettagliati (scansioni, sculture): unisco i vertici più vicini di `cell` mm.
 * Sotto 0,2 mm l'ugello da 0,4 non vede differenze, ma il motore lavora molto meno.
 */
export function simplify(t, cell) {
  const n = t.length / 9, out = new Float32Array(t.length);
  const map = new Map(), inv = 1 / cell;
  const id = (x, y, z) => {
    const k = Math.round(x * inv) + ',' + Math.round(y * inv) + ',' + Math.round(z * inv);
    let v = map.get(k); if (!v) map.set(k, v = [x, y, z]); return v;
  };
  let o = 0;
  for (let i = 0; i < n; i++) {
    const b = i * 9;
    const a = id(t[b], t[b + 1], t[b + 2]), c = id(t[b + 3], t[b + 4], t[b + 5]), d = id(t[b + 6], t[b + 7], t[b + 8]);
    if (a === c || c === d || a === d) continue;
    out[o++] = a[0]; out[o++] = a[1]; out[o++] = a[2]; out[o++] = c[0]; out[o++] = c[1]; out[o++] = c[2]; out[o++] = d[0]; out[o++] = d[1]; out[o++] = d[2];
  }
  return out.slice(0, o);
}
const lighten = (t, total) => total > 200000 ? simplify(t, total > 600000 ? 0.2 : 0.12) : t;

/**
 * tris: triangoli già posizionati sul piano; opts: vedi buildDefinition + { colorRgb, parts, colors }
 * opts.parts (multicolore): [{ tris, tool }] con tool 0..n-1 = colore n.
 * Restituisce { gcode (stringa), seconds, filamentMm, grams, toolGrams }
 */
async function sliceCura(tris, opts, onProgress) {
  const parts = opts.parts && opts.parts.length > 1 ? opts.parts : null;
  const n = parts ? Math.max(...parts.map(p => p.tool)) + 1 : 1;
  const def = buildDefinition(opts);
  if (opts.extra) for (const [k, v] of Object.entries(opts.extra)) def.printer.overrides[k] = { default_value: v };
  if (n > 1) {
    const o = def.printer.overrides, tN = o.material_print_temperature.default_value;
    Object.assign(o, {
      machine_extruder_count: { default_value: n }, machine_extruders_share_heater: { default_value: true },
      // un solo ugello: niente cambi di temperatura a ogni cambio colore
      material_initial_print_temperature: { default_value: tN }, material_final_print_temperature: { default_value: tN },
      material_standby_temperature: { default_value: tN },
      // il taglio e lo spurgo li fa il firmware della Kobra X (come Anycubic Slicer Next)
      switch_extruder_retraction_amount: { default_value: 0 }, prime_tower_enable: { default_value: false },
      ooze_shield_enabled: { default_value: false }, adhesion_extruder_nr: { default_value: 0 },
    });
  }

  const s = await takeEngine();
  let res;
  const sig = opts.signal;
  try {
    if (sig && sig.aborted) throw new Error('annullato');
    await s.worker.removeDefinitions();
    await s.worker.addDefinitions(def);
    const args = command(n, n > 1 ? { adhesion_extruder_nr: 0, switch_extruder_retraction_amount: 0 } : {});
    const files = {};
    if (parts) {
      // ogni colore è un file STL caricato sul suo estrusore; le zone dipinte sono "cutting mesh":
      // ritagliano il pezzo principale e quella parte si stampa col loro colore
      const byKey = new Map();
      for (const p of parts) { const k = (p.cut ? 100 : 0) + p.tool; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(p.tris); }
      let first = true;
      for (const [k, list] of [...byKey.entries()].sort((a, b) => a[0] - b[0])) {
        const tool = k % 100, cut = k >= 100;
        const len = list.reduce((x, t) => x + t.length, 0), all = new Float32Array(len);
        let o = 0; for (const t of list) { all.set(t, o); o += t.length; }
        const allL = cut ? all : lighten(all, tris.length / 9);
        const fname = first ? 'Model.stl' : `Part${k}.stl`;
        if (first) files.__main = toBinarySTL(allL); else files[fname] = toBinarySTL(allL);
        args.push(`-e${tool}`, '-l', fname, '-s', `extruder_nr=${tool}`);
        if (cut) args.push('-s', 'cutting_mesh=true', '-s', 'meshfix_union_all=true');
        first = false;
      }
    } else {
      files.__main = toBinarySTL(lighten(tris, tris.length / 9));
      args.push('-e0', '-l', 'Model.stl');
    }
    s.config.command = args.join(' ');
    const extra = Object.assign({}, files); delete extra.__main;
    s.config.overrides = { __files: extra };
    if (onProgress) s.on('progress', p => onProgress(Math.round(p)));
    const run = s.slice(files.__main, 'stl');
    // annullabile: chiudo il motore a metà lavoro (serve allo slicing anticipato)
    res = sig ? await Promise.race([run, new Promise((_, rej) => sig.addEventListener('abort', () => rej(new Error('annullato')), { once: true }))]) : await run;
  } finally {
    // istanza usata: la chiudo e ne preparo subito un'altra in sottofondo
    if (sig && sig.aborted) s.kill(); else s.destroy().catch(() => { });
    setTimeout(() => warmUp(), 300);
  }

  let gcode = new TextDecoder().decode(new Uint8Array(res.gcode));
  if (!/;LAYER:\d/.test(gcode)) throw new Error('Il motore di slicing non ha prodotto il file: riprova');
  if (n > 1) gcode = multiColorPost(gcode);
  const meta = res.metadata || {};
  const seconds = Number(meta.printTime) || 0;
  const toolMm = extrusionByTool(gcode, n);
  const filamentMm = toolMm.reduce((a, b) => a + b, 0) || (Number(meta.filamentUsage) || 0) / (Math.PI * 0.875 * 0.875);
  const m = MATERIALS[opts.material] || MATERIALS.PLA;
  const g = mm => Math.PI * 0.875 * 0.875 * mm / 1000 * (m.density || 1.24);
  const settings = { layer: (QUALITIES[opts.quality] || QUALITIES.standard).layer, infill: opts.infill ?? 15, pattern: opts.pattern || 'grid',
    walls: opts.walls ?? 2, supports: opts.supports || 'none', tree: !!opts.supportTree, adhesion: opts.adhesion || 'skirt', ironing: !!opts.ironing,
    nozzle: Math.round(opts.nozzle ?? m.nozzle) + (opts.wet ? 5 : 0), bed: Math.round(opts.bed ?? m.bed) };
  gcode += slicerFooter({ material: opts.material, colorRgb: opts.colorRgb || [255, 255, 255], filamentMm, seconds, settings,
    colors: n > 1 ? (opts.colors || []).slice(0, n) : null, toolMm: n > 1 ? toolMm : null });
  const layers = +((/;LAYER_COUNT:(\d+)/.exec(gcode) || [])[1] || 0);
  return { gcode, seconds, filamentMm, grams: g(filamentMm), toolGrams: toolMm.map(g), layers, engine: 'classic' };
}

/**
 * G-code multicolore per la Kobra X:
 * - sul primo strato CuraEngine "innesca" ogni colore con un giro di gonna: lo tolgo, è un cambio colore inutile;
 * - ogni cambio colore va tra ; FLUSH_START e ; FLUSH_END, come fa Anycubic Slicer Next: taglio e spurgo li fa il firmware;
 * - dopo il cambio riporto l'ugello all'altezza dello strato.
 */
export function multiColorPost(g) {
  const L = g.split('\n');
  // 1) via i blocchi del primo strato che contengono solo gonna/brim di innesco
  let layer = -1, cur = null;
  const tIdx = [];
  for (let i = 0; i < L.length; i++) {
    const s = L[i];
    if (s.startsWith(';LAYER:')) layer = +s.slice(7);
    const m = /^T(\d+)\s*$/.exec(s);
    if (m) tIdx.push({ i, t: +m[1], layer });
  }
  const drop = new Set();
  for (let k = 0; k < tIdx.length; k++) {
    const a = tIdx[k];
    if (a.layer !== 0) continue;
    const end = k + 1 < tIdx.length ? tIdx[k + 1].i : L.length;
    // blocco che stampa solo la gonna di innesco (spesso il cambio di ritorno è già nello strato dopo)
    const types = new Set();
    for (let i = a.i + 1; i < end; i++) if (L[i].startsWith(';TYPE:')) types.add(L[i].slice(6).trim());
    if (k > 0 && types.size && [...types].every(t => t === 'SKIRT')) {
      for (let i = a.i; i < end; i++) {
        const s = L[i];
        // tengo cambi strato, azzeramenti E e spostamenti senza estrusione
        if (s.startsWith(';LAYER') || /^G92 /.test(s) || (/^G[01]\b/.test(s) && !/\bE[-\d.]/.test(s))) continue;
        drop.add(i);
      }
    }
  }
  // 2) cambi colore veri tra i marcatori FLUSH; via i cambi verso lo stesso colore
  const out = [];
  let z = 0, seenStart = false;
  cur = null;
  for (let i = 0; i < L.length; i++) {
    if (drop.has(i)) continue;
    const s = L[i];
    const zm = /^G[01]\b.*\bZ([\d.]+)/.exec(s);
    if (zm && seenStart) z = +zm[1];
    if (s.startsWith(';LAYER:') && !seenStart) {
      seenStart = true;
      // il primo colore lo carica il firmware (slot del colore 1); se si parte da un altro colore, cambio subito
      if (cur !== null && cur !== 0) out.push('; FLUSH_START', 'T' + cur, '; FLUSH_END');
    }
    const m = /^T(\d+)\s*$/.exec(s);
    if (m) {
      const t = +m[1];
      if (cur === null && !seenStart) { cur = t; continue; }   // utensile iniziale: niente T prima dell'avvio
      if (cur === null) cur = 0;
      if (t === cur) continue;
      cur = t;
      out.push('; FLUSH_START', s, '; FLUSH_END');
      if (z > 0) out.push(`G1 Z${z.toFixed(3)} F1200`);
      continue;
    }
    out.push(s);
  }
  return out.join('\n');
}

/** mm di filo estruso per ogni colore (estrusione assoluta, G92 E0 ai cambi). */
function extrusionByTool(g, n) {
  const mm = new Array(n).fill(0);
  let t = 0, e = 0, rel = false;
  for (const s of g.split('\n')) {
    if (s[0] === 'T') { const m = /^T(\d+)/.exec(s); if (m) t = Math.min(n - 1, +m[1]); continue; }
    if (s.startsWith('M83')) { rel = true; continue; }
    if (s.startsWith('M82')) { rel = false; continue; }
    if (s.startsWith('G92')) { const m = /E([-\d.]+)/.exec(s); if (m) e = +m[1]; continue; }
    if (s[0] !== 'G' || (s[1] !== '1' && s[1] !== '0')) continue;
    const m = /\bE([-\d.]+)/.exec(s);
    if (!m) continue;
    const v = +m[1];
    const d = rel ? v : v - e;
    if (!rel) e = v;
    if (d > 0) mm[t] += d;
  }
  return mm;
}
