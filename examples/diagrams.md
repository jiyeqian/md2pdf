---
type: general
title: 图表排版示例
---

# 图表排版示例

三种图块均可在服务器版、静态版、CLI 中排版。

## 默认 Mermaid：有向与无向连线

```mermaid
flowchart LR
    A ---|无向实线| B
    C -.-|无向虚线| D
    E -->|有向实线| F
    G -.->|有向虚线| H
```

## Mermaid ELK：复杂中文关系图

```mermaid
---
config:
  layout: elk
  theme: base
  themeVariables:
    fontFamily: "PingFang SC, sans-serif"
    fontSize: "16px"
    lineColor: "#64748b"
    edgeLabelBackground: "#ffffff"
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

## Graphviz DOT：严格同层关系图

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
