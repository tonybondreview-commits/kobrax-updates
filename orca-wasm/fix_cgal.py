# Con il clang di Emscripten gli operatori misti di Gmpzf (con double) vanno dichiarati
# prima della classe, altrimenti i confronti generati da Boost risultano ambigui.
import sys
p = sys.argv[1]
s = open(p).read()
if 'KOBRA_GMPZF_FWD' not in s:
    fwd = ('// KOBRA_GMPZF_FWD\nclass Gmpzf;\n'
           'bool operator<(const Gmpzf&, const Gmpzf&);\nbool operator==(const Gmpzf&, const Gmpzf&);\n'
           'bool operator<(const Gmpzf&, int);\nbool operator<(const Gmpzf&, double);\n'
           'bool operator==(const Gmpzf&, int);\nbool operator==(const Gmpzf&, double);\n'
           'bool operator>(const Gmpzf&, int);\nbool operator>(const Gmpzf&, double);\n\n')
    a = 'class Gmpzf :\n'
    assert a in s
    s = s.replace(a, fwd + a, 1)
    open(p, 'w').write(s)
print('Gmpzf ok')
