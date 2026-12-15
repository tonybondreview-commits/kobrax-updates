// Versione per WebAssembly: l'import SVG usa OpenCASCADE, quindi qui non è disponibile.
#include "svg.hpp"
namespace Slic3r {
bool load_svg(const char*, Model*, std::string &message) { message = "SVG non supportato in questa versione"; return false; }
}
