# v1.19.8 图表专项合并前收尾验收（2026-12-24）

已有三轮独立审查，第三轮专项功能验收通过（95/100），要求合并前完成四项。用户明确授权 2026-12-24 依次收尾、升版、创建 PR、最新 PR CI 通过后合并 main、打 tag 并验证 npm/GitHub/Docker。AI PR #35 不随图表发布合并。

## 已完成四项

1. **Mermaid 诊断。** `9f514c9`：解析前 layout 未知，真实解析失败提示「源码解析失败，尚未执行布局。」，不误报 Dagre/ELK；ELK 加载/布局、Dagre 布局或渲染失败仍区分（不能证明确切排版阶段时不虚报）。复用已有警告、消息中心、CLI 失败流程，不泄漏源码或栈、不静默回退。mock 单测原版红→候选 5/5；隔离 Chrome 的真实坏源前后测试原版红、修后绿，坏图 `requested=null`，仅后续合法图命中 Dagre、两版均可修复恢复。证据 `release-closeout/diagnostic/`（原始日志/JSON/SHA）。
2. **最新发布候选。** 产品测试提交 `0e73d41e91b58ce9af16c40f4884e2b1c3d28e64`（`package.json` 1.19.8），版本升前亦执行全量 Web。新版 491 项、455 过、36 既有失败（退出1），无新增。`npm run check:consistency`、`npm run validate`、7 项诊断/CSP 单测通过。11 套 Chrome/导出专项均通过（见下）。npm pack dry-run 为 `@jiyeqian/md2pdf@1.19.8`，1623 文件，确认随包本地 Mermaid、ELK、Graphviz 资源和许可。测试使用隔离副本及随机端口；未读取真实私人文稿。
3. **历史与实际基线。** `main@e0b478f6442bed438446c1f2a333068fc6f8ec99` 历史原 TAP 复制到 `baseline/historical-main-web.tap`；同提交独立重跑 `baseline/web.tap`，都 491/455/36，名称、失败文件、首错、重数准确一致。`candidate/web-pre-version.tap` 与 `candidate/web.tap` 分别为修后升版前、1.19.8 产品候选，均和真实当前 main 逐项相同。`compare-web-tap.py`、`baseline/comparison.json`、`candidate/{pre-version-comparison,comparison}.json` 可审计，失败未掩盖。
4. **DOT 安全边界。** `0c17a8d` 新增 `tests/dot-release-security-checks.mjs`，非产品改动。实际 Chrome/Graphviz 16.1.2 预拒合成文件声明及超 32 KiB 输入，坏 DOT 后合法图完成；原 DOM allowlist 验证清理惰性危险标签/属性、外链及保留正常标签；受控 SVG 返回边界 1,048,576 字节通过、+1 字节在 adapter 及 sanitizer 双拒（并非原生生成超大 SVG）。实际 24 张绘制，第25张不启动；独立受控无回复的原生 Worker 5s 单图和 14s 总预算终止，第4张不启动。真实服务器导出错误 422→恢复 200、CLI 1→0，PDF 可提取文字；双工作台警告、修复、静态缓存后全断网恢复，外部/file 请求 0。安全首轮确认与最终产品候选均通过。正式候选首次安全测试用无 .git 的 archive 导致证据脚本无法读取提交号（保留 `dot-release-security-checks-archive-harness-first` 原退出1），改用精确 Git clone 后通过，不是掩盖产品失败。其他 10 套专项正常通过。

## 精确候选运行清单

在隔离版本候选中实跑（进入仓库根目录）。日志 `output/diagram-evidence-20261223/release-closeout/candidate/<test>/run.log`、退出码和相关 PDF/JSON：

```sh
node --test tests/mermaid-diagnostics-checks.mjs tests/dot-csp-checks.mjs
node tests/diagram-semantics-browser-checks.mjs
node tests/diagram-engines-browser-checks.mjs
node tests/diagram-engine-ui-browser-checks.mjs
node tests/mermaid-centering-browser-checks.mjs
node tests/diagram-family-comparison-checks.mjs
node tests/dot-svg-boundary-checks.mjs
node tests/dot-release-security-checks.mjs
node tests/dot-diagrams-browser-checks.mjs
node tests/dot-workbenches-browser-checks.mjs
node tests/diagram-showcase-browser-checks.mjs
node tests/diagram-family-export-checks.mjs
NODE_OPTIONS=--test-reporter=tap npm run test:web
npm run check:consistency
npm run validate
npm pack --dry-run --json
```

真实三端单图 PDF 9/9，三种引擎各一页及 17 个独立标签、3 个「母亲」标签；原 8 人 11 关系 7 箭头完整，展示样例同辈 C/Q/F 居中，下方走廊无同辈跨血缘区域；既有亲子线交叉不冒称全图零交叉。此前完整 P0/P1/P2 与修复前后证据继续复用。当前安全与发布候选测试在 Chrome，不外推 Safari、iOS 或实体打印验证。

## 独立登记（不阻塞本次）

- Markdown 代码围栏与行内代码引用语法保真（`\ref` 被错误处理），独立修复。
- macOS Safari、iPhone/iPad 真机兼容性。
- 图表引擎资产体积与首图性能基线（当前已有单次测量，不作统计 SLA）；图示单例剩余交叉仅在需要时优化源代码。

## 发布及回滚门槛

按项目 `docs/development.md` 核对 PR source、target、预合并双亲、树、PR 专用 CI 成功，再 merge main。不强制合并或推送，不合入 AI PR #35。确认 main 合并树与候选一致、GitHub main 同步；稳定 tag `v1.19.8` 只指向这一 main 提交，验证三个发布流水线（npm/GitHub 标签、Docker 多架构）及实际外部制品。若发现问题，main 走普通回退 PR，发新补丁版本；不可覆盖/强推已发布 tag 或撤销已发布 npm 版本。原工作树和证据先保留，防止丢失审查材料。MBP16 3016/3017 是本机验收，非发布站点。

模型分工：GPT-6.1 Terra low（诊断），GPT-6.2 Astra high（安全边界），主协调（候选专项、基线、发布 CI 与制品）。
