---
type: general
theme: elegant
---

# 卫青人物关系图：Dagre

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
