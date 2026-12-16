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
# prova "job" come la usa l'app: 2 colori, con zona dipinta (modificatore) e strati variabili
cat > /tmp/job.json <<'J'
{"config":"/tmp/kx.json","out":"/tmp/out/duo.gcode","filaments":2,"colors":["#E53935","#FFFFFF"],"adaptive":0.5,
 "objects":[{"name":"duo","volumes":[{"file":"/tmp/duoA.stl","extruder":1},{"file":"/tmp/duoB.stl","extruder":2},
 {"file":"/tmp/duoC.stl","extruder":2,"modifier":true}]}]}
J
echo "=== duo (job)"
/usr/bin/time -v node --stack-size=8000 "$JS" --job /tmp/job.json > "$OUT/duo.log" 2> "$OUT/duo.err"; echo "uscita: $?"
grep -E "DONE|ERROR|WARNING|NOTE" "$OUT/duo.log"; grep -E "Maximum resident" "$OUT/duo.err"; grep -v "^\s" "$OUT/duo.err" | grep -v get_hrc | head -20
[ -f "$OUT/duo.gcode" ] && { echo "cambi colore: $(grep -c '^; FLUSH_START' "$OUT/duo.gcode")"; grep -m3 -E "^; (filament used \[g\]|estimated printing time|total layer number)" "$OUT/duo.gcode"; grep -c "^;TYPE:Prime tower\|^;TYPE:Wipe tower" "$OUT/duo.gcode"; grep -m2 "^T[0-9]" "$OUT/duo.gcode";
  echo "X/Y degli oggetti (attesi 100-160 / 110-130):"; sed -n '/^;TYPE:Outer wall/,/^;TYPE/p' "$OUT/duo.gcode" | grep -oE "X[0-9.-]+ Y[0-9.-]+" | awk '{x=substr($1,2)+0;y=substr($2,2)+0; if(NR==1||x<a)a=x; if(NR==1||x>b)b=x; if(NR==1||y<c)c=y; if(NR==1||y>d)d=y} END{print "X",a,b,"Y",c,d}'; }
run cubo /tmp/kx.json /tmp/cubo.stl
run mensola /tmp/kx_sup.json /tmp/mensola.stl
run sfera /tmp/kx.json /tmp/sfera.stl
run nodo /tmp/kx_sup.json /tmp/nodo.stl
