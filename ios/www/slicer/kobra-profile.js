// Profilo Anycubic Kobra X per CuraEngine.
// Valori presi dai profili ufficiali Anycubic distribuiti con OrcaSlicer
// ("Anycubic Kobra X 0.4 nozzle", "0.20mm Standard @Anycubic Kobra X").
// CuraEngine non calcola le formule dei profili Cura: ogni impostazione
// derivata (velocità, distanza riempimento…) viene calcolata qui.

export const BED = { x: 260, y: 260, z: 260 };

export const MATERIALS = {
  PLA:        { label: 'PLA',      nozzle: 205, nozzle0: 215, bed: 60,  fanMin: 80, fanMax: 100, maxVol: 13, density: 1.24, retract: 0.8 },
  'PLA Silk': { label: 'PLA Silk', nozzle: 220, nozzle0: 230, bed: 65,  fanMin: 80, fanMax: 100, maxVol: 12, density: 1.24, retract: 0.6 },
  'PLA+':     { label: 'PLA+',     nozzle: 210, nozzle0: 220, bed: 60,  fanMin: 80, fanMax: 100, maxVol: 13, density: 1.24, retract: 0.8 },
  PETG:       { label: 'PETG',     nozzle: 230, nozzle0: 230, bed: 75,  fanMin: 15, fanMax: 80,  maxVol: 8,  density: 1.23, retract: 0.8 },
  ABS:        { label: 'ABS',      nozzle: 250, nozzle0: 255, bed: 100, fanMin: 0,  fanMax: 30,  maxVol: 10, density: 1.05, retract: 0.8 },
  ASA:        { label: 'ASA',      nozzle: 255, nozzle0: 260, bed: 100, fanMin: 0,  fanMax: 30,  maxVol: 10, density: 1.07, retract: 0.8 },
  TPU:        { label: 'TPU',      nozzle: 205, nozzle0: 215, bed: 60,  fanMin: 80, fanMax: 100, maxVol: 4,  density: 1.21, retract: 1.2 },
};

export function materialFor(type) {
  const t = String(type || '').toUpperCase();
  if (t.includes('SILK')) return 'PLA Silk';
  if (t.includes('PLA+') || t.includes('PLA PLUS')) return 'PLA+';
  if (t.includes('PETG') || t.includes('PET')) return 'PETG';
  if (t.includes('ABS')) return 'ABS';
  if (t.includes('ASA')) return 'ASA';
  if (t.includes('TPU')) return 'TPU';
  return 'PLA';
}

export const SPEEDS = {
  slow:     { label: 'Lenta',    f: 0.5 },
  medium:   { label: 'Media',    f: 0.75 },
  standard: { label: 'Standard', f: 1 },
};

export const PATTERNS = {
  grid: 'Griglia', gyroid: 'Giroide', cubic: 'Cubico', triangles: 'Triangoli', lines: 'Linee', lightning: 'Fulmine',
};

export const QUALITIES = {
  fine:     { label: 'Fine 0,12',     layer: 0.12 },
  quality:  { label: 'Qualità 0,16',  layer: 0.16 },
  standard: { label: 'Standard 0,20', layer: 0.20 },
  draft:    { label: 'Veloce 0,28',   layer: 0.28 },
};

// moltiplicatore della distanza tra linee per avere davvero la % scelta (come Cura)
export const PATTERN_MULT = { grid: 2, triangles: 3, trihexagon: 3, cubic: 3, tetrahedral: 2, quarter_cubic: 2, lines: 1, zigzag: 1, gyroid: 1, concentric: 1, lightning: 1 };

const END_GCODE = 'M400\nM140 S0 ; turn off heatbed\nM104 S0 ; turn off temperature\nM107 ; turn off fan\nM84 ; disable motors';

/**
 * opts: { material, quality, infill (0-100), supports ('none'|'buildplate'|'everywhere'), adhesion ('none'|'skirt'|'brim') }
 */
