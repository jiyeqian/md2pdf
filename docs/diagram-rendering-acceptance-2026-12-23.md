# 图表渲染改进验收（2026-12-23）

任务书版本 20261223.01；分支 `codex/diagrams`，基线 `main@e0b478f`（干净工作树、md2pdf 1.19.7）。P0→P1→P2 独立提交，不合并、不发布、不部署。原 AI 3000/3001 不受影响；本任务使用 MBP16 的 3016/3017。测试使用合成夹具和隔离 Chrome。

## P0 · Mermaid 连线语义（通过）

- [x] 真实红绿：官方 Mermaid 11.4.1 本地 bundle（2,571,900 B、SHA256 `a43bc1afd446f9c4cc66ac5dd45d02e8d65e26fc5344ec0ef787f88d6ddb6f9e`）在**分页前原始 SVG** 中已将 A 的四条边错误绑定箭头、B 十一条均有箭头；不是 defs 里未使用的 marker，也不是分页克隆或后处理导致。新用例在基线断言 `L_A_B_0 end true !== false`，原始和分页截图/PDF 留存。
- [x] 固定官方 Mermaid 11.17.2（3,572,661 B、+1,000,761 B，约 +38.9%）。保持原发行 UMD 字节不变；npm 完整包 SHA-512、文件 SHA-256、许可证及来源见 `vendor/mermaid/provenance.json`；`bash scripts/vendor-mermaid.sh --check` 可复核资产。官方 UMD 内既有尾空格保留，不能为 diff --check 修改 pinned vendor；其他新增源代码/文档单独核对。补充第三方署名与许可原文。
- [x] A 两种无向无箭头、两种有向有箭头，实线/虚线正确。B 8 节点 11 边，4 无箭头、7 有箭头；在 P0 尚未注册 ELK，不将 B 的布局判作 ELK 成功。
- [x] 多图配置隔离：连续图的字号 15→22→12→15、颜色及 LR/TB 几何恢复原值；实际边路径 marker 局部引用，SVG ID 无重复；裸图、带题注/编号、时序图、中文长标签、分页后无裁切及结尾内容。
- [x] `node tests/diagram-semantics-browser-checks.mjs` 综合实测：raw HTML 702 ms、paged 562 ms、真实 3016 Web 预览 978 ms、真实 3017 静态预览 758 ms、静态离线打印 762 ms（单次整文档样本，不作统计性能承诺）。CLI、服务端下载 PDF、静态打印均 3 页，中文与末尾检查通过，独立目视检查截图及前后 PDF。
- [x] 既有 Mermaid 页适配浏览器回归通过；preview/pagination 25/25；`npm run validate` 与 `npm run check:consistency` 通过；全量 Web 基线与候选都是 491 项 455 过/36 既有失败，按文件、用例、首错和名称重数一致。

**证据目录（MBP16，Git 忽略）**：`~/Workspace/md2pdf-worktrees/diagrams/output/diagram-evidence-20261223/`。
- `p0-before/`：raw.png / paged.png / raw.pdf / paged.pdf / JSON、SVG、red-test/red.log。
- `p0-candidate/`：同输入仅替换官方 bundle。
- `p0-after/`：server-workbench.png / static-preview.png / paged.png / cli.pdf / server-download.pdf / static-preview.pdf / run.log / summary.json 与 SVG。
- `p0-before-after-sheet.jpg`：前后 PDF 光栅拼图。基线与升级同输入见 A/B，混排证据另列，不混作同一输入。

模型：GPT-6.1 Terra low（vendor）、GPT-6.2 Astra high（真实 Chrome/CLI/PDF）、GPT-6 Astra high（独立审查）。

## P1 · 显式 ELK 布局（通过）

