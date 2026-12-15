#!/bin/bash
# Compila il motore di OrcaSlicer (a riga di comando) in WebAssembly e lo prova con Node.
set -euo pipefail
PREFIX=${PREFIX:-/opt/wd}
ORCA=${ORCA:-/tmp/orca}
ORCA_REF=${ORCA_REF:-23ae328e75c5bb2f7d98d85741b9023bd0e6fe1b}
JOBS=${JOBS:-$(nproc)}
HERE=$(cd "$(dirname "$0")" && pwd)
if [ ! -d "$ORCA/.git" ]; then
  git init -q "$ORCA" && git -C "$ORCA" remote add origin https://github.com/SoftFever/OrcaSlicer
  git -C "$ORCA" fetch -q --depth 1 origin "$ORCA_REF" && git -C "$ORCA" checkout -q FETCH_HEAD
fi
python3 "$HERE/patch.py" "$ORCA"
mkdir -p "$PREFIX/libpython"  # Orca copia la cartella di Python dopo il collegamento: qui è vuota
export CFLAGS="-O2 -pthread -fexceptions"
export CXXFLAGS="-O2 -pthread -fexceptions -DCGAL_ALWAYS_ROUND_TO_NEAREST"
LINK="-pthread -fexceptions -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB -sINITIAL_MEMORY=256MB -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB --profiling-funcs -sASSERTIONS=1 -sNODERAWFS=1 -sEXIT_RUNTIME=1"
emcmake cmake -S "$ORCA" -B "$ORCA/_b" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH="$PREFIX" -DCMAKE_FIND_ROOT_PATH="$PREFIX" \
  -DBoost_DIR="$(ls -d $PREFIX/lib/cmake/Boost-*)" -DCMAKE_POLICY_DEFAULT_CMP0167=NEW -DCMAKE_POLICY_DEFAULT_CMP0144=NEW \
  -DSLIC3R_GUI=0 -DSLIC3R_CAD=0 -DSLIC3R_STATIC=1 -DSLIC3R_PCH=0 -DSLIC3R_OPENVDB=0 -DSLIC3R_WARNINGS=0 -DSLIC3R_ENC_CHECK=OFF \
  -DORCA_BUILD_PYTHON_STUBGEN_MODULE=OFF -DBUILD_TESTS=OFF -DORCA_TOOLS=OFF \
  -DCMAKE_EXE_LINKER_FLAGS="$LINK"
cmake --build "$ORCA/_b" --target OrcaSlicer -j"$JOBS" -- -k 0
ls -la "$ORCA/_b/src/" | grep -i "orca" || true

# Variante per il browser / WebView (senza accesso diretto ai file: si usa il file system in memoria)
cd "$ORCA/_b"
LINKCMD=$(ninja -t commands src/orca-slicer.js | tail -1)
WEB="-pthread -fexceptions -O3 -sMODULARIZE=1 -sEXPORT_NAME=OrcaEngine -sENVIRONMENT=web,worker -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB -sINITIAL_MEMORY=64MB \
 -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB --profiling-funcs"
CMD=$(echo "$LINKCMD" | sed -e 's/-sNODERAWFS=1//' -e 's/-sEXIT_RUNTIME=1//' -e 's/-sASSERTIONS=1//' -e 's/-sINITIAL_MEMORY=256MB//' \
  -e 's/-sMAXIMUM_MEMORY=4GB//' -e 's/-sPTHREAD_POOL_SIZE=4//' -e 's/-sSTACK_SIZE=8MB//' -e 's/-sDEFAULT_PTHREAD_STACK_SIZE=4MB//' \
  -e 's/--profiling-funcs//' -e 's/-sALLOW_MEMORY_GROWTH=1//' -e "s#-o src/orca-slicer.js#$WEB -o src/web/orca-engine.js#")
mkdir -p src/web
echo "$CMD"
eval "$CMD"
ls -la "$ORCA/_b/src/web"