export function buildDefinition(opts) {
  const m = MATERIALS[opts.material] || MATERIALS.PLA;
  const lh = (QUALITIES[opts.quality] || QUALITIES.standard).layer;
  const lh0 = 0.2;
  const lw = 0.42;
  const infill = Math.max(0, Math.min(100, Number(opts.infill ?? 15)));
  const walls = Math.max(1, Math.min(6, Number(opts.walls ?? 2)));
  const sf = SPEEDS[opts.speed]?.f ?? 1;
  // limiti Kobra X: ugello max 300 °C da specifica, qui tenuto a 260; piatto max 100 °C
  const tN = Math.min(260, Math.round(opts.nozzle ?? m.nozzle)), tN0 = Math.min(260, tN + (m.nozzle0 - m.nozzle)), tB = Math.min(100, Math.round(opts.bed ?? m.bed));

  // strati variabili: fino a ±0,08 mm attorno all'altezza scelta (mai oltre 0,30 con l'ugello da 0,4)
  const adVar = opts.adaptive ? +Math.min(0.08, 0.30 - lh, lh - 0.08).toFixed(2) : 0;
  // limite di portata del materiale (mm³/s) → velocità massima per lo strato più spesso
  const vmax = m.maxVol / (lw * (lh + adVar));
  const cap = v => Math.round(Math.min(v, vmax) * sf);

  const startGcode = `G9111 bedTemp=${tB} extruderTemp=${opts.wet ? Math.min(tN0 + 5, 260) : tN0}\nM117`;

  const s = {
    // macchina
    machine_name: 'Anycubic Kobra X',
    machine_width: BED.x, machine_depth: BED.y, machine_height: BED.z,
    machine_center_is_zero: false,
    machine_heated_bed: true,
    machine_gcode_flavor: 'RepRap (Marlin/Sprinter)',
    machine_start_gcode: startGcode,
    machine_end_gcode: END_GCODE,
    machine_nozzle_size: 0.4,
    material_diameter: 1.75,
    material_bed_temp_prepend: false,
    material_print_temp_prepend: false,
    machine_max_feedrate_x: 450, machine_max_feedrate_y: 450, machine_max_feedrate_z: 12, machine_max_feedrate_e: 250,
    machine_max_acceleration_x: 10000, machine_max_acceleration_y: 10000, machine_max_acceleration_z: 1000, machine_max_acceleration_e: 6500,
    center_object: false,

    // strati e linee
    layer_height: lh, layer_height_0: lh0,
    line_width: lw, wall_line_width: lw, wall_line_width_0: lw, wall_line_width_x: lw,
    skin_line_width: lw, infill_line_width: 0.45, skirt_brim_line_width: lw, support_line_width: lw,
    initial_layer_line_width_factor: 120,
    wall_line_count: walls, wall_thickness: +(walls * lw).toFixed(2),
    top_layers: Math.max(4, Math.ceil(1.0 / lh)), bottom_layers: Math.max(3, Math.ceil(0.6 / lh)),
    top_thickness: 1.0, bottom_thickness: 0.6,

    // riempimento
    infill_sparse_density: infill,
    infill_pattern: opts.pattern || 'grid',
    infill_line_distance: infill <= 0 ? 0 : +(0.45 * 100 / infill * (PATTERN_MULT[opts.pattern || 'grid'] || 1)).toFixed(3),

    // materiale e temperature
    material_print_temperature: tN,
    material_print_temperature_layer_0: tN0,
    material_initial_print_temperature: tN0,
    material_final_print_temperature: tN,
    material_bed_temperature: tB,
    material_bed_temperature_layer_0: tB,
    material_flow: Math.max(70, Math.min(130, Number(opts.flow ?? 100))),

    // velocità (mm/s), limitate dalla portata del materiale
    speed_print: cap(250), speed_infill: cap(300),
    speed_wall: cap(200), speed_wall_0: cap(200), speed_wall_x: cap(300),
    speed_topbottom: cap(200), speed_roofing: cap(200),
    speed_support: cap(150), speed_support_infill: cap(150), speed_support_interface: cap(100),
    speed_travel: 300, speed_layer_0: 50, speed_print_layer_0: 50, speed_travel_layer_0: 150,
    skirt_brim_speed: 50, speed_slowdown_layers: 2,

    // accelerazioni
    acceleration_enabled: true,
    acceleration_print: 6000, acceleration_infill: 6000, acceleration_wall: 3000, acceleration_wall_0: 2000,
    acceleration_wall_x: 4000, acceleration_topbottom: 4000, acceleration_roofing: 2000, acceleration_support: 4000,
    acceleration_travel: 10000, acceleration_layer_0: 500, acceleration_print_layer_0: 500, acceleration_travel_layer_0: 2000,
    acceleration_skirt_brim: 500,
    jerk_enabled: false,

    // retrazione
    retraction_enable: true, retraction_amount: +(opts.retract ?? m.retract), retraction_speed: 30,
    retraction_retract_speed: 30, retraction_prime_speed: 30,
    retraction_hop_enabled: true, retraction_hop: 0.4, retraction_min_travel: 1,
    // combing solo nel riempimento: molto più veloce da calcolare sul telefono, i fili li evita lo z-hop
    retraction_combing: 'infill',
    meshfix_maximum_resolution: 0.8, meshfix_maximum_deviation: 0.05,

    // raffreddamento
    cool_fan_enabled: true,
    cool_fan_speed: m.fanMax, cool_fan_speed_min: m.fanMin, cool_fan_speed_max: m.fanMax,
    cool_fan_speed_0: 0, cool_fan_full_at_height: lh0 + 2 * lh, cool_fan_full_layer: 3,
    cool_min_layer_time: 6, cool_min_speed: 20,

    ...(adVar > 0 ? { adaptive_layer_height_enabled: true, adaptive_layer_height_variation: adVar,
      adaptive_layer_height_variation_step: 0.04, adaptive_layer_height_threshold: 0.2 } : {}),

    // supporti
    support_enable: opts.supports && opts.supports !== 'none',
    support_type: opts.supports === 'everywhere' ? 'everywhere' : 'buildplate',
    // supporti ad albero: quelli di questo motore di serie sono esili (rami da 2 mm, molto inclinati) e possono
    // cadere durante la stampa. Li rendo più robusti: rami più grossi, più verticali, più punti d'appoggio,
    // e liberi di poggiare anche sul pezzo dove dal piano non arrivano.
    ...(opts.supportTree ? {
      support_structure: 'tree', support_tree_enable: true, support_type: 'everywhere',
      support_tree_branch_diameter: 4, support_tree_branch_diameter_angle: 8, support_tree_angle: 35,
      support_tree_branch_distance: 2, support_tree_collision_resolution: 0.4,
      support_infill_rate: 20, support_wall_count: 1,
    } : {}),
    // superficie liscia: stiratura delle facce superiori + ultimo strato lento con linee tutte nello stesso verso
    ...(opts.ironing ? {
      ironing_enabled: true, ironing_only_highest_layer: false, ironing_pattern: 'zigzag', ironing_monotonic: true,
      ironing_flow: 12, ironing_line_spacing: 0.12, ironing_inset: 0.3, speed_ironing: 40,
      roofing_layer_count: 1, roofing_monotonic: true, roofing_pattern: 'lines', speed_roofing: 60,
      top_layers: Math.max(5, Math.ceil(1.0 / lh)),
    } : {}),
    support_angle: 50, support_pattern: 'zigzag', support_infill_rate: opts.supportTree ? 20 : 15,
    support_line_distance: +(lw * 100 / 15).toFixed(3),
    support_z_distance: lh, support_top_distance: lh, support_bottom_distance: lh,
    support_xy_distance: 0.6,

    // adesione
    adhesion_type: opts.adhesion || 'skirt',
    skirt_line_count: 1, skirt_gap: 3, skirt_brim_minimal_length: 100,
    brim_width: 5, brim_line_count: Math.round(5 / lw),

    // nessuna torre di spurgo: un solo colore
    prime_tower_enable: false,
    prime_blob_enable: false,
  };

  if (opts.calib === 'flow') {
    Object.assign(s, { wall_line_count: 1, wall_thickness: lw, infill_sparse_density: 0, infill_line_distance: 0,
      top_layers: 0, top_thickness: 0, bottom_layers: 3, bottom_thickness: 0.6, adhesion_type: 'skirt' });
  }
  if (opts.wet) {
    // Filamento umido (es. PLA bagnato): stampa piu' lenta, piu' retrazione,
    // un filo piu' caldo e piu' tempo di raffreddamento -> meno fili e bolle.
    for (const k of ['speed_print','speed_infill','speed_wall','speed_wall_0','speed_wall_x','speed_topbottom','speed_roofing']) s[k] = Math.round(s[k] * 0.7);
    s.retraction_amount = +((opts.retract ?? m.retract) + 0.4).toFixed(2);
    s.retraction_speed = 35; s.retraction_retract_speed = 35; s.retraction_prime_speed = 35;
    s.retraction_hop_enabled = true;
    s.material_print_temperature = Math.min(tN + 5, 260);
    s.material_print_temperature_layer_0 = Math.min(tN0 + 5, 260);
    s.cool_min_layer_time = 10;
  }

  const overrides = {};
  for (const [k, v] of Object.entries(s)) overrides[k] = { default_value: v };

  return {
    printer: { version: 2, name: 'Anycubic Kobra X', inherits: 'fdmprinter', metadata: { visible: true, author: 'KobraX app' }, overrides },
    extruders: [{
      version: 2, name: 'Extruder 1', inherits: 'fdmextruder',
      metadata: { machine: 'anycubic_kobra_x', position: '0' },
      overrides: {
        extruder_nr: { default_value: 0 },
        machine_nozzle_size: { default_value: 0.4 },
        material_diameter: { default_value: 1.75 },
      },
    }],
  };
}