- [x] 基线 `3d232f9`：同一 B 的省略 layout、显式 dagre、显式 elk 均命中 Mermaid 11.17.2 的真实 Dagre layout CDP 断点；此前请求 elk 静默回退，不是基于截图或配置推测。证据 `p1-before/actual-dagre.json`。
- [x] 固定 `@mermaid-js/layout-elk@0.2.2` 与兼容 Mermaid 11.17.2、本地锁定构建、完整许可证及校验。单一 IIFE `vendor/mermaid-elk/mermaid-elk.min.js` 1,609,152 B，SHA256 `a2ac1fae2d6fbe09a7eae4d62b566b0c787ac9b59887523b2e463d670ab38860`；`node scripts/build-mermaid-elk.mjs --check` 独立重建一致。保留默认 Dagre、仅按实际 Mermaid 图块需求内嵌 ELK，无网络 import，无 CSP 放宽。
- [x] `tests/diagram-engines-browser-checks.mjs` 用固定资产真实 Dagre/ELK 核心 CDP 断点，另有实际 module.render start/completed 信号。18 组矩阵：三入口默认/显式 Dagre/显式 ELK/混排，静态打印、缩进 YAML、加载及布局故障；实际引擎互斥，B 仍为 8 节点/11 边/4 无箭头/7 有箭头；同页多图按序并隔离，独立验证旧式 init 指令和 YAML 优先级。
- [x] 加载/计算失败明确报对应图块、请求 ELK、实际未生成图与原因，不静默降级。Web 原消息中心 warning 和底栏，修复输入后恢复；CLI/两版 PDF 导出拒绝不完整成品，后续图仍正常渲染。独立实测故障后延迟 ELK 计算实际完成，12.6s 后不覆盖失败占位或后图。12s Promise 软超时仅能结束异步等待，不能抢占同步 CPU（P2 Worker 硬超时另行验收）。
- [x] `tests/diagram-engine-ui-browser-checks.mjs` 双 Web 真实 UI：外网站请求 0，静态资源预热后整个浏览器断网（包括 localhost）仍能编辑和渲染；延迟旧 ELK 的快速改稿只显示最新输入。实际 B 的 Dagre/ELK 一页 PDF、折线路径与中文目视核对；字体/布局/缩放后分页。P0 综合回归再次通过，preview/pagination/cache 28/28；`npm run validate`、`npm run check:consistency`、全量 Web 491/455/36 既有失败与 main 基线逐项一致。
- [x] 首图测量（同一 B，独立 Chrome 新配置、内嵌页面解析到图准备就绪，不含网络/分页/打印，单次冷启与两次复绘，非统计 SLA）：

| 选择 | P0 HTML / 冷启 | P1 HTML / 冷启 | P1 两次复绘 |
|---|---:|---:|---:|
| 省略 layout（Dagre） | 5,461,726 B / 142.5ms | 5,466,607 B / 143.4ms | 59.8 / 61.0ms |
| 请求 ELK | 5,461,740 B / 152.0ms（实际 Dagre） | 7,612,210 B / 284.9ms（真实 ELK） | 114.9 / 119.8ms |

实际 ELK 包原始 1,609,152 B，默认 B 不嵌入此包；内嵌 HTML 增量含编码及脚本，不等于缓存或传输体积。证据目录同上 `p1-before`、`p1-after`（matrix.json, workbenches.json, benchmark.json, dagre-elk-pdf.jpg, CLI/PDF/截图）、`p1-independent`（directives.json, late.json）。复跑命令：`node tests/diagram-engines-browser-checks.mjs`、`node tests/diagram-engine-ui-browser-checks.mjs`、`node tests/diagram-first-chart-benchmark.mjs`、`node tests/diagram-semantics-browser-checks.mjs`。

模型：GPT-6.2 Sol high（复杂共用渲染实现）、GPT-6.2 Astra high（真实引擎与双 Web 验证）、GPT-6 Astra high（独立审查，33 份许可证 hash、init 优先级和真实迟到超时）。

## P2 · Graphviz DOT（最终验收）

