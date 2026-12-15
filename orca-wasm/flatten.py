#!/usr/bin/env python3
"""Unisce i profili Orca (stampante + processo + filamento, risolvendo 'inherits') in un unico JSON piatto.
Uso: flatten.py <cartella profiles> <vendor> <stampante> <processo> <filamento> <uscita.json>"""
import json, os, sys

root, vendor, machine, process, filament, out = sys.argv[1:7]

index = {}
for kind in ('machine', 'process', 'filament'):
    for base in (os.path.join(root, vendor, kind), os.path.join(root, 'OrcaFilamentLibrary', kind)):
        if not os.path.isdir(base):
            continue
        for dp, _, files in os.walk(base):
            for f in files:
                if f.endswith('.json'):
                    try:
                        d = json.load(open(os.path.join(dp, f), encoding='utf-8'))
                    except Exception:
                        continue
                    if 'name' in d:
                        index.setdefault((kind, d['name']), d)

def resolve(kind, name, seen=()):
    d = index.get((kind, name))
    if d is None:
        sys.exit(f'profilo non trovato: {kind}/{name}')
    base = resolve(kind, d['inherits'], seen + (name,)) if d.get('inherits') else {}
    r = dict(base)
    r.update(d)
    return r

META = {'name', 'inherits', 'from', 'type', 'instantiation', 'setting_id', 'filament_id', 'version', 'is_custom_defined',
        'compatible_printers', 'compatible_printers_condition', 'compatible_prints', 'compatible_prints_condition',
        'renamed_from', 'description'}
flat = {}
for kind, name in (('machine', machine), ('process', process), ('filament', filament)):
    for k, v in resolve(kind, name).items():
        if k not in META:
            flat[k] = v
# piatto della Kobra X: PEI testurizzato (altrimenti Orca usa il 'Cool Plate' e scalda il piano a 35 °C)
flat.setdefault('curr_bed_type', 'Textured PEI Plate')
flat.update({'name': 'kobra-orca', 'from': 'User', 'type': 'process', 'version': '2.0.0.0'})
json.dump(flat, open(out, 'w'), indent=1, ensure_ascii=False)
print(f'{len(flat)} impostazioni -> {out}')
