#!/bin/bash
# Compila in WebAssembly (Emscripten) le librerie che servono al motore di OrcaSlicer (libslic3r).
# Tutto statico, con thread (-pthread) ed eccezioni C++ (-fexceptions), installato in $PREFIX.
set -euo pipefail
PREFIX=${PREFIX:-/opt/wd}
SRC=${SRC:-/tmp/depsrc}
JOBS=${JOBS:-$(nproc)}
mkdir -p "$PREFIX" "$SRC"
export EMSCRIPTEN=${EMSCRIPTEN:-$(dirname "$(readlink -f "$(command -v emcc)")")}
# THREADS=0: versione senza thread (per le WebView che non permettono la memoria condivisa)
# (senza -pthread Emscripten fornisce comunque le funzioni pthread "finte": dico a Boost di usarle)
PT=$([ "${THREADS:-1}" = 0 ] && echo "-D_REENTRANT -DBOOST_HAS_PTHREADS" || echo "-pthread")
export CFLAGS="-O2 $PT -fexceptions"
export CXXFLAGS="-O2 $PT -fexceptions"
export LDFLAGS="$([ "${THREADS:-1}" = 0 ] || echo -pthread) -fexceptions"
CM="emcmake cmake -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=$PREFIX -DCMAKE_PREFIX_PATH=$PREFIX \
 -DCMAKE_FIND_ROOT_PATH=$PREFIX -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON"