- [x] 基线 P1 `b68d46f`：同一 C 的 `dot` 围栏只是高亮源码，PDF 含 `digraph Family`，没有关系图 SVG。保留原始 PDF、截图与红断言。
- [x] 本地选择 `@hpcc-js/wasm-graphviz@1.32.1`（实际 Graphviz 16.1.2）。对比 Viz 与 HPCC 的真实浏览器中文布局，两者都满足同排约束；HPCC 标签间实际横向分离 13.33 CSSpx，Viz 3.34 CSSpx；不是以截图像素作为唯一依据。固定 package-lock、Apache-2.0 封装与完整原生第三方 NOTICE；`node scripts/build-graphviz.mjs --check` 重建资源 byte-identical。单文件 Worker 839,403 B，SHA256 `296f2854b1d627d503e387a1c35a5f6c649be99eb1a08c25fb29ce399b0ddb51`。普通文档与嵌套示例不加载 Graphviz 执行资源；静态离线预热时缓存资源是另一回事。
- [x] 图形采用 Graphviz dot 布局，复用既有题注、图号、交叉引用、缩放和分页。真实 Web 混排早期发现来源映射漏认 DOT，导致题注被当作普通段落；补齐与 Mermaid 一致的图块、题注、定位逻辑。最终真实 C PDF 目视确认长弧不再穿过“姐弟”“母亲”文字。保留原始边路径、箭头及文本坐标，以同背景安全矢量标签底板避免遮字；只移动已有可选文字，不复制、不改 Graphviz 路由。
- [x] 保护输入：单图源码 32 KiB、输出 SVG 1 MiB、500 个边操作符、24 图块及 14s 文档计算预算；每图独立 Worker 5s 硬终止（包含初始化）。拒绝外部文件、URL 及危险属性；SVG 通过 DOM 白名单重建，移除脚本、事件、foreignObject，内部局部引用改名隔离。真实延迟 Worker 实测超时后被 terminate，下一图实际启用新 Worker 成功，不是伪造超时结果。错误、超时、输入超限均报告失败，不输出貌似正常的不完整 PDF。真实 server 工作台初次失败源于 srcdoc 继承外壳 CSP：基线 `worker-src blob` 被拒，仅允许 Blob 仍不成功，再允许 WebAssembly 编译才成功；仅 server 编辑器 shell 增加 `worker-src 'self' blob:` 与 `wasm-unsafe-eval`，不增加通用 `unsafe-eval`、不放开 `allow-same-origin` 或文档联网。普通文档没有新增 Graphviz Blob/WASM 权限，DOT 文档本身仍 `connect-src 'none'`、仅 `worker-src blob:`。回调策略原样、真实静态外壳未加额外策略。`node --test tests/dot-csp-checks.mjs` 2/2；CDP 三组对照与原生 Web 双端冷启动、静态全断网修复证据均留存。
- [x] 严格同排：C 父母同排、三子女同排、父母在上；同一 SVG 坐标系 y 误差不超过 1，4 有向、3 无向，关系文字、五个中文节点及末尾正文保全；实际 PDF 矢量文字可选。最终真实 C y 为父母约 22，三子女约 136.80；两排内部 y 差小于 1。13 组 DOT 矩阵覆盖 CLI HTML、实际 server/static preview、打印、混排、普通代码与嵌套围栏、失败与恢复；隔离 Chrome 真实 Worker 延迟 5186ms 后 terminate，后图成功。两版真实编辑器首次成功、警告进入消息中心、修正后恢复；静态版预热后含 localhost 的网络全部关闭仍成功，观察到的外部请求 0。
- [x] README、示例导览及 `examples/diagrams.md`：默认 Dagre、显式 ELK 与严格同排 DOT 的用法；已有 DOT 围栏会渲染，展示源码用 text 围栏或外层更长围栏。公开示例实际 CLI PDF 3 页；C 单图 PDF 1 页。
- [x] 共同验收：全量 Web 491/455/36，与 main 基线失败的文件、用例、首错及重数一致；不掩盖 36 既有失败。项目 validate、三端一致性通过。最终 P0 真实 Chrome/CLI/静态 PDF 回归与 P1 18 组引擎矩阵再次通过；真实 ELK 快速编辑时旧结果不覆盖新稿、警告和恢复、全离线通过。来源映射、预览、分页及资源相关定向单测 46/46；新增 CSP 2/2，SVG 安全边界通过。

