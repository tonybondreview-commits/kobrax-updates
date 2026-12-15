# Boost.Interval in WebAssembly: non c'è modo di cambiare l'arrotondamento (solo "al più vicino"),
# quindi si usa un controllo che non fa nulla. Va bene per gli usi geometrici di Orca.
import os, sys
inc = sys.argv[1]
d = os.path.join(inc, 'boost/numeric/interval')
open(os.path.join(d, 'detail/wasm_rounding_control.hpp'), 'w').write('''#ifndef KOBRA_WASM_ROUNDING_CONTROL_HPP
#define KOBRA_WASM_ROUNDING_CONTROL_HPP
#include <cmath>
namespace boost { namespace numeric { namespace interval_lib {
namespace detail {
struct wasm_rounding_control {
  typedef int rounding_mode;
  static void set_rounding_mode(rounding_mode) {}
  static void get_rounding_mode(rounding_mode &m) { m = 0; }
  static void downward() {}
  static void upward() {}
  static void to_nearest() {}
  static void toward_zero() {}
  template<class T> static T to_int(const T &r) { return std::nearbyint(r); }
};
}
template<> struct rounding_control<float> : detail::wasm_rounding_control
{ static float force_rounding(float const &r) { volatile float r_ = r; return r_; } };
template<> struct rounding_control<double> : detail::wasm_rounding_control
{ static double force_rounding(double const &r) { volatile double r_ = r; return r_; } };
template<> struct rounding_control<long double> : detail::wasm_rounding_control
{ static long double force_rounding(long double const &r) { volatile long double r_ = r; return r_; } };
}}}
#undef BOOST_NUMERIC_INTERVAL_NO_HARDWARE
#endif
''')
p = os.path.join(d, 'hw_rounding.hpp')
s = open(p).read()
new = '#if defined(__EMSCRIPTEN__)\n#  include <boost/numeric/interval/detail/wasm_rounding_control.hpp>\n#elif'
if 'wasm_rounding_control' not in s:
    old_emc = '#if defined(__EMSCRIPTEN__)\n#  include <boost/numeric/interval/detail/c99_rounding_control.hpp>\n#elif'
    if old_emc in s:
        s = s.replace(old_emc, new, 1)
    else:
        s = s.replace('#if defined(__x86_64__) && !defined(BOOST_NO_FENV_H)', new + ' defined(__x86_64__) && !defined(BOOST_NO_FENV_H)', 1)
    assert 'wasm_rounding_control' in s
    open(p, 'w').write(s)
print('interval ok')
