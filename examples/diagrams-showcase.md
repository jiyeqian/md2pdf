---
type: general
theme: elegant
title: 三引擎人物关系图展示
---

# 三引擎人物关系图展示

同一组八个人物、十一条真实关系。Dagre 与 ELK 仅改变布局引擎；Graphviz 明确声明同辈与辅助排列。原始回归样例不变。

## 卫青人物关系图：Dagre

```mermaid
---
config:
  layout: dagre
  theme: base
  fontFamily: "PingFang SC, sans-serif"
  themeCSS: |
    .nodeLabel, .nodeLabel p, .edgeLabel, .edgeLabel p { font-family: "PingFang SC", sans-serif; }
  themeVariables:
    fontFamily: "PingFang SC, sans-serif"
    fontSize: "16px"
    textColor: "#334155"
    background: "#f8f7f3"
    lineColor: "#64748b"
    edgeLabelBackground: "#f8f7f3"
  flowchart:
    curve: linear
    nodeSpacing: 40
    rankSpacing: 60
    padding: 12
    useMaxWidth: true
---
flowchart TB
    H["平阳侯"]
    P["平阳公主"]
    E["汉武帝"]
    Z["郑季"]
    W["卫媪"]
    Q["卫青"]
    F["卫子夫"]
    C["卫长子"]

    H ---|妾| W
    Z -.->|供职于| H
    Z -.-|私通| W
    Z -->|父亲| Q
    W -->|母亲| Q
    W -->|母亲| F
    W -->|母亲| C
    C ---|同母兄弟| Q
    F ---|姐弟| Q
    F -.->|侍奉于府中| P
    E -.->|宠幸| F

    classDef main fill:#fef3c7,stroke:#d97706,color:#78350f,stroke-width:3px
    classDef female fill:#fce7f3,stroke:#db2777,color:#831843
    classDef male fill:#dbeafe,stroke:#2563eb,color:#17365d
    classDef royal fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    class Q main
    class W,F female
    class Z,C male
    class H,P,E royal
```

## 卫青人物关系图：ELK

```mermaid
---
config:
  layout: elk
  theme: base
  fontFamily: "PingFang SC, sans-serif"
  themeCSS: |
    .nodeLabel, .nodeLabel p, .edgeLabel, .edgeLabel p { font-family: "PingFang SC", sans-serif; }
  themeVariables:
    fontFamily: "PingFang SC, sans-serif"
    fontSize: "16px"
    textColor: "#334155"
    background: "#f8f7f3"
    lineColor: "#64748b"
    edgeLabelBackground: "#f8f7f3"
  flowchart:
    curve: linear
    nodeSpacing: 40
    rankSpacing: 60
    padding: 12
    useMaxWidth: true
---
flowchart TB
    H["平阳侯"]
    P["平阳公主"]
    E["汉武帝"]
    Z["郑季"]
    W["卫媪"]
    Q["卫青"]
    F["卫子夫"]
    C["卫长子"]

    H ---|妾| W
    Z -.->|供职于| H
    Z -.-|私通| W
    Z -->|父亲| Q
    W -->|母亲| Q
    W -->|母亲| F
    W -->|母亲| C
    C ---|同母兄弟| Q
    F ---|姐弟| Q
    F -.->|侍奉于府中| P
    E -.->|宠幸| F

    classDef main fill:#fef3c7,stroke:#d97706,color:#78350f,stroke-width:3px
    classDef female fill:#fce7f3,stroke:#db2777,color:#831843
    classDef male fill:#dbeafe,stroke:#2563eb,color:#17365d
    classDef royal fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    class Q main
    class W,F female
    class Z,C male
    class H,P,E royal
```

## 卫青人物关系图：Graphviz DOT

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