### P2 资源及首图成本

| 输入 | P1 中 HTML / 冷启 | P2 中 HTML / 冷启 | P2 两次复绘 |
|---|---:|---:|---:|
| 普通文档（DOM-ready） | 693,845 B / 12.8ms | 694,259 B / 12.5ms | 5.8 / 5.8ms |
| C（P1 仅源码 DOM-ready，P2 实际 DOT-ready） | 695,459 B / 13.9ms | 1,830,618 B / 113.4ms | 57.6 / 58.6ms |

单次冷启及两次复绘均使用真实独立 Chrome 配置，测页面头部解析到实际图就绪（普通文档为 DOM-ready）；不含网络、PDF 及后续分页，不是统计 SLA。P1 的 C 未生成图，不能将 13.9ms 与 113.4ms 作为同等任务的性能回归。Graphviz 原始资源 839,403 B，gzip 650,559 B，使用 DOT 的 HTML 增量包括编码及控制逻辑。

### 复验和证据

本轮全部证据存于 MBP16 `~/Workspace/md2pdf-worktrees/diagrams/output/diagram-evidence-20261223/`（Git 忽略的本地验收证据，产品代码、夹具与测试可从 Git 复跑）。

- `p2-before/`：原 C 的 c.png/c.pdf 与红测、baseline.json、dot-benchmark.json。
- `p2-after/`：dot-matrix.json、dot-workbenches.json、dot-benchmark.json、hard-timeout-next.json、full.log、security.log、ui.log、p0-regression/、p1-regression/；C 的 cli-c.pdf、server-download.pdf、static-print-c.pdf、各入口 SVG/PNG；公开示例 cli-public-example.pdf；混排 cli-mixed.pdf/server-preview-mixed.pdf/static-preview-mixed.pdf。
- `p2-after/edge-label-before-after.jpg`：同一 C 修复前后关系线遮字的 PDF 光栅对照；`p2-after/before-fixes/`：中间候选错误；`p2-after/pagination-control/`：P1/P2 等尺寸普通图片对照，末页版权行既有行为。
- `p2-research/`：原生选型、SVG 安全及图形截图，final-independent-review.json、final-security-report.json、final-csp-review.json。
- `p2-final-regression/`：web-main-baseline.tap、web-shell-final.tap、web-comparison.json（36 项失败逐条记录）、consistency-shell.log、validate-shell.log、csp-proof.json、csp-test.log。

复跑：

```sh
cd ~/Workspace/md2pdf-worktrees/diagrams
bash scripts/vendor-mermaid.sh --check
node scripts/build-mermaid-elk.mjs --check
node scripts/build-graphviz.mjs --check
node tests/diagram-semantics-browser-checks.mjs
node tests/diagram-engines-browser-checks.mjs
node tests/diagram-engine-ui-browser-checks.mjs
node tests/dot-diagrams-browser-checks.mjs
node tests/dot-workbenches-browser-checks.mjs
node tests/dot-svg-boundary-checks.mjs
node --test tests/dot-csp-checks.mjs
node tests/dot-first-chart-benchmark.mjs
npm run check:consistency
npm run validate
npm run test:web
```

