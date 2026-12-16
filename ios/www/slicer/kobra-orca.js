// Slicing nel telefono con il motore vero di OrcaSlicer, compilato in WebAssembly (cartella orca/).
// Profili: quelli ufficiali Orca della Kobra X (orca/kobrax-orca.json); sopra metto le scelte fatte nell'app.
import { MATERIALS, QUALITIES, SPEEDS, BED } from './kobra-profile.js';
import { toBinarySTL } from './kobra-model.js';
import { simplify } from './kobra-slice.js';

// Versione del motore senza thread: le WebView di Android e iPhone non permettono la memoria condivisa
// che servirebbe per usare più processori.
const ENGINE = 'orca-engine-st';
const url = f => new URL('./orca/' + f, import.meta.url).href;

let bundleP = null;
const bundle = () => bundleP || (bundleP = fetch(url('kobrax-orca.json')).then(r => {
  if (!r.ok) throw new Error('profili Orca mancanti');
  return r.json();
}).catch(e => { bundleP = null; throw e; }));

// Il motore lo scarico e lo compilo una volta sola qui nella pagina; ogni worker riceve il modulo già pronto.
// Tutto passa dalla pagina, così il worker non deve leggere file (più sicuro dentro le WebView).
let engineP = null;
const engine = () => engineP || (engineP = Promise.all([
  fetch(url(ENGINE + '.js')).then(r => { if (!r.ok) throw new Error('motore Orca mancante'); return r.text(); }),
  fetch(url(ENGINE + '.wasm')).then(r => { if (!r.ok) throw new Error('motore Orca mancante'); return r.arrayBuffer(); })
    .then(b => WebAssembly.compile(b)),
]).then(([js, mod]) => ({ src: URL.createObjectURL(new Blob([js, '\n;(' + WORKER_MAIN.toString() + ')();'], { type: 'text/javascript' })), mod }))
  .catch(e => { engineP = null; throw e; }));

// Codice del worker: avvia il motore e fa UN solo slicing (poi la pagina lo chiude: memoria pulita).
function WORKER_MAIN() {
  let ready = null, onLine = null;
  self.onmessage = async e => {
    const m = e.data;
    if (m.type === 'load') {
      ready = self.OrcaEngine({
        instantiateWasm: (imports, done) => { WebAssembly.instantiate(m.mod, imports).then(inst => done(inst, m.mod)); return {}; },
        print: l => onLine && onLine(l), printErr: () => { },
      });
      ready.then(() => self.postMessage({ type: 'loaded' }), err => self.postMessage({ type: 'error', message: 'Motore Orca non avviato: ' + (err && err.message || err) }));
      return;
    }
    if (m.type !== 'slice') return;
    try {
      const M = await ready;
      for (const [name, data] of Object.entries(m.files)) M.FS.writeFile(name, data);
      const log = [];
      onLine = line => {
        log.push(line);
        const p = /^PROGRESS (\d+)/.exec(line);
        if (p) self.postMessage({ type: 'progress', pct: +p[1] });
      };
      let rc = 0;
      try { rc = M.callMain(['--job', '/job.json']); } catch (err) { if (!(err && err.name === 'ExitStatus')) throw err; rc = err.status; }
      const bad = log.find(l => l.startsWith('ERROR '));
      if (bad) throw new Error(bad.slice(6));
      let gcode;
      try { gcode = M.FS.readFile('/o.gcode'); } catch (x) { throw new Error('il motore non ha prodotto il file (codice ' + rc + ')'); }
      self.postMessage({ type: 'done', gcode, log: log.filter(l => /^(DONE|WARNING|NOTE)/.test(l)) }, [gcode.buffer]);
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err && err.message || err) });
    }
  };
}

// Un worker sempre pronto con il motore già avviato.
let ready = null;
function spawn() {
  const p = engine().then(({ src, mod }) => new Promise((res, rej) => {
    const w = new Worker(src);
    w.onmessage = e => { if (e.data.type === 'loaded') res(w); else if (e.data.type === 'error') { w.terminate(); rej(new Error(e.data.message)); } };
    w.onerror = e => { w.terminate(); rej(new Error('Motore Orca non disponibile' + (e && e.message ? ': ' + e.message : ''))); };
    w.postMessage({ type: 'load', mod });
  }));
  p.catch(() => { if (ready === p) ready = null; });
  return p;
}
export function warmUp() { bundle().catch(() => { }); if (!ready) ready = spawn(); return ready.then(() => true, () => false); }
async function takeWorker() {
  const p = ready || spawn();
  ready = null;
  return p;
}