get() { # get <nome> <url>
  local n=$1 u=$2
  [ -d "$SRC/$n" ] && return 0
  mkdir -p "$SRC/$n.tmp"
  curl -fsSL --retry 3 "$u" -o "$SRC/$n.arc"
  case "$u" in
    *.zip) (cd "$SRC/$n.tmp" && unzip -q "../$n.arc") ;;
    *) tar -xf "$SRC/$n.arc" -C "$SRC/$n.tmp" ;;
  esac
  mv "$SRC/$n.tmp"/* "$SRC/$n"; rm -rf "$SRC/$n.tmp" "$SRC/$n.arc"
}
done_mark() { touch "$PREFIX/.done-$1"; }
is_done() { [ -f "$PREFIX/.done-$1" ]; }
cm_build() { # cm_build <nome> [opzioni cmake...]
  local n=$1; shift
  is_done "$n" && { echo "== $n già pronto"; return 0; }
  echo "== $n"
  rm -rf "$SRC/$n/_b"
  $CM -S "$SRC/$n" -B "$SRC/$n/_b" "$@"
  cmake --build "$SRC/$n/_b" -j"$JOBS"
  cmake --install "$SRC/$n/_b"
  done_mark "$n"
}

# --- piccole librerie ---
get zlib https://github.com/madler/zlib/archive/refs/tags/v1.3.1.tar.gz
if ! is_done zlib; then
  echo "== zlib"
  (cd "$SRC/zlib" && emconfigure ./configure --static --prefix="$PREFIX" && emmake make -j"$JOBS" libz.a && mkdir -p "$PREFIX/lib" "$PREFIX/include" && cp libz.a "$PREFIX/lib/" && cp zlib.h zconf.h "$PREFIX/include/")
  done_mark zlib
fi

get png https://github.com/glennrp/libpng/archive/refs/tags/v1.6.43.tar.gz
cm_build png -DPNG_SHARED=OFF -DPNG_TESTS=OFF -DPNG_TOOLS=OFF -DPNG_HARDWARE_OPTIMIZATIONS=OFF

get jpeg https://github.com/libjpeg-turbo/libjpeg-turbo/archive/refs/tags/3.0.4.tar.gz
cm_build jpeg -DENABLE_SHARED=OFF -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF

get expat https://github.com/libexpat/libexpat/releases/download/R_2_10_0/expat-2.10.0.tar.gz
cm_build expat -DEXPAT_BUILD_TOOLS=OFF -DEXPAT_BUILD_EXAMPLES=OFF -DEXPAT_BUILD_TESTS=OFF -DEXPAT_BUILD_DOCS=OFF -DEXPAT_SHARED_LIBS=OFF

get cereal https://github.com/USCiLab/cereal/archive/refs/tags/v1.3.2.tar.gz
cm_build cereal -DJUST_INSTALL_CEREAL=ON

get eigen https://gitlab.com/libeigen/eigen/-/archive/5.0.1/eigen-5.0.1.tar.gz
cm_build eigen -DBUILD_TESTING=OFF -DEIGEN_BUILD_DOC=OFF -DEIGEN_BUILD_PKGCONFIG=OFF

get nlopt https://github.com/stevengj/nlopt/archive/refs/tags/v2.7.1.tar.gz
cm_build nlopt -DNLOPT_PYTHON=OFF -DNLOPT_OCTAVE=OFF -DNLOPT_MATLAB=OFF -DNLOPT_GUILE=OFF -DNLOPT_SWIG=OFF -DNLOPT_TESTS=OFF -DNLOPT_FORTRAN=OFF

get draco https://github.com/google/draco/archive/refs/tags/1.5.7.tar.gz
cm_build draco -DDRACO_JS_GLUE=OFF -DDRACO_WASM=OFF -DDRACO_TESTS=OFF -DDRACO_ANIMATION_ENCODING=OFF

get assimp https://github.com/assimp/assimp/archive/refs/tags/v5.4.3.tar.gz
cm_build assimp -DASSIMP_BUILD_TESTS=OFF -DASSIMP_BUILD_ASSIMP_TOOLS=OFF -DASSIMP_BUILD_SAMPLES=OFF \
  -DASSIMP_BUILD_ZLIB=OFF -DASSIMP_NO_EXPORT=ON -DASSIMP_INSTALL_PDB=OFF -DASSIMP_WARNINGS_AS_ERRORS=OFF \
  -DASSIMP_BUILD_ALL_IMPORTERS_BY_DEFAULT=OFF -DASSIMP_BUILD_OBJ_IMPORTER=ON -DASSIMP_BUILD_FBX_IMPORTER=ON \
  -DASSIMP_BUILD_PLY_IMPORTER=ON -DASSIMP_BUILD_GLTF_IMPORTER=ON

get libnoise https://github.com/SoftFever/Orca-deps-libnoise/archive/refs/tags/1.0.tar.gz
cm_build libnoise

# --- TBB (thread) ---
get tbb https://github.com/uxlfoundation/oneTBB/archive/refs/tags/v2022.0.0.tar.gz
cm_build tbb -DTBB_TEST=OFF -DTBB_EXAMPLES=OFF -DTBB_STRICT=OFF -DTBB_DISABLE_HWLOC_AUTOMATIC_SEARCH=ON -DTBBMALLOC_BUILD=ON

# --- Boost ---
get boost https://github.com/boostorg/boost/releases/download/boost-1.84.0/boost-1.84.0.tar.xz
# asio (solo header) dichiara context/coroutine, che in WebAssembly non si compilano: Orca non li usa
sed -i "/Boost::context/d;/Boost::coroutine/d" "$SRC/boost/libs/asio/CMakeLists.txt"
cm_build boost -DBOOST_EXCLUDE_LIBRARIES="context;coroutine;coroutine2;fiber;stacktrace;python;mpi;graph_parallel;cobalt;process;test;wave" \
  -DBOOST_LOCALE_ENABLE_ICU=OFF -DBOOST_LOCALE_ENABLE_ICONV=OFF -DBOOST_LOCALE_ENABLE_POSIX=ON \
  -DBOOST_IOSTREAMS_ENABLE_BZIP2=OFF -DBOOST_IOSTREAMS_ENABLE_LZMA=OFF -DBOOST_IOSTREAMS_ENABLE_ZSTD=OFF \
  -DBOOST_IOSTREAMS_ENABLE_ZLIB=ON -DBOOST_RUNTIME_LINK=static

# Boost.Interval non conosce WebAssembly: usa il controllo di arrotondamento C99 (in WASM c'è solo l'arrotondamento al più vicino)
python3 "$(dirname "$0")/fix_interval.py" "$PREFIX/include"

# --- GMP / MPFR (servono a CGAL) ---
if ! is_done gmp; then
  get gmp https://ftp.gnu.org/gnu/gmp/gmp-6.3.0.tar.xz
  (cd "$SRC/gmp" && emconfigure ./configure --host none --disable-assembly --enable-cxx --disable-shared --enable-static --prefix="$PREFIX" \
     CFLAGS="$CFLAGS" CXXFLAGS="$CXXFLAGS" && emmake make -j"$JOBS" && emmake make install)
  done_mark gmp
fi
if ! is_done mpfr; then
  get mpfr https://ftp.gnu.org/gnu/mpfr/mpfr-4.2.1.tar.xz
  (cd "$SRC/mpfr" && emconfigure ./configure --host none --with-gmp="$PREFIX" --disable-shared --enable-static --prefix="$PREFIX" \
     CFLAGS="$CFLAGS" && emmake make -j"$JOBS" && emmake make install)
  done_mark mpfr
fi

get cgal621 https://github.com/CGAL/cgal/releases/download/v6.2.1/CGAL-6.2.1.tar.xz
cm_build cgal621 -DCGAL_HEADER_ONLY=ON -DWITH_CGAL_Qt6=OFF -DWITH_examples=OFF -DWITH_demos=OFF
python3 "$(dirname "$0")/fix_cgal.py" "$PREFIX/include/CGAL/GMP/Gmpzf_type.h"

# --- OpenSSL (solo crypto, per gli hash) ---
if ! is_done openssl; then
  get openssl https://github.com/openssl/openssl/releases/download/openssl-3.3.2/openssl-3.3.2.tar.gz
  (cd "$SRC/openssl" && emconfigure ./Configure linux-generic32 --prefix="$PREFIX" --libdir=lib no-asm no-shared no-threads no-dso \
      no-engine no-sock no-ui-console no-tests no-apps no-afalgeng no-secure-memory \
    && sed -i 's|^CROSS_COMPILE.*$|CROSS_COMPILE=|' Makefile && emmake make -j"$JOBS" build_libs && emmake make install_dev)
  done_mark openssl
fi

# --- OpenCV (solo core) ---
get opencv https://github.com/opencv/opencv/archive/refs/tags/4.10.0.tar.gz
cm_build opencv -DBUILD_LIST=core,imgproc,imgcodecs -DBUILD_opencv_world=OFF -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF -DBUILD_EXAMPLES=OFF \
  -DBUILD_opencv_apps=OFF -DBUILD_DOCS=OFF -DWITH_IPP=OFF -DWITH_ITT=OFF -DWITH_OPENCL=OFF -DWITH_EIGEN=OFF -DWITH_TBB=OFF \
  -DWITH_PTHREADS_PF=OFF -DCV_ENABLE_INTRINSICS=OFF -DCPU_BASELINE= -DCPU_DISPATCH= -DWITH_ZLIB=OFF -DBUILD_ZLIB=OFF \
  -DWITH_PNG=OFF -DWITH_JPEG=OFF -DWITH_TIFF=OFF -DWITH_WEBP=OFF -DWITH_OPENJPEG=OFF -DWITH_JASPER=OFF -DWITH_OPENEXR=OFF \
  -DWITH_PROTOBUF=OFF -DWITH_QUIRC=OFF -DWITH_ADE=OFF -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF -DWITH_V4L=OFF -DWITH_GTK=OFF \
  -DWITH_LAPACK=OFF -DWITH_ITT=OFF -DOPENCV_GENERATE_PKGCONFIG=OFF -DBUILD_JAVA=OFF -DBUILD_opencv_python3=OFF

echo "== dipendenze pronte"
ls "$PREFIX/lib"