P2 模型：GPT-6.2 Sol high（实现与修复），GPT-6.2 Astra high（实际页面/PDF、回归与性能），GPT-6 Astra high（独立安全、算法、真实超时及视觉复审）。未调用付费模型或私人稿件。实际覆盖 Chrome，不把结果外推为 Safari/iOS 真机已通过；Graphviz Worker 的系统字体度量不等同文档下载字体。混排实测因项目原有 colophon 产生仅版权行与时间戳的第 4 页：P2 C 图实测高 211.984 CSSpx；P1 与 P2 使用等尺寸普通图片（445.328×212.156 CSSpx，高度相差约 0.172px）作为控制，真实 PDF 都为 4 页并且正文同位置于第 3 页结束，证明这是已有分页边界，不归因于 DOT，不为该任务改共用分页。无正文丢失；这不等于宣称所有文档绝不出现版权独占页。

### 最终四入口验收

| 验收项 | Web 预览 | 静态站 | CLI | PDF |
|---|---|---|---|---|
| A 连线方向和虚实 | 通过，p0-regression/server-workbench.png | 通过，p0-regression/static-preview.png | 通过，p0-regression/cli.pdf | 通过，实际 PDF 与 marker 证据 |
| B 默认、Dagre、ELK | 通过，p1-regression/workbenches.log、引擎矩阵 | 通过，同一矩阵并断网、快速编辑 | 通过，真实核心 CDP、cli-source-*.json | 通过，Dagre/ELK 真实 PDF |
| C 同辈约束及中文 | 通过，server-preview-c.json/png | 通过，static-preview-c.json/png | 通过，cli-source-c.json、cli-c.pdf | 通过，server-download.pdf、static-print-c.pdf、可选中文/目视 |
| 多图、题注、跨页、离线 | 通过，server-preview-mixed.json；第 4 页既有版权独占边界 | 通过，真实完全断网、mixed | 通过，cli-source-mixed.json，CLI 本地资源 | 通过，跨页与题注/引用；既有版权独占页单列 |
| 异常处理与后续图恢复 | 通过，真实底栏/消息中心、server-syntax-next.json | 通过，static-syntax-next.json、恢复及离线出图 | 通过，cli-failure.log 非完整成品拒绝 | 通过，安全终止失败导出，修正后可生成；不产生貌似成功的缺图 PDF |

### 回滚与交付

P0、P1、P2 依次独立提交，每阶段经验证后才进入下一阶段；只推送 `codex/diagrams`，main 仍为 `e0b478f`，不合并、不发版、不部署。需回退时在该任务分支对最终 P2 提交执行 `git revert <P2 提交>`；如还需回退 ELK，再 `git revert b68d46f`；最后如需回退 Mermaid 升级，再 `git revert 3d232f9`，按逆序操作，重新构建、回归并验收。不改写已推送历史。

本机验收：MBP16 `http://localhost:3016/` 服务器版，`http://localhost:3017/` 静态版。打开 `examples/diagrams.md` 或复制 `tests/fixtures/diagrams/{a,b,c,mixed}.md`，查看预览并导出 PDF。AI 3000/3001 保持独立。

## 用户复验追加（2026-12-23）

完整八人十一关系图的实际 Dagre/ELK/DOT 调用、裸 Mermaid 居中修复、非约束边因果实验及双 Web/PDF 验收已单列于 [三引擎完整人物关系图对照与居中验收](diagram-family-comparison-2026-12-23.md)。

## 最终复审 P1–P3

见 [最终复审验收报告](diagram-final-review-2026-12-23.md)、[P1 原始证据](diagram-final-review-p1-2026-12-23.md)、[P2 展示](diagram-final-review-p2-2026-12-23.md)、[用户指南](diagram-engine-guide.md)；原始夹具保留，公开三引擎展示见 `examples/diagrams-showcase.md`。

第三次独立复审合并前四项收尾见 [v1.19.8 增量复审](diagram-release-closeout-2026-12-24.md)：解析诊断已修复，完整基线/候选 TAP 与安全边界原始证据已记录。独立非阻塞改进单列。
