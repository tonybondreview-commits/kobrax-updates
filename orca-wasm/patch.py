#!/usr/bin/env python3
"""Adatta il sorgente di OrcaSlicer alla compilazione in WebAssembly.
Toglie solo ciò che sul telefono non serve (interfaccia grafica, OpenCASCADE per STEP/SVG,
OpenGL, rete): il motore di slicing resta quello originale."""
import os, re, shutil, sys

ORCA = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__))

def edit(rel, pairs, must=True):
    p = os.path.join(ORCA, rel)
    s = open(p, encoding='utf-8').read()
    for a, b in pairs:
        if a not in s:
            if must:
                sys.exit(f'patch: non trovo in {rel}:\n{a}')
            continue
        s = s.replace(a, b)
    open(p, 'w', encoding='utf-8').write(s)

# --- file STEP/SVG senza OpenCASCADE ---
for f, dst in [('STEP.hpp', 'Format/STEP.hpp'), ('STEP.cpp', 'Format/STEP.cpp'), ('svg.cpp', 'Format/svg.cpp')]:
    shutil.copy(os.path.join(HERE, 'stubs', f), os.path.join(ORCA, 'src/libslic3r', dst))

# --- CMake principale ---
edit('CMakeLists.txt', [
    ('if (CMAKE_SYSTEM_NAME STREQUAL "Linux")\n    find_package(PkgConfig REQUIRED)',
     'if (CMAKE_SYSTEM_NAME STREQUAL "Linux" AND NOT EMSCRIPTEN)\n    find_package(PkgConfig REQUIRED)'),
    ('find_package(CURL REQUIRED)',
     'if (EMSCRIPTEN)\n  add_library(CURL::libcurl INTERFACE IMPORTED GLOBAL)\nelse()\nfind_package(CURL REQUIRED)\nendif()'),
    ('set(OpenGL_GL_PREFERENCE "LEGACY")\nfind_package(OpenGL REQUIRED)',
     'if (NOT EMSCRIPTEN)\nset(OpenGL_GL_PREFERENCE "LEGACY")\nfind_package(OpenGL REQUIRED)\nendif()'),
    ('find_package(Python3 ${_bundled_python_version} EXACT REQUIRED\n    COMPONENTS Interpreter Development.Embed\n)',
     'if (EMSCRIPTEN)\n  add_library(Python3::Python INTERFACE IMPORTED GLOBAL)\nelse()\nfind_package(Python3 ${_bundled_python_version} EXACT REQUIRED\n    COMPONENTS Interpreter Development.Embed\n)\nendif()'),
    ('find_package(glfw3 REQUIRED)', 'if (NOT EMSCRIPTEN)\nfind_package(glfw3 REQUIRED)\nendif()'),
])

# --- libslic3r senza OpenCASCADE ---
edit('src/libslic3r/CMakeLists.txt', [
    ('set(OpenCASCADE_DIR "${CMAKE_PREFIX_PATH}/lib/cmake/occt")\nfind_package(OpenCASCADE REQUIRED)\ntarget_include_directories(libslic3r SYSTEM PUBLIC ${OpenCASCADE_INCLUDE_DIR})',
     '# OpenCASCADE non disponibile in WebAssembly'),
])
p = os.path.join(ORCA, 'src/libslic3r/CMakeLists.txt')
s = open(p).read()
# la lista dei toolkit OCCT diventa vuota
s = re.sub(r'set\(OCCT_LIBS\n(?:\s+TK\w+\n)+\s*\)', 'set(OCCT_LIBS "")', s, count=1)
s = s.replace('        opencv_world\n', '        opencv_imgcodecs opencv_imgproc opencv_core\n')
s = s.replace('get_target_property(_occt_configs TKernel IMPORTED_CONFIGURATIONS)', 'return()  # mai su Windows qui')
open(p, 'w').write(s)

# --- eseguibile a riga di comando senza librerie di sistema Linux ---
edit('src/CMakeLists.txt', [
    ('target_link_libraries(OrcaSlicer ${CMAKE_DL_LIBS} -lstdc++ Threads::Threads pangoft2-1.0)',
     'if (EMSCRIPTEN)\n    target_link_libraries(OrcaSlicer ${CMAKE_DL_LIBS})\nelse()\n    target_link_libraries(OrcaSlicer ${CMAKE_DL_LIBS} -lstdc++ Threads::Threads pangoft2-1.0)\nendif()'),
    ('    if (NOT APPLE)\n        set(output_sos_Release "")', '    if (NOT APPLE AND NOT EMSCRIPTEN)\n        set(output_sos_Release "")'),
])
edit('src/libslic3r/Platform.cpp', [('static_assert(false, "Unknown platform detected");', '// WebAssembly: piattaforma sconosciuta')])

# Bug che si vede solo a 32 bit (WebAssembly): size()-1 con vettore vuoto diventa 4294967295 invece di -1
edit('src/libslic3r/Arachne/SkeletalTrapezoidation.cpp', [
    ('for (next_inset_idx = left.toolpath_locations.size() - 1;', 'for (next_inset_idx = coord_t(left.toolpath_locations.size()) - 1;')])

# il programma a riga di comando ufficiale dipende dall'interfaccia: usiamo il nostro
shutil.copy(os.path.join(HERE, 'kobra_orca.cpp'), os.path.join(ORCA, 'src', 'kobra_orca.cpp'))
edit('src/CMakeLists.txt', [
    ('    add_executable(OrcaSlicer OrcaSlicer.cpp OrcaSlicer.hpp)',
     '    if (EMSCRIPTEN)\n        add_executable(OrcaSlicer kobra_orca.cpp)\n    else()\n    add_executable(OrcaSlicer OrcaSlicer.cpp OrcaSlicer.hpp)\n    endif()'),
])
print('patch applicate')