const PATTERN = { grid: 'grid', gyroid: 'gyroid', cubic: 'cubic', triangles: 'triangles', lines: 'line', lightning: 'lightning' };
// velocità che seguono la scelta "Lenta / Media"
const SPEED_KEYS = ['outer_wall_speed', 'inner_wall_speed', 'sparse_infill_speed', 'internal_solid_infill_speed', 'top_surface_speed',
  'gap_infill_speed', 'support_speed', 'support_interface_speed', 'bridge_speed', 'internal_bridge_speed', 'ironing_speed', 'small_perimeter_speed'];
const lighten = (t, total) => total > 200000 ? simplify(t, total > 600000 ? 0.2 : 0.12) : t;
const hex = rgb => '#' + (rgb || [255, 255, 255]).map(v => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('').toUpperCase();
const first = v => Array.isArray(v) ? v[0] : v;
// L'app tiene il modello centrato sull'origine; Orca vuole le coordinate della stampante (centro piano = 130, 130).
const toBed = t => {
  const r = new Float32Array(t.length), ox = BED.x / 2, oy = BED.y / 2;
  for (let i = 0; i < t.length; i += 3) { r[i] = t[i] + ox; r[i + 1] = t[i + 1] + oy; r[i + 2] = t[i + 2]; }
  return r;
};

/** Profilo Orca completo (stampante + qualità + materiale + scelte dell'utente). */
export function buildOrcaConfig(B, opts) {
  const m = MATERIALS[opts.material] || MATERIALS.PLA;
  const q = QUALITIES[opts.quality] ? opts.quality : 'standard';
  const c = Object.assign({}, B.machine, B.processes[q], B.filaments[opts.material] || B.filaments.PLA);
  const set = (k, v) => { c[k] = v; };
  const vec = (k, v) => { c[k] = [String(v)]; };

  // strati, pareti, riempimento
  set('layer_height', String(QUALITIES[q].layer));
  const infill = Math.max(0, Math.min(100, Number(opts.infill ?? 15)));
  set('sparse_infill_density', infill + '%');
  set('sparse_infill_pattern', PATTERN[opts.pattern] || 'grid');
  set('wall_loops', String(Math.max(1, Math.min(6, Number(opts.walls ?? 2)))));

  // supporti
  const sup = opts.supports && opts.supports !== 'none';
  set('enable_support', sup ? '1' : '0');
  set('support_type', opts.supportTree ? 'tree(auto)' : 'normal(auto)');
  set('support_on_build_plate_only', opts.supports === 'buildplate' ? '1' : '0');

  // adesione al piano
  const ad = opts.adhesion || 'skirt';
  set('brim_type', ad === 'brim' ? 'outer_only' : 'no_brim');
  if (ad === 'brim') set('brim_width', '5');
  set('skirt_loops', ad === 'skirt' ? '1' : '0');
  if (ad === 'skirt') set('skirt_distance', '3');

  // superficie liscia
  set('ironing_type', opts.ironing ? 'top' : 'no ironing');

  // temperature: quelle che vedi nell'app (profilo del filamento o valori scelti a mano)
  const tN = Math.min(260, Math.round(opts.nozzle ?? m.nozzle)) + (opts.wet ? 5 : 0);
  const tN0 = Math.min(260, tN + (m.nozzle0 - m.nozzle));
  const tB = Math.min(100, Math.round(opts.bed ?? m.bed));
  vec('nozzle_temperature', tN); vec('nozzle_temperature_initial_layer', tN0);
  for (const p of ['textured_plate_temp', 'hot_plate_temp', 'cool_plate_temp', 'textured_cool_plate_temp', 'supertack_plate_temp']) {
    vec(p, tB); vec(p + '_initial_layer', tB);
  }

  // flusso e retrazione dalle calibrazioni del filamento
  const flow = Math.max(70, Math.min(130, Number(opts.flow ?? 100)));
  vec('filament_flow_ratio', (+(first(c.filament_flow_ratio) || 1) * flow / 100).toFixed(3));
  let retract = opts.retract != null ? +opts.retract : +(first(c.retraction_length) || 0.8);
  if (opts.wet) retract += 0.4;
  vec('retraction_length', retract.toFixed(2));

  // velocità
  let f = SPEEDS[opts.speed]?.f ?? 1;
  if (opts.wet) f *= 0.7;
  if (f !== 1) for (const k of SPEED_KEYS) {
    const v = c[k];
    if (typeof v === 'string' && !v.includes('%') && +v > 0) c[k] = String(Math.round(+v * f));
  }
  if (opts.wet) vec('slow_down_layer_time', 10);

  c.filament_colour = [hex(opts.colorRgb)];
  c.name = 'Kobra X app'; c.from = 'User'; c.type = 'process'; c.version = c.version || '2.0.0.0';
  return c;
}

/**
 * Sicurezza: i percorsi del pezzo devono stare sul piano e dove l'hai messo tu (±12 mm per gonna e tesa).
 * Se no, meglio fermarsi che stampare nel vuoto.
 */
function checkPlacement(gcode, tris, ox, oy) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i] + ox, y = tris[i + 1] + oy;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity, part = false, n = 0;
  const re = /^(;TYPE:.*|G1 X(-?[\d.]+) Y(-?[\d.]+) E[\d.])/gm;
  let m;
  while ((m = re.exec(gcode))) {
    if (m[1][0] === ';') { const t = m[1].slice(6).toLowerCase(); part = /wall|infill|surface/.test(t); continue; }
    if (!part) continue;
    const x = +m[2], y = +m[3]; n++;
    if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y;
  }
  const M = 12;
  if (!n || a0 < -1 || b0 < -1 || a1 > BED.x + 1 || b1 > BED.y + 1 || a0 < x0 - M || a1 > x1 + M || b0 < y0 - M || b1 > y1 + M)
    throw new Error(`posizione del pezzo non corretta nel G-code (X ${a0.toFixed(0)}–${a1.toFixed(0)}, Y ${b0.toFixed(0)}–${b1.toFixed(0)})`);
}

