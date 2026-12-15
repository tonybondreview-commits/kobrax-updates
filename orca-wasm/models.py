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
