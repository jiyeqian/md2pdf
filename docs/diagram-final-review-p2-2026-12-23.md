# 展示样例 P2：三引擎外观对齐及 DOT 同辈走线（2026-12-23）

在 `codex/diagrams`、基线 `2e55298` 上新增展示夹具，未改 A/B/C、完整关系回归夹具或产品通用渲染。Dagre、ELK 和 Graphviz DOT 分别为 `tests/fixtures/diagrams/showcase-dagre.md`、`showcase-elk.md` 和 `showcase-dot.md`，均可独立打开。Dagre 与 ELK 的 fenced 配置仅 `layout` 不同。

## 同一批人物与样式

三个实际 Chromium 分页 SVG 均有 8 个可见人物、11 条带标签的实体关系，逐条核验连接双方、7 个实际箭头方向、4 条无箭头关系，以及「私通」「供职于」「侍奉于府中」「宠幸」四条虚/点画边。保留三个「母亲」标签。三案人物填色依据同一分组调色盘，均用 `PingFang SC`，以当前自然缩放实测文字均为 16 CSS px（Mermaid 16px；DOT SVG 12 个坐标单位，经其 4/3 变换）。Chrome `CSS.getPlatformFontsForNode` 分别核验首个人名三字实际均由 `PingFangSC-Regular` 绘制。

画布统一 `#f8f7f3`（elegant 的代码块底色）：Mermaid SVG 透明，取所在 `pre` 的实际 computed 色；DOT SVG 明确设置白纸上的等色背景路径 `bgcolor="#f8f7f3"`。Mermaid 图内主题背景与标签底色也指定同色。没有为对齐背景修改通用 CSS 或绕开 Mermaid 的样式作用域。三个独立 Markdown 顶端显式声明 `type: general` 和 `theme: elegant`；组合展示只需保留一份相同文档 frontmatter。三联图从本机真实 Chromium 分页截图按同一倍率排版，未逐图拉伸。

## DOT 实测：卫青居中，两个同辈弧不进亲子区

真实 md2pdf Graphviz WASM 标明版本 16.1.2。对象中心统一换算到根 SVG 坐标。卫长子 C、卫青 Q、卫子夫 F 的 x 约 31 / 162 / 274，y 均约 230.80；郑季和卫媪 y 均约 126.40。子女框下沿 y=248.80；对两个关系路径各采样 129 点，最小 y 分别约 249.80，最大 y 分别为 293.46（同母兄弟）和 287.13（姐弟）。两条都是原有、单独、无箭头、`constraint=false` 的真实边，未拆段、未遮挡亲子区。

辅助与真实关系严格区分：`C -> Q -> F [style=invis, weight=100]` 是高权重横序提示；R1/R2 是不可见点，另有五条不可见布局引导边令 Graphviz 预留底部关系走廊；两条可见同辈边从各端南侧引出。辅助点和边没有画在最终 SVG 内，不算人物/关系、不影响所核验的八人十一边。原活动中的「私通」仍为无箭头、非约束虚线。

| 控制 | 项目 WASM 子女从左至右 | 兄弟 / 姐弟弧最小 y（该案各自的 SVG 坐标） |
| --- | --- | --- |
| 原完整 DOT 夹具，不改动 | Q、C、F | 278.60 / 201.70，子女框底 277.60；姐弟边进入亲子区 |
| 只用同辈排序链、不保留走廊 | Q、C、F | 249.80 / 249.80，子女框底 248.80；顺序不满足，后者平贴下沿 |
| 只移除排序链、保留走廊 | C、Q、F | 249.80 / 249.80，子女框底 248.80，和最终样例一致 |
| 最终展示：排序链及走廊 | C、Q、F | 249.80 / 249.80，子女框底 248.80，两弧均在下方 |

本例横序不能归因于高权重链单独生效；是实际 DOT 算法、同排、辅助走廊及端口组合结果。独立原生 Graphviz 16.1.2 同样看见「最终/去链 C/Q/F、仅链/原样 Q/C/F」；不同字体测量环境不要求坐标逐像素一致。项目 WASM 仍有郑季→卫青「父亲」线与卫媪→卫长子「母亲」线一处交叉（SVG 同坐标采样约 (63.81, 204.34)）；二者关系文本不重叠。未声称整个图零交叉，也没有把任何关系隐藏。

## 真实产物与复跑

```sh
MD2PDF_DIAGRAM_EVIDENCE="$PWD/output/diagram-evidence-20261223/final-review-p2" \
  node tests/diagram-showcase-browser-checks.mjs
```

测试起随机本地服务并使用项目渲染路径及固定 vendor 及实际 Chromium；接收预览 HTML 后，等待分页、布局就绪，核对真实 Dagre/ELK 核心断点和 DOT Worker 产物，生成三份单页 PDF。三份 PDF 均可提取全套人物和关系标签，`pdfimages -list` 无栅格图。对照大图为同尺度 PNG 和截图拼页 PDF，非单图矢量 PDF 的替代。此 P2 展示任务不自行改 3016/3017 或其他工作树；公共组合示例和静态、真实 UI 最终验收由协调任务单列。

本地归档 `output/diagram-evidence-20261223/final-review-p2/`：
- `three-engines.png/.pdf`、`{dagre,elk,dot}.{json,md,png,pdf,svg}`；
- `comparison.json`、`wasm-routing-ab.json`、`{original-full,only-ordering-chain,without-ordering-chain}.{png,pdf}`；
- `native/` 原生 Graphviz 版本、原始控制 DOT/PNG/SVG/plain 与诊断；`red-background.log`、`red-font.log` 记录首轮识别到背景作用域与字体默认值不一致，随后采用共用有效画布与显式图内字体修正。
