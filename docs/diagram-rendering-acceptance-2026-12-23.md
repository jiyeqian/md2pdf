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
