#!/usr/bin/env python3
"""Crea kobrax-orca.json per l'app: profili ufficiali Orca della Kobra X (stampante, qualità, materiali),
con 'inherits' già risolto. L'app unisce stampante + qualità + materiale e poi applica le scelte dell'utente.
Uso: bundle.py <cartella profiles di OrcaSlicer> <uscita.json>"""
import json, os, sys

root, out = sys.argv[1:3]
V = 'Anycubic'
index = {}
for kind in ('machine', 'process', 'filament'):
    for base in (os.path.join(root, V, kind), os.path.join(root, 'OrcaFilamentLibrary', kind)):
        for dp, _, files in os.walk(base):
            for f in files:
                if f.endswith('.json'):
                    try: d = json.load(open(os.path.join(dp, f), encoding='utf-8'))
                    except Exception: continue
                    if 'name' in d: index.setdefault((kind, d['name']), d)

def resolve(kind, name):
    d = index.get((kind, name))
    if d is None: sys.exit(f'profilo non trovato: {kind}/{name}')
    r = dict(resolve(kind, d['inherits'])) if d.get('inherits') else {}
    r.update(d); return r

META = {'name', 'inherits', 'from', 'type', 'instantiation', 'setting_id', 'version', 'is_custom_defined', 'compatible_printers',
        'compatible_printers_condition', 'compatible_prints', 'compatible_prints_condition', 'renamed_from', 'description'}
clean = lambda d: {k: v for k, v in d.items() if k not in META}

def find(kind, prefix):
    for (k, n) in index:
        if k == kind and n.startswith(prefix): return n
    sys.exit(f'non trovo {kind} {prefix}')

machine = clean(resolve('machine', 'Anycubic Kobra X 0.4 nozzle'))
machine['curr_bed_type'] = 'Textured PEI Plate'   # piatto della Kobra X: PEI testurizzato
Q = {'fine': '0.12mm Standard @Anycubic Kobra X', 'quality': '0.16mm Standard @Anycubic Kobra X',
     'standard': '0.20mm Standard @Anycubic Kobra X', 'draft': '0.28mm Standard @Anycubic Kobra X'}
processes = {k: clean(resolve('process', find('process', v))) for k, v in Q.items()}
M = {'PLA': 'Anycubic PLA @', 'PLA Silk': 'Anycubic PLA Silk @', 'PLA+': 'Anycubic PLA+ @', 'PETG': 'Anycubic PETG @',
     'ABS': 'Anycubic ABS @', 'ASA': 'Anycubic ASA @', 'TPU': 'Anycubic TPU 95A @'}
filaments = {k: clean(resolve('filament', find('filament', v + 'Anycubic Kobra X 0.4'))) for k, v in M.items()}
src = {'machine': 'Anycubic Kobra X 0.4 nozzle', 'processes': Q, 'filaments': {k: find('filament', v + 'Anycubic Kobra X 0.4') for k, v in M.items()}}
json.dump({'source': src, 'machine': machine, 'processes': processes, 'filaments': filaments},
          open(out, 'w'), ensure_ascii=False, separators=(',', ':'))
print(out, os.path.getsize(out), 'byte')
