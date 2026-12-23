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
