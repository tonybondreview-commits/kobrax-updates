# Crea modelli di prova in STL ASCII: cubo 20 mm, mensola a T (sbalzi che richiedono supporti), sfera.
import math, sys
d = sys.argv[1]
def box(x0,y0,z0,x1,y1,z1):
    v=[(x,y,z) for x in (x0,x1) for y in (y0,y1) for z in (z0,z1)]
    f=[(0,2,3,1),(4,5,7,6),(0,1,5,4),(2,6,7,3),(0,4,6,2),(1,3,7,5)]
    t=[]
    for a,b,c,e in f: t+= [(v[a],v[b],v[c]),(v[a],v[c],v[e])]
    return t
def write(name, tris):
    with open(f'{d}/{name}.stl','w') as o:
        o.write('solid m\n')
        for a,b,c in tris:
            o.write('facet normal 0 0 0\nouter loop\n'+''.join(f'vertex {p[0]} {p[1]} {p[2]}\n' for p in (a,b,c))+'endloop\nendfacet\n')
        o.write('endsolid m\n')
write('cubo', box(0,0,0,20,20,20))
write('mensola', box(15,15,0,25,25,30)+box(0,0,30,40,40,35))
t=[]; R=25; N=48
def P(i,j):
    th=math.pi*i/N; ph=2*math.pi*j/N
    return (R*math.sin(th)*math.cos(ph), R*math.sin(th)*math.sin(ph), R+R*math.cos(th))
for i in range(N):
    for j in range(N):
        a,b,c,e=P(i,j),P(i+1,j),P(i+1,j+1),P(i,j+1)
        t+=[(a,b,c),(a,c,e)]
write('sfera', t)
# nodo torico (~115k triangoli, 70 mm): modello pesante e pieno di sbalzi
def knot(u):
    p, q = 2, 3
    r = 20 + 8*math.cos(q*u)
    return (r*math.cos(p*u), r*math.sin(p*u), 8*math.sin(q*u))
NU, NV, rt = 1200, 48, 5.0
ring = []
for i in range(NU):
    u = 2*math.pi*i/NU
    c = knot(u); n = knot(u + 1e-3)
    t = [n[k]-c[k] for k in range(3)]; L = math.sqrt(sum(x*x for x in t)); t = [x/L for x in t]
    a = [0, 0, 1] if abs(t[2]) < 0.9 else [1, 0, 0]
    b1 = [t[1]*a[2]-t[2]*a[1], t[2]*a[0]-t[0]*a[2], t[0]*a[1]-t[1]*a[0]]; L = math.sqrt(sum(x*x for x in b1)); b1 = [x/L for x in b1]
    b2 = [t[1]*b1[2]-t[2]*b1[1], t[2]*b1[0]-t[0]*b1[2], t[0]*b1[1]-t[1]*b1[0]]
    ring.append([tuple(c[k] + rt*(math.cos(2*math.pi*j/NV)*b1[k] + math.sin(2*math.pi*j/NV)*b2[k]) + (40 if k == 2 else 35) for k in range(3)) for j in range(NV)])
t = []
for i in range(NU):
    for j in range(NV):
        a, b, c, e = ring[i][j], ring[(i+1) % NU][j], ring[(i+1) % NU][(j+1) % NV], ring[i][(j+1) % NV]
        t += [(a, b, c), (a, c, e)]
write('nodo', t)
# due blocchi affiancati per la prova multicolore (già posizionati sul piano)
write('duoA', box(100, 110, 0, 120, 130, 15))
write('duoB', box(140, 110, 0, 160, 130, 15))
write('duoC', box(98, 108, 8, 122, 132, 16))   # zona "dipinta" (modificatore) sulla parte alta di A