/** Legge tempo e grammi dalle righe che Orca scrive nel G-code. */
export function orcaStats(gcode) {
  const tail = gcode.length > 400000 ? gcode.slice(0, 20000) + '\n' + gcode.slice(-200000) : gcode;
  const line = re => (re.exec(tail) || [])[1];
  const nums = s => String(s || '').split(',').map(x => +x.trim()).filter(x => isFinite(x));
  let seconds = 0;
  const t = line(/^; estimated printing time \(normal mode\) = (.+)$/m);
  if (t) for (const [, n, u] of t.matchAll(/(\d+)\s*([dhms])/g)) seconds += +n * { d: 86400, h: 3600, m: 60, s: 1 }[u];
  const mm = nums(line(/^; filament used \[mm\] = (.+)$/m));
  const g = nums(line(/^; filament used \[g\] = (.+)$/m));
  const total = +(line(/^; total filament used \[g\] = (.+)$/m) || 0) || g.reduce((a, b) => a + b, 0);
  const layers = +(line(/^; total layer number: (\d+)/m) || 0);
  return { seconds, filamentMm: mm.reduce((a, b) => a + b, 0), grams: total, toolGrams: g, layers };
}

/**
 * Come sliceModel: tris già posizionati sul piano; opts.parts per il multicolore ([{ tris, tool, cut }]).
 * Restituisce { gcode, seconds, filamentMm, grams, toolGrams, engine: 'orca' }.
 */
