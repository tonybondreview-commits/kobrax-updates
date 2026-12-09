// Visore 3D del modello sul piatto della Kobra X.
// Usa Three.js (caricato come THREE globale) con controlli touch scritti a mano:
// un dito ruota, due dita zoomano, due dita in trascinamento spostano la vista.
import { BED } from './kobra-profile.js';

const T = () => window.THREE;

export class Viewer {
  constructor(canvas) {
    const THREE = T();
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    this.scene = new THREE.Scene();
    const dark = document.documentElement.dataset.theme !== 'vetrina';
    this.scene.fog = null;

    this.camera = new THREE.PerspectiveCamera(42, 1, 1, 4000);

    // luci
    // luci bilanciate: niente facce bruciate, lati ben distinti
    this.scene.add(new THREE.HemisphereLight(0xffffff, dark ? 0x1a1a1e : 0x8a8fa3, dark ? 0.75 : 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 0.95);
    key.position.set(160, 300, 220);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xdfe6ff, 0.35);
    fill.position.set(-240, 140, -120);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.25);
    rim.position.set(0, 80, -300);
    this.scene.add(rim);

    this.buildPlate(dark);

    this.model = null;
    this.material = new THREE.MeshStandardMaterial({ color: 0x5e5ce6, roughness: 0.55, metalness: 0.0, flatShading: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    this.edgeMat = new THREE.LineBasicMaterial({ color: 0x1c1c3a, transparent: true, opacity: 0.35 });
    this.edges = null;

    // vista orbitale (coordinate sferiche attorno al centro)
    this.target = new THREE.Vector3(0, 40, 0);
    this.theta = Math.PI * 0.25;   // azimut
    this.phi = Math.PI * 0.32;     // inclinazione dall'alto
    this.radius = 420;

    this.pointers = new Map();
    this.lastPinch = 0;
    this._bind();
    this.resize();
    this.apply();
  }

  /** Cambio tema: rifaccio il piatto con i colori chiari o scuri. */
  setDark(dark) {
    if (this.plate) { this.scene.remove(this.plate); this.plate.traverse(o => { if (o.geometry) o.geometry.dispose(); }); this.plate = null; }
    this.buildPlate(dark); this.render();
  }

  buildPlate(dark) {
    const THREE = T();
    const g = new THREE.Group();
    // superficie
    const mat = new THREE.MeshStandardMaterial({ color: dark ? 0x2a2a30 : 0xe9ebf1, roughness: 0.95, metalness: 0 });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(BED.x, BED.y), mat);
    plate.rotation.x = -Math.PI / 2;
    plate.position.y = -0.2;
    g.add(plate);
    // griglia 10 mm
    const grid = new THREE.GridHelper(BED.x, Math.round(BED.x / 10), dark ? 0x4a4a52 : 0xaab0bf, dark ? 0x37373d : 0xccd0db);
    g.add(grid);
    // bordo del piano
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(BED.x, 0.1, BED.y)),
      new THREE.LineBasicMaterial({ color: dark ? 0x5b5b64 : 0x9aa0b0 })
    );
    g.add(edge);
    // origine (angolo anteriore sinistro della Kobra X)
    const ax = new THREE.Mesh(new THREE.SphereGeometry(2.4, 12, 12), new THREE.MeshBasicMaterial({ color: 0x34c759 }));
    ax.position.set(-BED.x / 2, 0, BED.y / 2);
    g.add(ax);
    this.scene.add(g);
    this.plate = g;
  }

  setColor(hex) {
    const c = /^#?[0-9a-f]{6}$/i.test(hex || '') ? (hex[0] === '#' ? hex : '#' + hex) : '#5e5cde';
    // un bianco puro sul piano chiaro sparisce: lo scurisco appena
    const cc = c.toLowerCase() === '#ffffff' || c.toLowerCase() === '#f2f2f7' ? '#d9dbe3' : c;
    this._oneColor = cc;
    if (!this.material.vertexColors) this.material.color.set(cc);
    this.apply();
  }

  /** Colori diversi per pezzo: groups = [{ count (n. triangoli), color }] nell'ordine dei triangoli; null = colore unico. */
  setGroups(groups) {
    const THREE = T();
    if (!this.model) return;
    const geo = this.model.geometry;
    if (!groups) { geo.deleteAttribute('color'); this.material.vertexColors = false; this.material.color.set(this._oneColor || '#5e5ce6'); this.material.needsUpdate = true; this.apply(); return; }
    const n = geo.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color();
    let v = 0;
    for (const g of groups) {
      const hex = /^#?[0-9a-f]{6}$/i.test(g.color || '') ? (g.color[0] === '#' ? g.color : '#' + g.color) : '#9aa0b0';
      c.set(hex.toLowerCase() === '#ffffff' ? '#e6e7ec' : hex);
      for (let k = 0; k < g.count * 3 && v < n; k++, v++) { col[v * 3] = c.r; col[v * 3 + 1] = c.g; col[v * 3 + 2] = c.b; }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (!this.material.vertexColors) { this._oneColor = '#' + this.material.color.getHexString(); }
    this.material.vertexColors = true; this.material.color.set('#ffffff'); this.material.needsUpdate = true;
    this.apply();
  }

  setModel(tris) {
    if (this.material.vertexColors) { this.material.vertexColors = false; this.material.color.set(this._oneColor || '#5e5ce6'); this.material.needsUpdate = true; }
    const THREE = T();
    if (this.model) { this.scene.remove(this.model); this.model.geometry.dispose(); }
    const geo = new THREE.BufferGeometry();
    // coord stampante (X, Y, Z con Z altezza) -> Three (X, Z, -Y) con Y in alto.
    // Scambiare solo Y e Z specchiava il modello (le scritte si vedevano al contrario): serve anche il segno meno.
    const pos = new Float32Array(tris.length);
    for (let i = 0; i < tris.length; i += 3) { pos[i] = tris[i]; pos[i + 1] = tris[i + 2]; pos[i + 2] = -tris[i + 1]; }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    this.model = new THREE.Mesh(geo, this.material);
    this.scene.add(this.model);
    // spigoli marcati: si legge bene la forma (solo per modelli non enormi)
    if (this.edges) { this.scene.remove(this.edges); this.edges.geometry.dispose(); this.edges = null; }
    if (tris.length / 9 < 250000) {
      this.edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), this.edgeMat);
      this.scene.add(this.edges);
    }
    // inquadra
    const b = geo.boundingBox;
    const h = b.max.y - b.min.y, w = b.max.x - b.min.x, d = b.max.z - b.min.z;
    this.target.set(0, h / 2, 0);
    this.radius = Math.max(140, Math.hypot(w, d, h) * 1.6 + 60);
    this.theta = Math.PI * 0.25; this.phi = Math.PI * 0.34;
    this.apply();
  }

  /** Anteprima strati: tp = risultato di parseToolpath; null = torna al modello. */
  setToolpath(tp) {
    const THREE = T();
    if (this.paths) { this.scene.remove(this.paths); this.paths.geometry.dispose(); this.paths = null; }
    if (this.cursor) { this.scene.remove(this.cursor); this.cursor.geometry.dispose(); this.cursor = null; }
    const showModel = !tp;
    if (this.model) this.model.visible = showModel;
    if (this.edges) this.edges.visible = showModel;
    // con la barra degli strati sotto, alzo un po' il modello nell'inquadratura
    if (tp && !this.tp) { this._tgtY = this.target.y; this.target.y -= this.radius * 0.14; }
    if (!tp && this.tp && this._tgtY != null) this.target.y = this._tgtY;
    this.tp = tp || null;
    if (!tp) { this.apply(); return; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(tp.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(tp.col, 3));
    this.paths = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true }));
    this.paths.frustumCulled = false;
    this.scene.add(this.paths);
    // strato corrente evidenziato: copia bianca semitrasparente sopra
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', geo.attributes.position);
    this.cursor = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthTest: false }));
    this.cursor.frustumCulled = false; this.cursor.renderOrder = 2;
    this.scene.add(this.cursor);
    this.setLayer(tp.layers.length - 1);
  }

  setLayer(i) {
    if (!this.tp || !this.paths) return;
    const L = this.tp.layers;
    if (!L.length) return;
    i = Math.max(0, Math.min(L.length - 1, i | 0));
    const l = L[i];
    this.paths.geometry.setDrawRange(0, l.end * 2);
    this.cursor.geometry.setDrawRange(l.start * 2, (l.end - l.start) * 2);
    this.cursor.visible = i < L.length - 1;
    this.apply();
  }

  // posiziona la camera dalle coordinate sferiche
  apply() {
    const s = Math.sin(this.phi), p = this.target;
    this.camera.position.set(
      p.x + this.radius * s * Math.sin(this.theta),
      p.y + this.radius * Math.cos(this.phi),
      p.z + this.radius * s * Math.cos(this.theta)
    );
    this.camera.lookAt(p);
    this.render();
  }

  render() { if (this.renderer) this.renderer.render(this.scene, this.camera); }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width | 0), h = Math.max(1, r.height | 0);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  /** Normale (coord. stampante X, Y, Z-alto) della faccia del modello sotto il punto toccato, o null. */
  pickFace(cx, cy) {
    const THREE = T();
    if (!this.model) return null;
    const r = this.canvas.getBoundingClientRect();
    const v = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(v, this.camera);
    const hit = rc.intersectObject(this.model, false)[0];
    if (!hit || !hit.face) return null;
    const nn = hit.face.normal.clone(); // la geometria non è trasformata: coord. del visore (x, z, -y)
    if (nn.dot(rc.ray.direction) > 0) nn.negate(); // la faccia vista dalla camera guarda verso di noi
    return [nn.x, -nn.z, nn.y, hit.faceIndex];
  }

  _bind() {
    const el = this.canvas;
    el.style.touchAction = 'none';
    const down = e => { el.setPointerCapture?.(e.pointerId); this.pointers.set(e.pointerId, [e.clientX, e.clientY]); this.lastPinch = 0;
      if (this.pointers.size === 1) this._tap = { x: e.clientX, y: e.clientY, t: Date.now() }; else this._tap = null; };
    const up = e => {
      const tp = this._tap; this._tap = null;
      this.pointers.delete(e.pointerId); this.lastPinch = 0;
      // tocco breve senza trascinare: se è attiva la scelta della faccia, la passo a chi l'ha chiesta
      if (tp && this.onFacePick && Date.now() - tp.t < 500 && Math.hypot(e.clientX - tp.x, e.clientY - tp.y) < 8) {
        const n = this.pickFace(e.clientX, e.clientY);
        if (n) { const cb = this.onFacePick; this.onFacePick = null; cb(n); }
      }
    };
    const move = e => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId);
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      const pts = [...this.pointers.values()];
      if (pts.length >= 2) {
        const [a, b] = pts;
        const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (this.lastPinch) this.radius = Math.max(80, Math.min(1600, this.radius * this.lastPinch / dist));
        this.lastPinch = dist;
        this.apply();
      } else {
        const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
        this.theta -= dx * 0.01;
        this.phi = Math.max(0.12, Math.min(Math.PI / 2 - 0.02, this.phi - dy * 0.01));
        this.apply();
      }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    // il riquadro cambia altezza quando cambio scheda sotto: senza questo il modello si schiaccia
    if (window.ResizeObserver) { this._ro = new ResizeObserver(() => this.resize()); this._ro.observe(el); }
  }

  resetView() { this.theta = Math.PI * 0.25; this.phi = Math.PI * 0.34; this.apply(); }

  dispose() {
    if (this._ro) this._ro.disconnect();
    window.removeEventListener('resize', this._onResize);
    if (this.model) this.model.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
  }
}

export function loadThree() {
  if (window.THREE) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = './slicer/three.min.js';
    s.onload = res; s.onerror = () => rej(new Error('Motore 3D non caricato'));
    document.head.appendChild(s);
  });
}