/** Righe finali nello stile di Anycubic Slicer Next, lette dal cloud per mostrare materiale e tempo. */
export function slicerFooter({ material, colorRgb, filamentMm, seconds, settings, colors, toolMm }) {
  const m = MATERIALS[material] || MATERIALS.PLA;
  const gOf = mm => +(Math.PI * 0.875 * 0.875 * mm / 1000 * m.density).toFixed(2);
  const grams = gOf(filamentMm);
  const h = Math.floor(seconds / 3600), mi = Math.floor((seconds % 3600) / 60), se = Math.round(seconds % 60);
  const rgb = hex => { const x = /^#?([0-9a-f]{6})$/i.exec(hex || ''); const v = x ? parseInt(x[1], 16) : 0xffffff; return [v >> 16 & 255, v >> 8 & 255, v & 255]; };
  const multi = colors && colors.length > 1;
  const paint = multi ? colors.map((c, i) => ({ paint_index: i, paint_color: rgb(c), material_type: material }))
    : [{ paint_index: 0, paint_color: colorRgb, material_type: material }];
  return [
    '',
    ...(multi ? ['; filament_colour = ' + colors.map(c => /^#/.test(c) ? c.toUpperCase() : '#FFFFFF').join(';'),
      '; filament used per color [g] = ' + (toolMm || []).map(gOf).join(', ')] : []),
    '; printer_model = Anycubic Kobra X',
    '; filament used [mm] = ' + filamentMm.toFixed(2),
    '; filament used [cm3] = ' + (Math.PI * 0.875 * 0.875 * filamentMm / 1000).toFixed(2),
    '; filament used [g] = ' + grams,
    '; total filament used [g] = ' + grams,
    `; estimated printing time (normal mode) = ${h ? h + 'h ' : ''}${mi}m ${se}s`,
    '; paint_info = ' + JSON.stringify(paint),
    ...(settings ? [
      '',
      '; CONFIG_BLOCK_START',
      '; layer_height = ' + settings.layer,
      '; sparse_infill_density = ' + settings.infill + '%',
      '; sparse_infill_pattern = ' + settings.pattern,
      '; wall_loops = ' + settings.walls,
      '; enable_support = ' + (settings.supports !== 'none' ? 1 : 0),
      '; support_type = ' + (settings.supports === 'none' ? 'none' : (settings.tree ? 'tree(auto)' : 'normal(auto)')),
      '; brim_type = ' + (settings.adhesion === 'brim' ? 'outer_only' : 'no_brim'),
      '; skirt_loops = ' + (settings.adhesion === 'skirt' ? 1 : 0),
      '; ironing_type = ' + (settings.ironing ? 'top' : 'no ironing'),
      '; nozzle_temperature = ' + settings.nozzle,
      '; hot_plate_temp = ' + settings.bed,
      '; filament_type = ' + (multi ? colors.map(() => material).join(';') : material),
      '; CONFIG_BLOCK_END',
    ] : []),
    '',
  ].join('\n');
}
