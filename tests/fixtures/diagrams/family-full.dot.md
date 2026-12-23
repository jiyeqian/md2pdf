```dot
digraph Family {
  graph [rankdir=TB, nodesep=0.42, ranksep=0.9, splines=polyline]
  node [shape=box, style=filled, fontname="sans-serif"]
  edge [fontname="sans-serif", color="#64748b"]
  H [label="平阳侯", fillcolor="#ede9fe", color="#7c3aed"]
  E [label="汉武帝", fillcolor="#ede9fe", color="#7c3aed"]
  P [label="平阳公主", fillcolor="#ede9fe", color="#7c3aed"]
  Z [label="郑季", fillcolor="#dbeafe", color="#2563eb"]
  W [label="卫媪", fillcolor="#fce7f3", color="#db2777"]
  C [label="卫长子", fillcolor="#dbeafe", color="#2563eb"]
  Q [label="卫青", fillcolor="#fef3c7", color="#d97706", penwidth=3]
  F [label="卫子夫", fillcolor="#fce7f3", color="#db2777"]
  { rank=same; H; E; P; }
  { rank=same; Z; W; }
  { rank=same; C; Q; F; }
  H -> Z [label="供职于", dir=back, style=dashed]
  H -> W [label="妾", dir=none]
  Z -> W [label="私通", dir=none, style=dashed, constraint=false]
  Z -> Q [label="父亲", weight=4]
  W -> C [label="母亲"]
  W -> Q [label="母亲", weight=4]
  W -> F [label="母亲"]
  C:s -> Q:s [label="同母兄弟", dir=none, constraint=false]
  Q:s -> F:s [label="姐弟", dir=none, constraint=false]
  E -> F [label="宠幸", style=dashed]
  P -> F [label="侍奉于府中", dir=back, style=dashed]
}
```
