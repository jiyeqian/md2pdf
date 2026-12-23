---
type: general
title: md2pdf 图表引擎最终复审验收报告
---

# md2pdf 图表引擎最终复审验收报告

日期：2026-12-23（北京时间）。任务分支：`codex/diagrams`。本轮产品基线：`2e55298cc68391b2855809a2c803a8c2996df7f8`。测试基线上的程序代码未改动；只补测试观测、展示源文件、指南与复审文档。不改 main、AI 分支，不部署或发布。

## 一、结论与工作清单

| 阶段 | 任务 | 验收结果 |
|---|---|---|
| P1.1 | Dagre / ELK 真实调用原始记录 | 通过；34 个原始 CDP pause，真实 Dagre 18、ELK 适配器 8、elkjs layout dispatch 8；带脚本 SHA 与调用栈 |
| P1.2 | 服务器、静态、CLI、实际 PDF 矩阵 | 通过；本轮六套真实浏览器/导出测试；另保留上轮独立双 UI 28 组及三端导出 9 组历史证据 |
| P1.3 | SVG 实际边界、viewBox、水平误差 | 通过；原始完整三图外水平中心误差均 0，12 个几何样例最大 0.0078125 CSS px |
| P1.4 | 离线、故障、坏源码恢复、多图混排 | 通过；静态缓存后全断网，服务器/静态错误及恢复、CLI 失败非零退出，混排后图保留。诊断文案局限单列 |
| P2.1 | 原测试样例保留，新展示样例 | 通过；原 a/b/c/mixed/family-full.dot 文件未改；新增三份独立 Markdown 和公开组合例 |
| P2.2 | 卫青位于两同辈之间 | 通过；三人同层，C / Q / F 横坐标依次增大 |
| P2.3 | 隐形高权重辅助边 | 通过；实测链及 A/B 对照，链独自不能保证横序，不计额外业务关系 |
| P2.4 | 同辈关系不穿过亲子区 | 通过；实际两条同辈弧从节点底边绕行，无语义拆分；亲子线自身仍有一处交叉，不宣称零交叉 |
| P2.5 | 统一示例字体、配色、背景 | 通过；真实 DOM 测得 PingFang SC，渲染有效字号 16 CSS px，统一四色及 #f8f7f3 有效画布 |
| P3.1–3 | 选型、完整 Markdown、布局参数 | 通过；用户指南提供三份独立完整例，经 CLI + Chrome 验证图题及引用 |
| P3.4 | 禁止人物或样例专用通用层逻辑 | 通过；所有人物、辈分、字体和辅助布局写在输入，通用渲染产品源文件无变更 |

## 二、P1：原始而非推断的引擎证据

详见 `diagram-final-review-p1-2026-12-23.md` 及原始目录 `final-review-p1/`。真实 Chromium CDP 用 vendor 的精确 SHA-256 绑定断点。Dagre 598:81461（零基行列）命中实际 layout；ELK 31:6179 命中适配器 `await o5.layout(Rs)`，紧接 5:77919 命中 elkjs 的 `worker.postMessage({cmd:"layout",graph:gn...})`。完整原始 `Debugger.paused` 消息以 gzip 保存，索引记录实际 callFrames、hitBreakpoints 及脚本 hash。显式 ELK 的同一次合法渲染无 Dagre 命中，不凭配置值或图的外观推断，不宣称逐步跟踪 worker 内所有布局算法。

| 原始完整人物图 | SVG getBBox（x,y,w,h） | viewBox | 左/右间距 CSS px | 水平中心偏差 |
|---|---|---|---|---|
| Dagre | 8, 8, 398, 576 | 0, 0, 414, 592 | 121.8125 / 121.8125 | 0 |
| ELK | 12, 12, 388, 716 | 4, 4, 404, 732 | 126.8125 / 126.8125 | 0 |
| DOT | 0, 0, 437, 303.4 | 0, 0, 437, 303 | 37.484375 / 37.484375 | 0 |

内容 BBox 是真实 SVG 几何范围（DOT 根包含白底多边形）；viewBox 是 SVG 逻辑视口，外水平中心偏差是图中心与容器中心的绝对距离，不将根 BBox 与实际可见人物区域混淆。新展示 DOT 的 bbox 为 0,0,396,308.52，viewBox 为 0,0,396,309，外左右间距 64.8125 / 64.8125，中心差 0。

### 入口矩阵

| 检查 | 服务器版 | 静态版 | CLI | PDF |
|---|---|---|---|---|
| Dagre/ELK 显式、默认、混排 | 真 HTTP API / Chrome | 实际静态 renderer / Chrome | CLI HTML 与实际命令 | 真实 HTTP、静态打印路径、CLI PDF |
| 完整 DOT / 混排 / 题注 | 实际预览和下载 | 实际静态预览及打印 | 实际导出 | 文字可提取、真实矢量图；公开组合 PDF 3 页 A4、0 栅格图片 |
| 加载/计算失败 | 注入确定故障，真实告警 | 同项 | 隔离 loader 故障，非零退出 | 不生成貌似成功的缺图成品 |
| 错误源码修复 | 真编辑器警告后恢复 | 真编辑器警告后恢复 | 坏 DOT/ELK 导出拒绝 | 修复后成功；后续图不被坏图阻塞 |
| 离线 | 仅本地服务/外网阻断，不宣称断网服务器还可访问 | 缓存后 Chrome 全断网含 localhost，ELK/DOT 编辑、恢复成功 | 本地资产运行 | 本地导出已验证；静态 OS 原生打印窗口未实测 |

