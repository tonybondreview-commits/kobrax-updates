#!/bin/bash
# Prova il motore Orca compilato: affetta un cubo e un modello con sbalzi (supporti ad albero) per la Kobra X.
set -uo pipefail
ORCA=${ORCA:-/tmp/orca}
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${OUT:-/tmp/out}
mkdir -p "$OUT"
JS=$(ls "$ORCA"/_b/src/orca-slicer.js "$ORCA"/_b/src/OrcaSlicer.js 2>/dev/null | head -1)
echo "motore: $JS"; ls -la "$(dirname "$JS")" | grep -E "\.(js|wasm)$" | tee "$OUT/files.txt"
P="$ORCA/resources/profiles"
python3 "$HERE/flatten.py" "$P" Anycubic "Anycubic Kobra X 0.4 nozzle" "0.20mm Standard @Anycubic Kobra X" "Anycubic PLA @Anycubic Kobra X 0.4 nozzle" /tmp/kx.json
python3 "$HERE/models.py" /tmp
python3 - <<'PY'
import json
d=json.load(open('/tmp/kx.json'))
d['enable_support']='1'; d['support_type']='tree(auto)'
json.dump(d,open('/tmp/kx_sup.json','w'))
PY
run() { # run <nome> <config> <modello>
  echo "=== $1"
  /usr/bin/time -v node --stack-size=8000 "$JS" "$2" "$3" "$OUT/$1.gcode" > "$OUT/$1.log" 2> "$OUT/$1.err"
  echo "uscita: $?"; tail -3 "$OUT/$1.log"; grep -E "Maximum resident|Elapsed" "$OUT/$1.err"; grep -v "^\s*\(Command\|Elapsed\|Maximum\|User\|System\|Percent\|Average\|Exit\|Page\|Swaps\|File\|Socket\|Signals\|Voluntary\|Involuntary\|Minor\|Major\)" "$OUT/$1.err" | head -60
  [ -f "$OUT/$1.gcode" ] && { echo "gcode: $(wc -l < "$OUT/$1.gcode") righe"; grep -m3 -E "estimated printing time|; total layers|support" "$OUT/$1.gcode"; }
}
run cubo /tmp/kx.json /tmp/cubo.stl
run mensola /tmp/kx_sup.json /tmp/mensola.stl
run sfera /tmp/kx.json /tmp/sfera.stl
run nodo /tmp/kx_sup.json /tmp/nodo.stl
