```dot
digraph Family {
    graph [rankdir=TB, nodesep=0.55, ranksep=0.85]
    node [shape=box, fontname="sans-serif"]
    edge [fontname="sans-serif"]
    Z [label="郑季"]
    W [label="卫媪"]
    C [label="卫长子"]
    Q [label="卫青", style=filled, fillcolor="#fef3c7"]
    F [label="卫子夫"]
    { rank=same; Z; W; }
    { rank=same; C; Q; F; }
    Z -> Q [label="父亲"]
    W -> { C Q F } [label="母亲"]
    Z -> W [dir=none, constraint=false, style=dashed, label="私通"]
    C -> Q [dir=none, constraint=false, label="同母兄弟"]
    Q -> F [dir=none, constraint=false, label="姐弟"]
}
```
