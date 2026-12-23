# 完整人物关系图三引擎对照与居中验收（2026-12-23）

任务来源：用户对 P0–P2 验收后截图提出的五项补充。沿用 MBP16 `~/Workspace/md2pdf-worktrees/diagrams`，`codex/diagrams`，基线 `9e1056c`，main 不动，3000/3001 保持 AI 工作树。测试为隔离 Chrome、真实本地服务器版与静态版及 CLI PDF，不调用外部付费 API。

## 1. ELK 真实执行证据

实际 Chrome CDP 在固定 Mermaid 11.17.2 bundle 的 Dagre `layout` 断点（0-based 行 598、列 81461，SHA256 `581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8`）仅在 Dagre 图命中；在固定 `@mermaid-js/layout-elk@0.2.2` bundle 的 `await o5.layout(Rs)` 调用点（0-based 行 31、列 6179，SHA256 `a2ac1fae2d6fbe09a7eae4d62b566b0c787ac9b59887523b2e463d670ab38860`）仅 ELK 图命中一次，Dagre 命中 0 次，并记录 ELK `started`、`completed`。并非仅依赖配置值或外观推断。真实断点与图形数据见 `follow-up/comparison.json`、`elk.json`。

## 2. 左偏及空白调查、修复与前后对照

根因是普通裸 `pre.mermaid` 内的 SVG 默认行内左对齐，题注图已有居中规则；不是 ELK 计算出的 viewBox 虚胖。原 ELK viewBox `4 4 404 732`，图中实际可见节点/边/图题的水平边界相对于 SVG 左右各 8 px；修复后完全一致。仅在 `assets/base.css` 增加 scoped `pre.mermaid > svg { display: block; margin-left: auto; margin-right: auto; }`，复用已有 figure 的居中原则，不改引擎、SVG 内部坐标、自然尺寸、viewBox 或浏览器沙箱。

| 同条件测量（CSS px） | 左／右：基线 | 左／右：修复后 |
|---|---:|---:|
| Dagre 实际分页预览 | 15 / 228.625 | 121.8125 / 121.8125 |
| ELK 实际分页预览 | 15 / 238.625 | 126.8125 / 126.8125 |
| 双真实 Web 工作台分页（1440 viewport） | 12.90625 / 203.03125 | 107.96875 / 107.96875 |
| 双真实 Web 工作台流式（1440 viewport） | 15 / 209 | 112 / 112 |

这四组的容器宽度/缩放不同，所以间距不同；对比须同行。Dagre viewBox `0 0 414 592` 不变；ELK `4 4 404 732` 不变。裸图、已有题注及超高图 fit 回归通过。红测及 before/after 的对照截图、PDF、逐项 JSON 已归档。

## 3. 同一完整人物关系图三引擎对照

采用原始 B 的 8 个人物和 11 条关系（4 无箭头、7 有箭头），不是原任务 C 的五人子图；关系文字、方向、虚实保持原输入，图形风格和路径允许差异。三个版本实际生成 SVG、单独矢量 PDF，并将分页预览图用同一个 CSS 像素倍率拼成三联图，没有独立拉伸。Dagre 与 ELK 使用完全相同的原 Mermaid 输入（仅 layout 不同）；DOT 使用完整独立夹具 `tests/fixtures/diagrams/family-full.dot.md`，通过 rank 同排、部分社会/同辈关系不参与分层，且用 `dir=back` 让上层关系可向下布线但保留原实际箭头方向。所有源节点、目标节点、关系文字、箭头目标（7 个）、虚实线逐条通过真实 SVG 检查；三个 PDF 中文文字全部可提取（「母亲」各 3 处）。`follow-up/three-engines.png` 是等倍率视觉对照，`three-engines.pdf` 是截图拼页；`dagre.pdf/elk.pdf/dot.pdf` 是独立真实矢量 PDF。

## 4. DOT 等级约束验证

完整 DOT 父母 y=140.80，三名子女 y=259.60（组内误差 0），其余三人同排。保留全部 11 条实体边、无辅助节点；三条非约束边「私通」「同母兄弟」「姐弟」实际绘出、无箭头、不改变辈分。另进行只改变 `constraint=false` → `true` 的独立最小 A/B，不写 rank=same：两图均保留方向箭头和「复核」标签；false 时 B/C y=95.00/95.00，true 时 y=95.00/183.80，证明确实不施加分层约束（`dot-constraint-control.json`）。完整关系语义正确并不等于零交叉：DOT 的姐弟边仍会穿越亲子关系带，文字较近但没有相互重叠；不承诺全自动最佳排版。