export async function sliceOrca(tris, opts, onProgress) {
  const sig = opts.signal;
  const B = await bundle();
  const cfg = buildOrcaConfig(B, opts);
  const parts = opts.parts && opts.parts.length > 1 ? opts.parts : null;
  const n = parts ? Math.max(...parts.map(p => p.tool)) + 1 : 1;
  const files = {}, volumes = [];
  const total = tris.length / 9;
  if (parts) {
    // stesse regole del motore classico: un file per colore; le zone dipinte diventano "modificatori"
    // che cambiano il colore della parte del pezzo che racchiudono
    const byKey = new Map();
    for (const p of parts) { const k = (p.cut ? 100 : 0) + p.tool; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(p.tris); }
    let i = 0;
    for (const [k, list] of [...byKey.entries()].sort((a, b) => a[0] - b[0])) {
      const tool = k % 100, cut = k >= 100;
      const len = list.reduce((x, t) => x + t.length, 0), all = new Float32Array(len);
      let o = 0; for (const t of list) { all.set(t, o); o += t.length; }
      const name = `/v${i++}.stl`;
      files[name] = new Uint8Array(toBinarySTL(toBed(cut ? all : lighten(all, total))));
      volumes.push({ file: name, extruder: tool + 1, modifier: cut });
    }
    const cols = (opts.colors || []).slice(0, n);
    cfg.filament_colour = Array.from({ length: n }, (_, i) => /^#[0-9a-f]{6}$/i.test(cols[i] || '') ? cols[i].toUpperCase() : '#FFFFFF');
  } else {
    files['/v0.stl'] = new Uint8Array(toBinarySTL(toBed(lighten(tris, total))));
    volumes.push({ file: '/v0.stl', extruder: 1, modifier: false });
  }
  const job = { config: '/c.json', out: '/o.gcode', filaments: n, colors: cfg.filament_colour, objects: [{ name: opts.name || 'modello', volumes }] };
  if (opts.adaptive) job.adaptive = 0.5;
  const enc = new TextEncoder();
  files['/c.json'] = enc.encode(JSON.stringify(cfg));
  files['/job.json'] = enc.encode(JSON.stringify(job));

  if (sig && sig.aborted) throw new Error('annullato');
  const w = await takeWorker();
  let res;
  try {
    res = await new Promise((resolve, reject) => {
      w.onmessage = e => {
        const d = e.data;
        if (d.type === 'progress') onProgress && onProgress(Math.min(99, d.pct));
        else if (d.type === 'done') resolve(d);
        else if (d.type === 'error') reject(new Error(d.message));
      };
      w.onerror = e => reject(new Error('il motore Orca si è fermato' + (e && e.message ? ': ' + e.message : '')));
      if (sig) sig.addEventListener('abort', () => reject(new Error('annullato')), { once: true });
      w.postMessage({ type: 'slice', files }, Object.values(files).map(b => b.buffer));
    });
  } finally {
    // worker usato (o annullato): lo chiudo e ne preparo subito un altro
    w.terminate();
    setTimeout(() => warmUp(), 300);
  }

  let gcode = new TextDecoder().decode(res.gcode);
  if (!/^;LAYER_CHANGE/m.test(gcode)) throw new Error('Il motore Orca non ha prodotto il file: riprova');
  checkPlacement(gcode, tris, BED.x / 2, BED.y / 2);
  const st = orcaStats(gcode);
  // riga letta dal cloud Anycubic per mostrare il colore (come Anycubic Slicer Next)
  const rgb = h => { const x = /^#?([0-9a-f]{6})$/i.exec(h || ''); const v = x ? parseInt(x[1], 16) : 0xffffff; return [v >> 16 & 255, v >> 8 & 255, v & 255]; };
  const paint = n > 1 ? cfg.filament_colour.map((c, i) => ({ paint_index: i, paint_color: rgb(c), material_type: opts.material || 'PLA' }))
    : [{ paint_index: 0, paint_color: opts.colorRgb || [255, 255, 255], material_type: opts.material || 'PLA' }];
  gcode += '\n; paint_info = ' + JSON.stringify(paint) + '\n';
  const m = MATERIALS[opts.material] || MATERIALS.PLA;
  const grams = st.grams || Math.PI * 0.875 * 0.875 * st.filamentMm / 1000 * (m.density || 1.24);
  const toolGrams = n > 1 ? Array.from({ length: n }, (_, i) => st.toolGrams[i] || 0) : [grams];
  return { gcode, seconds: st.seconds, filamentMm: st.filamentMm, grams, toolGrams, layers: st.layers, engine: 'orca', notes: res.log || [] };
}
