---
type: general
theme: elegant
---

# 卫青人物关系图：Graphviz DOT

```dot
digraph Family {
  graph [rankdir=TB, nodesep=0.4, ranksep=0.75, splines=spline, bgcolor="#f8f7f3"]
  node [shape=box, style=filled, fontname="PingFang SC", fontsize=12]
  edge [fontname="PingFang SC", fontsize=12, color="#64748b", fontcolor="#334155"]
  H [label="平阳侯", fontcolor="#4c1d95", fillcolor="#ede9fe", color="#7c3aed"]
  E [label="汉武帝", fontcolor="#4c1d95", fillcolor="#ede9fe", color="#7c3aed"]
  P [label="平阳公主", fontcolor="#4c1d95", fillcolor="#ede9fe", color="#7c3aed"]
  Z [label="郑季", fontcolor="#17365d", fillcolor="#dbeafe", color="#2563eb"]
  W [label="卫媪", fontcolor="#831843", fillcolor="#fce7f3", color="#db2777"]
  C [label="卫长子", fontcolor="#17365d", fillcolor="#dbeafe", color="#2563eb"]
  Q [label="卫青", fontcolor="#78350f", fillcolor="#fef3c7", color="#d97706", penwidth=3]
  F [label="卫子夫", fontcolor="#831843", fillcolor="#fce7f3", color="#db2777"]
  { rank=same; H; E; P; }
  { rank=same; Z; W; }
  { rank=same; C; Q; F; }
  // Invisible ordering edges are layout aids, not family relationships.
  C -> Q -> F [style=invis, weight=100]
  H -> Z [label="供职于", dir=back, style=dashed]
  H -> W [label="妾", dir=none]
  Z -> W [label="私通", dir=none, style=dashed, constraint=false]
  Z -> Q [label="父亲", weight=4]
  W -> C [label="母亲"]
  W -> Q [label="母亲", weight=4]
  W -> F [label="母亲"]
  // Invisible points reserve a bottom routing corridor. Neither is a person.
  R1 [label="", shape=point, style=invis, height=0, width=0]
  R2 [label="", shape=point, style=invis, height=0, width=0]
  { rank=same; R1; R2; }
  C -> R1 [style=invis, weight=4]
  Q -> R1 [style=invis, weight=4]
  Q -> R2 [style=invis, weight=4]
  F -> R2 [style=invis, weight=4]
  R1 -> R2 [style=invis, weight=100]
  // Actual sibling relations: use the lower ports; do not alter ranks.
  C:s -> Q:s [label="同母兄弟", dir=none, constraint=false]
  Q:s -> F:s [label="姐弟", dir=none, constraint=false]
  E -> F [label="宠幸", style=dashed]
  P -> F [label="侍奉于府中", dir=back, style=dashed]
}
```