## 5. 三端真实验收

独立审查：真实双 Web 编辑器、实际 iframe 进行 28/28 几何检查（每端 14：1440 宽度 Dagre/ELK/DOT、题注及超高图，各分页/流式；640 宽度 ELK/DOT，各分页/流式）。测量专用 postMessage 探针不改变 iframe sandbox、产品排版样式或几何，先前 CDP frame 探测超时属于测试工具问题。真实 server 「下载 PDF」菜单产生的 PDF；静态「打印 PDF」实际打印 iframe 到 ready 后由同一 Chrome PDF API 将其导出 HTML 打印（测试中抑制实体 OS 打印窗口），以及 CLI 三引擎混排 PDF 均为 3 页，中文可提取，`pdfimages` 确认 0 栅格图，实际目视核查。双端最大居中测量误差 <0.016px，ELK 窄屏流式 73/73px。

额外根测试独立三端导出矩阵 9/9：对 Dagre、ELK、DOT 各自输入使用真实服务器 `/api/pdf` 下载、实际静态 `renderDocument(...,false)` + Chrome 打印（有 SVG）和 CLI 命令行 `src/md2pdf.mjs` 生成，均为 1 页，全部 17 种文本标签存在、三处「母亲」；没有 DOT 源码泄漏到 PDF。测试运行本地隔离静态构建，不覆写用户运行中的静态目录。

## 共同回归与交付

最终 `npm run test:web` 491 项、455 过、36 既有失败（退出 1），与 9e1056c 按用例名称、失败文件、用例、首错及重数完全一致；`npm run check:consistency`、`npm run validate` 通过。新增三个专项测试均通过：

```sh
MD2PDF_DIAGRAM_EVIDENCE="$PWD/output/diagram-evidence-20261223/follow-up-centering/after" node tests/mermaid-centering-browser-checks.mjs
MD2PDF_DIAGRAM_EVIDENCE="$PWD/output/diagram-evidence-20261223/follow-up" node tests/diagram-family-comparison-checks.mjs
MD2PDF_DIAGRAM_EVIDENCE="$PWD/output/diagram-evidence-20261223/follow-up-export" node tests/diagram-family-export-checks.mjs
node output/diagram-evidence-20261223/follow-up-ui/independent-ui.mjs
```

前三个为提交的回归测试；独立审核脚本及输出在 Git 忽略的本地证据目录。

模型分工：GPT-6.2 Sol high（根因、修复与定向测试）、GPT-6.2 Astra high（三引擎实际调用与并排对比）、GPT-6 Astra high（独立真实 UI/PDF、审查）；另一次 GPT-6.3 Astra 未获账户支持，未参与实际工作。

- 验收入口：MBP16 `http://localhost:3016/` 服务端、`http://localhost:3017/` 静态端；打开三份同一关系图输入，比较；PDF 导出核对图形与文字。AI 3000/3001 不变。
- 证据目录：`~/Workspace/md2pdf-worktrees/diagrams/output/diagram-evidence-20261223/`。子目录：
  - `follow-up/`（三引擎同倍率截图、三份 Markdown、SVG、单页矢量 PDF、engineHits JSON、非约束 A/B 等；`baseline-comparison/` 保存基线）。
  - `follow-up-centering/{before,after,red}/`（双工作台/PDF 和红绿测量）。
  - `follow-up-ui/`（真实 28 组，`independent-report.json`、截图/对应 SVG、`final-server-ui-download.pdf`、`final-static-print.pdf`、`final-cli.pdf` 及 `complete-family.md`）。
  - `follow-up-export/`（实际三端 9 份单图 PDF、`export-report.json`）。
  - `follow-up-regression/`（Web TAP、基线比较及项目校验/一致性日志）。
- 本轮无新增产品类型、未创建 PR、未合并、不发布或部署。以本轮提交逆序 `git revert` 可单独回退；不改写历史。覆盖真实 MBP16 Chrome；未验证 Safari/iOS 真机、实体系统打印对话框或本轮独立离线重载；此前 P2 离线验收记录仍保留。已有 colophon 分页边界仍作为既有问题单列，不作扩大修改。