六套本轮测试：引擎矩阵 20 组；双 Web ELK 状态及恢复；12 个居中几何样例；原完整三图与非约束 A/B；DOT 13 组矩阵（含 Worker 超时）；双 Web DOT 实际离线与恢复。历史上轮 28 组双 UI 与 9 组单图跨入口 PDF 不混计为本轮。每一套的原始日志与产物 SHA 清单在 `final-review-p1/`。

已知局限：坏 Mermaid 语法在 parse 前失败时，旧提示可能写「请求 dagre 布局」，但 CDP 证明坏图未执行 Dagre，合法后图可正常运行。它是诊断措辞缺陷，本轮未改通用渲染逻辑。

## 三、P2：优化显示，而不改变测试语义

原始 `tests/fixtures/diagrams/{a,b,c,mixed,family-full.dot}.md` 全部保留。新增 `showcase-dagre.md`、`showcase-elk.md`、`showcase-dot.md`，及 `examples/diagrams-showcase.md`，同一 8 位人物、11 条真实关系、7 个正确箭头，端点、虚实线、标签逐项保持。Mermaid 两布局只改变引擎；DOT 用 `rank=same`、`constraint=false`、`C -> Q -> F [style=invis, weight=100]` 与不可见走廊点，关系边从下侧端口绕行。辅助布局节点与边仅影响排版，不是人物或新增关系。WASM A/B：只留排序链而无走廊仍为 Q/C/F；去掉排序链而保留走廊则同最终坐标，因此不能把正确顺序归功于排序链单项。底部走廊是本例关键。

Graphviz 真实渲染 C/Q/F x 约 31、162、274，三者 y 均约 230.8；两同辈曲线全部位于子节点底边约 y=248.8 以下。图中可见 8 人 11 边，辅助边不可见。本例同辈关系不穿亲子关系区，但一处亲子线路相交仍存在，不对任意图承诺无交叉。真实平行比较 `final-review-p2/three-engines.png`；单图 PDF/SVG/JSON、原始样例与辅助边对照见同目录。三张采用共同倍率显示，截图拼页不是独立矢量导出的替代。

## 四、P3：用户文档

`diagram-engine-guide.md` 给出选择顺序、完整可复制 Markdown（Dagre、ELK、DOT）、同层/非约束边/端口/不可见边/权重含义、资源与失败恢复，明确代码示例内的辅助元素不同于业务关系。指南三例真实 Chrome：Dagre/ELK 各 4 节点、4 边、4 箭头；DOT 4 节点、5 可见边、4 箭头且 B/C 同层；不可见边未显示，图题与 `\ref` 均通过，真实 CLI PDF 各 1 页。完整原始数据在 `p3-guide/`。

指南 PDF 用本地 Pandoc 与 Chrome 忠实排版，保留代码围栏中的 `\ref{fig:figure-1}` 字面文本；项目普通 PDF 预处理在展示源码时可能把代码围栏内的引用写成问号，故此处不将指南 PDF 误充为 md2pdf 自身的验收结果。实际图表 PDF 均另由 md2pdf 导出。此现有源码展示限制建议未来独立复审，不在本轮扩大共用逻辑改动。

## 五、复审材料及复跑

MBP16 工作树：`~/Workspace/md2pdf-worktrees/diagrams`。服务器版 `http://localhost:3016/`、静态版 `http://localhost:3017/`。打开 `examples/diagrams-showcase.md`，分别观察 Dagre、ELK、DOT 与导出，DOT 子女同排且下方两同辈弧不跨亲子区。AI 3000/3001 独立。

详细证据见 [P1 专项报告](diagram-final-review-p1-2026-12-23.md)、[P2 展示报告](diagram-final-review-p2-2026-12-23.md) 及 [用户指南](diagram-engine-guide.md)。全量 Web 原样首跑与同格式 TAP 复跑均 491 / 455 / 36；与上轮已记录基线按测试名、失败文件、首错及重数完全相同，不掩盖既有失败。`npm run check:consistency`、`npm run validate` 通过；`final-delivery/` 留存日志。证据包包含原始 CDP、结构化数据、完整日志、可复跑脚本、样例 MD、实际 PDF / SVG 及 SHA-256 校验清单。测试需独立检出或临时副本，避免覆盖正在验收的静态目录；详见 P1 专项的命令。

模型分工：GPT-6.2 Astra high（P1 实际引擎、证据及回归），GPT-6.2 Sol high（P2 优化样例和真实几何），GPT-6 Astra high（P3 指南与验证）；主协调负责集成复核、实际组合 PDF、全量回归及交付。无私人文稿或付费模型调用。未验证 Safari/iOS 真机、真实 OS 打印弹窗、未预热首次离线使用；保留此前既有分页版权独占页边界。
