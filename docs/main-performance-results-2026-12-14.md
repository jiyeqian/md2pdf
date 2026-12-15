# main 性能优化 01–11：实施与验收记录

- 分支：`codex/main-performance`，从 MBP16 最新 CNB `main` 的 `b671620` 建立。未合并、发版、上线，不占用 AI 的 3000/3001。
- 短文档热编辑：MBP16 arm64、Chrome 158.0.8127.108、Node v26.13.1，固定 1440×1000，正常 CPU，无外链；每端基线与候选各 30 次，Chrome CDP 触发编辑等到当前修订完整预览。服务器 P95 618.4→316.6 ms（−48.8%）；静态 P95 618.2→300.9 ms（−51.3%）。下一帧 P95 服务器 18.7→18.7 ms、静态 18.3→17.5 ms。该数值为综合改动，不是每个子项的独立收益，也不是公网测试。
- 约 49k 字样稿，热编辑每端各 5 次：服务器预览中位 1202.7→933.1 ms；静态 1199.1→916.6 ms。静态候选偶有 50–56 ms 长任务，未证明来源是可搬到 Worker 的阶段；样本小，不把 P95 或单次启动值作为结论。

| 编号 | 状态 | 核查结果 |
|---|---|---|
| PERF-01 | 已实现 | 显式入口发起立即预览，普通短文本 220ms 合并，长文档采用较长间隔。当前修订取消、粘贴与组词门控。实际操作系统输入法未手工验证。 |
| PERF-02 | 已实现 | 真实浏览器阻塞策略响应的对照中，IndexedDB 已能同时启动，用户先输的文字未被覆盖；不以单次 app-ready 宣称冷启动提升。 |
| PERF-03 | 已实现 | 652,506 字合成草稿，5×20 次同步修改：每轮带正文的比较序列化 20→0；同步防丢稿镜像仍 20 次。每轮总耗时中位约 1505.5→1381.3 ms（−8.3%，合成压力，不是正常单字耗时）。编辑时合并全文分析，显式补全使用当前内容。 |
| PERF-04 | 已实现 | 隐藏期间两次改稿没有 HTML 预览请求，显示只渲染最后一版。保留所属窗口可见性和显式导出。 |
| PERF-05 | 已实现 | 独立 Chrome 8 次短稿组件样本：分页结束到就绪通知 P95 88.3→3.0 ms。100 ms 轮询为兼容兜底；不改提示文案。 |
| PERF-06 | 已实现 | 6 张模拟图片（各 100 ms），5 轮中位 613.1→204.5 ms（−66.6%），最大 3 个并行；顺序预算、取消和缓存不变。实际 Chrome 双端和 CLI 验证，网络响应受控。 |
| PERF-07 | 已实现 | Chrome 服务器/静态缓存更新：CSS 单变，4 MiB 大资源需重下 0 B；破坏一份，正确补下 2 MiB。两端模拟错 hash、断线、旧页继续运行、离线重开全部通过。文档及 Worker 保留重新请求以更新 CSP。 |
| PERF-08 | 已实现 | 含公式和 Mermaid 的 7.17 MB HTML：静态 JSON 往返中位 20.6→不足 0.1 ms，来源映射提取 17.6→0.2 ms（12 次组件测量）。按需准备服务端资源，普通/论文/GB/JJF 的预览与打印 HTML 对照一致。 |
| PERF-09 | 未实施，测量后暂缓 | 先不引入 Worker。大文档虽有长任务，尚未证实是可脱离 DOM 的 Markdown／HTML 构建，而不是分页／字体；先拿到具备阶段归因的长任务分析再决定。 |
| PERF-10 | 未实施，测量后暂缓 | 冷启动跟踪中 OneDrive 4 个请求共约 69 KB（解码后）仍承担打开已有云稿、云图预览和导出；直接按首次打开面板懒加载会退化。模板目录已按需加载；DOI 约 36 KB，未证实关键路径收益。 |
| PERF-11 | 已实现 | 摘要表同事务迁移/更新/删除，列表仅取摘要。1000 份合成草稿不再把约 20 MB 正文读进列表，摘要约 79.8 KB；Chrome 双端完整草稿回归通过。IndexedDB v2 升级后旧标签页需刷新，不要在旧版本继续提交草稿。 |
| PERF-12 | 未实施 | 按指令跳过。 |

## 验收入口和复跑

- MBP16 性能候选：服务器 `http://localhost:3014/`、静态 `http://localhost:3015/`。新页面打开即可；已开时刷新。录入短稿，连续输入并停下，预览应更快；全屏写作多改几次，回预览仅显示最后一版。尝试搜索并打开旧草稿；有旧版测试标签页时先刷新该标签页再编辑。
- 基线 3012/3013 来自 `b671620` 的干净归档，不是生产；只能与本机候选比较。命令：`node tests/perf-edit-latency.mjs http://127.0.0.1:3012/ http://127.0.0.1:3013/ http://127.0.0.1:3014/ http://127.0.0.1:3015/`。
- 实际校验：`npm run validate`、`npm run check:consistency`、`node tests/performance-pdf-smoke.mjs`、调度/静态预览/本地草稿/外链图/离线增量/预览复制各项专项浏览器与 CLI 回归。全部为本机，不代表生产部署验证。

## 复审 M1–M3：草稿身份与预览调度

起点 `ca5814d`，修复 `1df5b09`。仍使用 `codex/main-performance`，不修改 main 或 AI 工作树。没有变更工具栏、菜单和导出入口。

| 编号 | 修复与证据 |
|---|---|
| M1 · P0-01 | 在基线真实 Chromium 会话中，挂起策略、抢先输入 B 后，原 A 用同一 ID 被写成 B、版本 1→2，甚至保留旧文件名。现把「读到的恢复候选」与「已应用、可回写的活动草稿」分开：先编辑则使用独立会话镜像和新 ID；初始化间隙的后台/广播不会读写未应用的 A。两端核对正文、ID、文件名、模板、选项和版本，覆盖策略先/后返回、主动清空、重开列表和刷新；连续启动期间重开先看到 B，再写入保存在 B 的内容。独立复核的真实双标签页中，另一页对 A 的新修改完整保留，B 另存。测试使用合成草稿和隔离 Chromium profile。 |
| M2 · P1-02 | CodeMirror 事务标识文本粘贴、拖放或插图；文件读完并真正插入才启动快预览。受控单轮浏览器样本按「写入编辑器→排版任务启动」计，不是完整排版：服务器短/长粘贴 41.7/41.1 ms、静态 42.9/40.6 ms；插图写入后 41.5/42.5 ms（选图事件到写入 3.2/3.9 ms）。普通输入约 220 ms、超过 50,000 字符约 420 ms。真实浏览器 CDP 中文组词（包含 Chromium EditContext 路径）期间零排版、提交后仅一次；不是人工操作 macOS 输入法。粘贴后马上输入、图片取消及撤销不会沿用上次快速标识。 |
| M3 · P1-03 | 请求在图片等待、HTML 返回、提交 iframe 前均核对可见性和当前修订；已加载 iframe 的迟到消息在可见前不显示成功或失败。推迟服务器响应（成功与失败）、静态渲染资产以及两版图片准备，全屏写作或不可见时 0 次 `srcdoc` 写入，返回后只写最新稿 1 次。真实 M/P 控件反复切换，独立复核在分页中确认 Mermaid SVG、公式 SVG、图片各一个；服务器版单独复核主窗口模拟后台而独立预览仍可更新。 |

复跑：`node tests/perf-preview-scheduling-browser-checks.mjs`（默认服务器及静态，可用 `--server` / `--static` 分跑）、`npm run test:local-drafts`、`node tests/editor-images-browser-checks.mjs`、`npm run test:static-preview-browser`。原独立窗口总套件的 `/阻止/` 断言在基线和本次均与实际文案「无法打开独立窗口。」不符，不能宣称总套件通过；独立窗口可见时渲染是分开执行的浏览器用例。手动复验建议只用测试草稿：在服务器或静态验收页粘贴文字和插图，随后全屏写作连续改三次再返回，确认反映最后一版且无重复预览提示；不要用真实草稿重现数据库竞争。

## 复审 M4：精确长度与启动/恢复复测

对照为复审前 `ca5814d` 与修复 `1df5b09`，不是第一轮优化前的 main；两者在 MBP16、Chrome 158.0.8127.108、Node 26.13.1、1440×1000、同源本地服务、无外网依赖下依次测量。普通输入从 CodeMirror 写入到本次修订完整预览；下一帧只是界面响应性，不代替排版完成。

| 短稿热编辑，每端每版 30 轮 | 服务器：复审前 → 修复后 | 静态：复审前 → 修复后 |
|---|---:|---:|
| 完整预览中位数 | 283.3 → 283.4 ms | 283.2 → 283.2 ms |
| 完整预览 P95（目标 ≤350 ms） | 300.0 → 300.0 ms | 285.0 → 284.8 ms |
| 下一帧 P95（目标 ≤50 ms） | 18.6 → 18.4 ms | 18.5 → 18.2 ms |

| 每端每版 5 轮；完整预览中位数（范围） | 服务器：复审前 → 修复后 | 静态：复审前 → 修复后 | 两版真实调度定时 |
|---|---:|---:|---:|
| 原约 49k 长样本 | 916.4（882.8–933.2）→ 900.0（881.8–934.9）ms | 883.3（866.8–900.0）→ 867.8（865.5–884.8）ms | 220 ms |
| 49,999 | 1065.7（1049.6–1081.7）→ 1065.9（1050.2–1068.3）ms | 1050.7（1015.0–1084.4）→ 1050.6（1017.5–1066.6）ms | 220 ms |
| 50,000 | 1082.4（1050.0–1085.0）→ 1064.9（1033.2–1083.8）ms | 1066.6（1032.1–1068.4）→ 1015.7（1014.8–1052.0）ms | 220 ms |
| 50,001 | 1299.9（1250.2–1301.6）→ 1234.5（1233.3–1266.6）ms | 1249.4（1233.2–1266.3）→ 1234.1（1216.6–1250.0）ms | 420 ms |
| 100,000 | 2065.5（2048.9–2084.0）→ 2050.4（2049.9–2082.6）ms | 2032.6（2016.7–2049.2）→ 2015.2（1999.4–2050.3）ms | 420 ms |
| 300,000 | 两版无完整排版时间 | 两版无完整排版时间 | 420 ms（只测调度，各 5 轮） |

长样本不报 P95。100k 静态版观测到 9 次顶层长任务，最长 118→117 ms；服务器顶层未收集到长任务，不代表 iframe 没有耗时。300k 完整渲染在旧版和新版均被既有 200,000 字符限制拒绝（服务器实测 HTTP 413）；本次不放宽限制，不能作为超长稿排版通过。

冷启动、缓存恢复、连续输入和 32×32 PNG 插入是诊断样本，每端每版 1 次，不能推断总体提速。缓存恢复至可编辑（真实编辑器就绪事件）服务器 78.7→42.4 ms、静态 51.8→60.5 ms，均低于 500 ms；至首个完整预览分别 163.6→116.4 ms 和 170.1→203.3 ms。PNG 写入后到完整预览观察值 280.3→111.5 ms 和 279.5→94.7 ms；插入后立刻打字走普通输入调度，约 282→295 ms、281→297 ms。

复跑：`node tests/perf-edit-latency.mjs <复审前服务器 URL> <复审前静态 URL> <修复后服务器 URL> <修复后静态 URL>`；长样本设 `MD2PDF_PERF_FIXTURE=long MD2PDF_PERF_ROUNDS=5`，精确边界改设 `MD2PDF_PERF_TARGET_CHARS=50001 MD2PDF_PERF_ROUNDS=5`；300k 再加 `MD2PDF_PERF_SCHEDULE_ONLY=1`。启动/恢复/连续输入/图片使用 `MD2PDF_PERF_SCENARIOS=1 MD2PDF_PERF_ROUNDS=1`。校验补充：两版浏览器定向测试、CLI/两版的一致性校验、真实服务器 PDF（通用、论文、Skill、GB）及 CLI 论文 PDF 通过；全量 `test:web` 的 41 个失败和复审前完全相同。未进行实体 macOS 输入法人工复验、300k 排版验收或 I 组集成。

## 二次复审 M5/M6（2026-12-14）

- **M5 · `0e755fc`。** 隔离的 `04fa70e` 在 Chromium 中文组词期间启动放行，两端各提前写入一次预览；提交「中」后又写一次。共用调度和实际执行现在都检查组词状态，并中止组词开始时仍在进行的旧渲染。真实 Chrome CDP 重跑服务器阻塞策略请求、静态阻塞 IndexedDB；提交、取消和隐藏／恢复时，持续组词 750ms 均零调度、零预览请求、零 iframe 写入，提交或恢复后只显示最终文字，旧稿 ID、版本与内容均不变。单独验证取消后不显示拼音，空稿可无需预览；覆盖独立窗口、迟到响应及草稿竞争。实际浏览器 CDP，不是人工操作 macOS 输入法。
- **M5 调度及性能复跑。** 六种操作实际测量（服务器／静态）：短粘贴 40.2/41.5 ms、长粘贴 40.8/40.6 ms、插图 41.1/41.2 ms、普通输入 220.7/221.0 ms、长稿普通输入 420.4/421.1 ms；所列为调度时间，不是完整排版。在 MBP16 arm64、Chrome 158.0.8127.108、Node 26.13.1、1440×1000，两版各 30 轮短稿热编辑，完整预览 P95 为 283.7/283.8 ms（中位均 283.3 ms），下一帧 P95 为 17.4/16.9 ms。符合 350/50 ms 目标，不用单次对照声称总体再提速。
- **M6 · `66fa424`。** 补全测试 iframe 的属主、可见性和矩形，仅改测试模拟；旧源码模式断言换成实际事件回调行为。真实浏览器双端同样验证连续滑块输入 120/120 ms、有待办松手立即执行、无待办不重排、普通选项立即执行。保留双向同步、默认值和弹层互斥检查。

| `npm run test:web` / Node 26.13.1 | 通过 | 失败 | 对 `main@b671620` |
|---|---:|---:|---|
| `b671620` | 455 | 36 | 对照 |
| `ca5814d` | 450 | 41 | 5 新失败，4 个旧失败的首个错误改变 |
| `04fa70e` | 450 | 41 | 同上；与 `ca5814d` 仅缺失模拟属主的异常位置移动 |
| `66fa424` 对照树 | 455 | 36 | 按测试文件、完整用例名和首个错误核对，无新增、消失或变更 |

恢复通过的五项：配置错误详情、点击错误行号、配置无效时下载拦截、保留未经改写的原始 frontmatter，以及选项防抖过期源码断言。另四项恢复到与 main 一致的原业务断言：保留旧预览（相等断言）、首次配置无效（状态文案断言）、乱序响应（请求尚未发起）与修正后恢复（配置错误未清除）。没有掩蔽或跳过这些历史失败，命令仍非零退出。

复跑：`node tests/perf-preview-scheduling-browser-checks.mjs`、`npm run test:local-drafts`、`node --test tests/web-config-errors-checks.mjs tests/editor-layout-checks.mjs`、`npm run test:web`、`MD2PDF_PERF_ROUNDS=30 node tests/perf-edit-latency.mjs http://localhost:3014/ http://localhost:3015/`。三份基线用 `git archive <提交>` 解到独立临时目录，在同一 Node 版本运行 `npm run test:web` 后对照末尾失败报告；不要切回任务工作区。共同校验、三端一致性、服务器真实 PDF 冒烟（通用/论文/Skill/GB 3/2/2/20 页）及 CLI 论文 2 页已通过。不包含 I 组。

### 与 main 相同的 36 个既有失败

按测试文件及完整用例名列出；括号为首个错误（过长则节选）。

**`tests/doi-integration-checks.mjs`**

- article retains DOI in GB bibliography and both reference directions（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /DOI: 10\.1234\/test/. Input:`）
- inproceedings retains DOI in GB bibliography and both reference directions（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /DOI: 10\.1234\/test/. Input:`）
- book retains DOI in GB bibliography and both reference directions（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /DOI: 10\.1234\/test/. Input:`）
- generated BibTeX punctuation and organization names survive GB formatting（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /Research Group/. Input:`）

**`tests/editor-content-sync-checks.mjs`**

- content bridge rejects stale, unready, invalid and out-of-range positions（`evalmachine.<anonymous>:13`）
- restored preview selection does not echo as new user navigation（`evalmachine.<anonymous>:39`）

**`tests/editor-layout-checks.mjs`**

- 底栏隐私与版本分栏，备份提示和更新状态共用中央位置（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /class="app-bottom-center"><div id="app-resource-status"[^>]*><\/div><p class…`）
- 空白会话草稿不阻止默认示例载入；模板库以预览卡片呈现（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /\.example-card-copy\{height:96px/. Input:`）
- 行为：双全屏互斥、再次点击退出、Esc 退出（vm 执行真实逻辑）（`editor-workspace.js:1516`）
- 行为：工具栏生成分组 SVG 图标按钮；同步定位是图标开关；折叠按钮调用 toggleFold（vm 执行）（`editor-workspace.js:1516`）
- 行为：基础格式面板的命令插入、快捷键与焦点（vm 执行，非正则）（`editor-workspace.js:1516`）
- 行为：基础格式面板的关闭路径（菜单内点击 / 外部点击 / 窗口失焦）（`editor-workspace.js:1516`）
- 标题栏保留下载与全屏，打开与模板位于工具条最前（`evalmachine.<anonymous>:1516`）
- privacy 下载保存与标题栏 Markdown 下载使用同一个动作（`editor-workspace.js:1516`）
- 预览排版工具条：位于预览标题之后，排版项按图标逐个换行（`AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:`）
- M/P 交换面板并在全屏间切换，退出恢复布局、宽度及编辑实例（`evalmachine.<anonymous>:1516`）
- 交换后分隔条的拖动及键盘方向与实际位置一致（`evalmachine.<anonymous>:1516`）
- 面板共享网格覆盖左右边缘，缩放轨道占两侧按钮间空白的三成（`evalmachine.<anonymous>:1516`）
- preview and editor open buttons use the same picker and draft menu without leaving fullscreen（`evalmachine.<anonymous>:1516`）
- 标题栏根据实际可见动作数预留网格列，缩放不侵入四按钮区域（`AssertionError [ERR_ASSERTION]: 缩放须与右侧按钮保留间距`）

**`tests/editor-zoom-checks.mjs`**

- 行为：两侧各注入一个滑块，默认 100 为真中点（`editor-workspace.js:1516`）
- 行为：Markdown 缩放在上下界夹取、随比例改字号，且不影响预览（`editor-workspace.js:1516`）
- 行为：预览缩放独立下发消息、按 step 吸附并夹取（`editor-workspace.js:1516`）
- 行为：预览 ready 后按来源校验并重发当前缩放（`editor-workspace.js:1516`）
- 行为：无 .cm-editor 时回退到 textarea 字号（`editor-workspace.js:1516`）
- 行为：mdEditor 无 requestMeasure 时退回厂商 EditorView.findFromDOM（`editor-workspace.js:1516`）
- 鼠标离开滑块后数值不受焦点滞留影响，键盘操作仍可显示数值（`evalmachine.<anonymous>:1516`）
- 实际预览比例回写控件，保留用户期望且拒绝伪造和无效消息（`evalmachine.<anonymous>:1516`）
- 行为：预览缩放经工作区 transport 转发，未启用 transport 时保持原生消息回退（`editor-workspace.js:1516`）

**`tests/preview-flow-checks.mjs`**

- mode messages validate parent, revision and enum; duplicate messages do not restore scroll（`TypeError [Error]: scope?.getBoundingClientRect is not a function`）
- flow fit adapts continuous source width at the requested text scale（`TypeError [Error]: scope?.getBoundingClientRect is not a function`）

**`tests/server-checks.mjs`**

- image budget counts only strictly-valid embedded Markdown image tokens（`AssertionError [ERR_ASSERTION]: ![x](data:image/svg+xml;base64,AAAA)`）

**`tests/web-config-errors-checks.mjs`**

- 配置无效：保留上次成功预览（不重置 iframe），状态标注，导出按钮禁用（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`）
- 首次出错无旧预览：仍可读错误，状态明确配置无效（`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /配置无效/. Input:`）
- 乱序响应：陈旧失败不得覆盖新成功（revision 守卫）（`AssertionError [ERR_ASSERTION]: render 请求应已发起`）
- 修正后自动恢复：成功渲染清除错误并恢复导出（`AssertionError [ERR_ASSERTION]: 配置错误应自动清除`）


## 三次复审 M7：未确认组词不得覆盖草稿（2026-12-15，北京时间）

基线 `9ea6346`，修复 `d2721ba`；只改 `codex/main-performance`，不触碰 `main`、AI 或 I 组。

- **修复前。** 服务器和静态版 Chrome CDP 均复现：已恢复的 `# Saved A` 全选后输入未确认的 `zhong`，等待 750 ms，IndexedDB 正文、镜像和摘要均被改写，草稿版本从 1 变 2，刷新后恢复拼音。
- **修复后。** 两版经 10 类 Chrome 回归确认：持有组词时，自动保存、会话与启动镜像、主动/后台保存统一使用最后已确认的正文；已输入但未落库的编辑仍能保留。全选、局部与空稿取消，末次输入先后顺序，切稿及跨标签页均复查，选定「中」后只更新一次草稿及预览。独立复核额外测试默认 EditContext 与停用后的 DOM 输入，覆盖晚到默认示例、等待恢复期间切稿、冲突不覆盖远端及取消后撤销。未确认组词测试用隔离 Chrome、合成草稿和 CDP，不是实体 macOS IME；零间隔确认并刷新未能可靠验证，不计入通过。
- **M5/M6 回归。** 启动期间零预览调度、请求与写入，确认后只预览最终内容。粘贴、插图实测 40.2–42.4 ms 启动排版；普通/长稿仍走 220/420 ms。两版本地草稿专项通过。相同 Node 环境 `test:web` 在 `b671620`、`9ea6346` 与本轮分别都是 455 过／36 败；对照文件、名称及首个错误，36 败完全相同，退出码仍为 1。未把既有失败标为通过。
- **共同校验。** `validate`、`check:consistency`、`test:pdf-smoke` 与 CLI 论文导出通过。实际服务器导出通用/论文/Skill/GB 为 3/2/2/20 页，CLI 论文 2 页。

短稿热编辑各 30 轮，MBP16 arm64，Chrome 158.0.8127.108、Node 26.13.1。不同批次的机器负载会变化，本轮结果不用于计算跨批提速。

| 指标 | 服务器 | 静态 | 上限 |
|---|---:|---:|---:|
| 完整预览 P95 | 301.5 ms | 300.1 ms | 350 ms |
| 下一帧 P95 | 18.3 ms | 17.3 ms | 50 ms |

**复跑（MBP16）**：在本工作树执行 `node tests/perf-preview-scheduling-browser-checks.mjs` 与 `npm run test:local-drafts`，使用隔离浏览器，不读取个人草稿。验收服务 localhost:3014／3015 已更新，刷新即可。如果复测延迟，依次执行 `MD2PDF_PERF_ROUNDS=30 node tests/perf-edit-latency.mjs http://localhost:3014/ http://localhost:3015/`。跨分支同步后需另验 AI 临时草稿，不在本轮范围。

## 四次复审 M8：跨标签页删除保留待保存编辑（2026-12-15，北京时间）

基线 `d756bc2`，修复 `5f105b1`。仅 `codex/main-performance`，不改 `main`、AI 或 I 组。

- **修复前后。** 用任务单附录脚本在隔离 Chrome 重放：两版原先都是 `# Conflict Azhong` → `# Conflict A中` → 空白，正文和镜像丢失；修复后停在 `# Conflict A中`，编辑器与镜像一致，原 ID 仍被删除，另一页仍是 `# Other`。
- **恢复条件。** 先收到删除通知、先遇到写入版本冲突、刷新才读到旧 ID 缺失，都以已确认且未保存的内容为准。恢复副本使用新 ID，保留元数据和摘要，不抢另一页的活动稿；再次编辑、重复通知、连续刷新不生成同内容副本。干净旧稿、取消空组词及本页主动删除不触发恢复。普通版本冲突仍不覆盖另一页。
- **存储故障。** 写入失败不清编辑器或可恢复的会话镜像，提示先下载 Markdown。读失败不当作记录删除，也不把干净稿标脏。先在镜像记录恢复 ID，已写入但未完成镜像更新时可复用同内容副本；不同的待保留正文不会相互覆盖。启动期间新输入的独立草稿与旧稿镜像都保留。
- **回归。** 两版各 5 项 M8 实际双标签页测试、原 M7 与 M5 通过；本地草稿专项新增写失败、重试、重复通知与两次连续刷新的断言，两版通过。独立复核每版 27 项状态断言（不是 54 个独立用例），覆盖数据库读写事务中止、确认清空、重复删除、迟到写入完成、失败时继续编辑及启动镜像并存。
- **共同校验。** `validate`、`check:consistency`、`test:pdf-smoke`、CLI 论文导出通过。实际服务器导出通用/论文/Skill/GB 为 3/2/2/20 页，CLI 论文 2 页。`test:web` 三份快照 `b671620`、`d756bc2`、本轮均 455 过、36 败，退出码 1；失败文件、用例名与首个错误逐项相同。

短稿热编辑各 30 轮，MBP16 arm64，Chrome 159.0.8154.59、Node 26.13.1。浏览器已升版，不用此数据计算相对历史提速。

| 指标 | 服务器 | 静态 | 目标 |
|---|---:|---:|---:|
| 完整预览 P95 | 311.8 ms | 300.6 ms | < 350 ms |
| 下一帧 P95 | 17.5 ms | 17.8 ms | ≤ 50 ms |

**复跑（MBP16）**：服务器 localhost:3014、静态 localhost:3015。在性能工作树执行 `node tests/perf-preview-scheduling-browser-checks.mjs --m8-only` 复核五场景，去掉参数同时复跑 M7/M5；`npm run test:local-drafts` 复跑草稿专项。使用隔离 Chrome、合成稿及 CDP，未操作个人草稿，未使用实体 macOS 输入法、手机或部署环境。第三方可直接复用任务单附录。跨分支仍需另行授权及验收。

## 五次复审 M9/M10：降级文档身份与恢复测试（2026-12-15，北京时间）

基线 `5b156ce`。只处理 `codex/main-performance`，不改 `main`、AI 或 I 组。

- **M9 产品修复（`26f7eb0`）。** 两版用第五次任务单附录复现：首次读取草稿的 IndexedDB 事务失败，恢复 A 的会话镜像后新建空白，原 A 由 `# Saved A`（v2）变为空串（v3）。修复后原 A 正文、ID、v2、文件名均不变，当前仍是空白，不生成空草稿。继续编辑 A 则保留其 ID 并正常更新。新建、打开本地文件以及模板创建/启动交接共享降级的身份隔离；A 的已确认待保存正文和选项留在原槽，B 单独恢复、持有自己的文件名、模板和内容。B 的恢复不夺取另一页的活动稿。不保存尚未结束的组词；若无法保留当前稿与新稿，拒绝切换并提示下载。
- **M9 配额边界。** 独立复核发现预检可写原 A，但更长的 B 在接续时写不下，旧候选正常刷新会出现两个 B。现在以实际镜像写入成功作为首次落库前提；写入被拒时仍用原 B 槽保留新确认编辑并提示，恢复配额后不重复建稿。跨页冲突时，先预约 A 副本 ID，再允许写入，避免旧会话镜像导致重复。两槽均拒绝写入时仍可在编辑器下载，强制刷新只恢复最后成功保存的版本，不保证未写入数据。
- **M9 回归。** 仓库新增隔离 Chrome 用例，两种部署各 13 项，包括空白、普通/待保存编辑、B 本地文件、运行中及启动模板、连续两次启动失败、会话拒写、实际 CDP 组词和长 B 配额。逐项核对正文、ID、版本、摘要以及再次刷新。独立复核另使用真实填满会话配额至约余 4 KiB 与 5 万字符稿，并测试远端更新/删除、快速刷新、恢复预约写失败和全局活动稿隔离。测试不使用用户稿件。
- **M10 测试修复（`8a3eb25`、`d300f8e`）。** 同一可控写入闸门下，旧写法在两版都会在写完成前返回。新写法等待恢复写入完成、两次已标记的广播实际投递到应用接收方、再用同一串行队列 flush；原 ID、摘要、活动稿和两次重载断言保留。整合预跑还观察到早期静态菜单的一次旧竞态，与本轮原 M10 断言位置不同；现在同时等待目标 ID 和旧菜单关闭再重开，不以固定睡眠或重试代替。
- **共同校验。** `validate`、`check:consistency`、`test:pdf-smoke` 与 CLI 论文导出。服务器实际导出通用/论文/Skill/GB 为 3/2/2/20 页，CLI 论文 2 页。`test:web` 对照 `b671620`、`5b156ce` 与本轮均 455 过、36 败，退出码 1；文件、用例名和真实首个错误一致。部分 VM 堆栈仅因编辑器文件新增一行而改变行号。

最终整合：M9 两版 26/26，原 M5/M7 与两版 M8 五项通过；本地草稿完整专项连续五轮，两版合计 10/10。修复前的 M10 可控写入对照在两版均按预期退出 1。

短稿热编辑各 30 轮，MBP16 arm64、Google Chrome 159.0.8154.59、Node v26.13.1。使用两个临时本机入口运行同一待验源码，与其他浏览器测试分开。

| 指标 | 服务器 | 静态 | 目标 |
|---|---:|---:|---:|
| 完整预览 P95 | 316.5 ms | 300.2 ms | < 350 ms |
| 下一帧 P95 | 17.7 ms | 17.2 ms | ≤ 50 ms |

**复跑（MBP16）**：性能工作树，服务器 localhost:3014、静态 localhost:3015，刷新即可。执行 `node tests/local-drafts-fallback-browser-checks.mjs`、`npm run test:local-drafts` 及 `node tests/perf-preview-scheduling-browser-checks.mjs`。未使用实体输入法、手机、线上部署或真实稿件，未重测 AI。


## 六次复审 M11：配额临界时保持草稿身份（2026-12-15，北京时间）

基线 `370920e`；仅处理 `codex/main-performance`。M10 保持关闭；不涉及 `main`、AI、I 组、合并请求或发布。

- **修复。** 首次落库前先在会话镜像持久化 B 的 ID；空间不足以写入身份时，不假称已保存，也不建 B，保留能写入的已确认正文并提示下载。数据库在同一事务记录草稿、摘要、首次保存身份和已提交快照标记。重新打开时按 ID 和快照标记取已提交版本，不用内容跨 ID 去重。未入库的后续编辑只有能证明接续同一次首次保存时才更新原稿，否则按独立草稿保留；已删除的旧 ID 不复活。回执只在涉及降级恢复的草稿上写入，不含正文；删除后保留，保护仍持有旧镜像的标签页。不改变 IndexedDB schema。
- **附件附录原样对照。** 两版基线均为 2 份 B，当前 ID 改变、编辑器没有 `XYZ`，另一个 ID 的库中仍有最新正文；最终两版均为 1 份 B，原 ID 保持，编辑器及数据库均含 `XYZ`，释放限制后仍不重复。以下是新入库的等效可控拒写回归（含 A 和 Other）：

| 入口 | 基线保持限制刷新 | 最终保持限制刷新 | 最终解除限制后刷新 |
|---|---|---|---|
| 服务器 | 4 条，B `a3978830` v2 → 旧副本 `26f41e71` v1（289 B） | 3 条，B `384263e2` v2（292 B，含 `XYZ`） | 同 ID、正文和摘要 |
| 静态 | 4 条，B `6ddfc328` v2 → 旧副本 `db0c39a7` v1（289 B） | 3 条，B `6e0db1b8` v2（292 B，含 `XYZ`） | 同 ID、正文和摘要 |

这些 ID 来自独立合成会话，只用于复核。B 文件名 `B.md`、摘要标题 `Independent draft B`；摘要 ID、版本、字节数和保存时间与草稿一致。A 的原 ID、正文、文件名、版本与摘要及 Other 的活动状态均未改动。实际 Chrome 原生配额极紧（样本约余 16 字符）时，受限刷新仍只有 A/Other 两条，编辑器保有 `XYZ` 并提示尚未落库；释放空间后只写一份 B。约余 120 字符时可直接写入，连续刷新保持原 B v2。空间连正文也写不下时，不保证强制刷新后保有未写入内容，应先下载。

- **新增及回归。** M11 两版各 14 项，覆盖首存／追加、模拟拒写、原生配额、第一次事务中途刷新、已删草稿不复活，以及真实同源双标签同时编辑（原 ID 保留 `XYZ`，冲突副本保留 `ALT`，两轮刷新后同 ID）。独立复核另跑两版 28 项，包含合法首次编辑重放、独立首写争用、远端修改／删除及晚到保存；全部通过。M9 26/26、M5/M7/M8 及 M10 草稿专项连续三轮通过。未使用个人草稿、实体输入法、手机或生产部署。
- **共同检查。** `validate`、`check:consistency`、`test:pdf-smoke` 和 CLI 论文导出通过。服务器实际导出通用／论文／Skill／GB 为 3／2／2／20 页，CLI 论文为 2 页。全量 `test:web` 三份快照 `main@b671620`、基线 `370920e`、最终候选均为 455 过／36 败，退出码 1；逐项核对用例文件、名称和首个错误，无新增失败。

MBP16 arm64、Chrome 159.0.8154.59、Node v26.13.1。每个入口同机测 30 次短稿热编辑；单位 ms。此为本机测量，不代表公网延迟。

| 指标 | 基线服务器／静态 | 本轮服务器／静态 | 目标 |
|---|---:|---:|---:|
| 完整预览 P95 | 316.7／301.7 | 316.6／301.3 | < 350 |
| 下一帧 P95 | 17.7／18.7 | 18.5／17.8 | ≤ 50 |

**独立复跑（MBP16）**：在性能工作树运行 `node tests/local-drafts-fallback-browser-checks.mjs --identity-only`，自动启动两版和隔离 Chrome，核对每版 14 项。去掉参数复跑 M9；运行 `npm run test:local-drafts` 与 `node tests/perf-preview-scheduling-browser-checks.mjs` 复核前几轮。短稿测量：`MD2PDF_PERF_ROUNDS=30 node tests/perf-edit-latency.mjs http://localhost:3014/ http://localhost:3015/`。MBP16 验收服务为 3014／3015，确认入口提交号与 CNB 任务分支相同后刷新，无需重启。

**模型分工**：GPT-6.1 Terra（low）完成首轮产品修复；GPT-6.2 Astra（high）负责双版专项与复现；GPT-6.3 Astra（high）独立复核；主会话整合快照标记和首写来源检查，负责验收、提交与端口验证。

## 七次复审 M12：删除恢复沿用预留副本（2026-12-15，北京时间）

基线 `59c5ece`。只改 `codex/main-performance` 的草稿恢复与相应浏览器测试；不改 main、AI，不执行 I 组。

- **原因和处理。** 跨页删除后，原运行中路径虽预留副本 R，却未在同一事务记录对应快照；重启可能从旧 B 的镜像另建副本。现在把待恢复稿标为独立的 R，运行中重试和启动读取采用同一套身份／回执规则。提交前刷新复用预留 ID；提交后打开 R 最新版本；远端 R 已被修改时，不覆盖远端，互不相同的未提交编辑另存。被删旧 ID 不复活；身份写不进去则拒绝建稿并提示下载。
- **附录复跑。** 基线原样，两版只有 normal 对照通过。最终仅适配一条内部镜像断言（镜像由旧 B 身份改为独立 R）；拒写、强制刷新、正文、ID、列表数、A 和全局活动稿断言全部保留。正常、首次回写拒绝及拒绝时再追加 `END`，两次刷新均只有一份 R（共三条草稿、三条摘要）。

| 入口 | 场景 | 基线 R → 刷新选中 | 最终 R → 刷新选中 |
|---|---|---|---|
| 服务器 | 首次保存后回写被拒 | `21a22e56` v1 → `c0537a3d` v1，2 份 | `72bc6b39` v1 不变，1 份，`XYZ` |
| 静态 | 首次保存后回写被拒 | `13ba7027` v1 → `03dd58c0` v1，2 份 | `1977df78` v1 不变，1 份，`XYZ` |
| 服务器 | 拒写期间追加并保存 `END` | `4bd01846` v2 → `ec94d898` v1，2 份 | `4dae9a5d` v2 不变，1 份，`XYZEND` |
| 静态 | 拒写期间追加并保存 `END` | `4005c213` v2 → `0caaedd3` v1，2 份 | `8e3c4855` v2 不变，1 份，`XYZEND` |

上表 ID 来自隔离的合成会话，仅列前缀。B 的文件名 `B.md`，摘要标题 `Independent draft B`，含 `XYZ` 的 v1 为 292 字节，含 `XYZEND` 的 v2 为 295 字节；基线错误选中的是 v1。摘要 ID、版本、字节数和保存时间跟随正文；A、Other 及全局活动稿不变。

- **回归。** 双版 M12 专项 36/36（基线 8 过、28 败） 嵌入完整草稿矩阵；主动保存和真实 BroadcastChannel 均覆盖事务提交前／后、会话拒写、随后再保存、远端修改或删除及本页有／无新输入时重试。独立复核 56/56（28 种情景 × 双版，104 次刷新）：含真实同源双页、已确认清空正文、远端先删或先改、原生配额与模拟拒写。两版复跑 M11 第六次附录、现有 54 项、M5/M7/M8 与 M10 草稿专项。旧专项中一条身份断言同步迁移到独立 R 镜像，改为核对原稿来源、独立身份及待保存标记；事务完成与广播断言均保留。使用隔离 Chrome 和合成稿，未用个人草稿、实体输入法、手机或生产。
- **共同验证。** `validate`、`check:consistency`、`test:pdf-smoke`、CLI 论文导出通过。服务器通用／论文／Skill／GB 页数 3／2／2／20，CLI 论文 2 页。全量 Web 对照 main 与基线均为 455 过、36 败，按文件、测试名和首个错误一致，无新增失败。
- **短稿性能。** MBP16 arm64、Chrome 159.0.8154.59、Node v26.13.1，分别 30 轮，完整预览 P95 服务器／静态为 316.5／301.2 ms（均低于 350），下一帧 P95 为 18.4／18 ms。测量与其他浏览器验证分开。
- **可复跑。** 在性能工作树运行 `node tests/local-drafts-fallback-browser-checks.mjs --recovery-only`；去掉参数跑完整矩阵，再运行 `npm run test:local-drafts`、`node tests/perf-preview-scheduling-browser-checks.mjs`。MBP16 本机验收为 localhost:3014／3015，入口与任务分支提交一致后刷新即可。
- **模型。** GPT-6.1 Terra（low，编码）；GPT-6.2 Astra（high，测试）；GPT-6.3 Astra（high，独立复核）。主会话负责整合、基线及最终验证和交付。未改 IndexedDB schema，也未清理旧回执。

## 八次复审 M13：双标签页共用待保存草稿（2026-12-15，北京时间）

基线 `eafc6d6`，实现与回归 `7ca0b45`，仅处理 `codex/main-performance`。不改 main、AI，不执行 I 组、合并或发布。

- **原因和修复。** 原实现分两次读取预留 ID 的正文和回执，另一页可能恰在中间写完，使读取页误判稿件已删。现在在同一 IndexedDB 只读事务核对正文、首存标记和对应快照回执。首次保存相撞时，只有回执能证明是同一次保存才沿用原 ID；另一页刚完成同一快照不再让原页反复报冲突。远端之后有改动且本页也有不同的已确认输入时另存，不覆盖远端；已删除的 ID 不复活。候选也处理了两个页面从同一会话重放相同的后续快照，避免第二页额外建稿。不改 IndexedDB schema。
- **原附录。** 基线两版共 6 过／6 败：四项第二页空白、两项原页重试两次失败。最终产品快照 12/12；两页绑定同一 ID，刷新正文仍以 `XYZ` 结尾，原页重试零次报错，只有一份目标稿，原活动稿未变。
- **浏览器。** 最终完整草稿矩阵 122/122（含 M13 的 32 个新增双页用例），M12 独立复跑 36/36，草稿管理专项两版通过。双页专项含 38 项（其中 6 项为原反向对照），覆盖早／中／晚三个写入时序、新建及删除恢复、写入期间追加或清空、远端更新遇到组词确认、远端删稿及三类反向对照。独立复核对最终快照 88/88（两版各 44），包含 176 次刷新、24 个 Chrome CDP 模拟输入法场景，核对 ID、版本、正文、摘要及另一页活动稿。远端变化而本页仍在组词时，不覆盖编辑器；主动强制保存可能暂报冲突，组成结束后复测均可继续。未使用个人草稿、实体输入法、手机或生产环境。
- **同快照回放。** 两个继承同一镜像的标签页都读到 v1，再放行提交。拿掉提交冲突后的回执复核，两版均生成两份 `XYZ MID`；最终两版均只保留原 ID 的 v2。可用 `node tests/local-drafts-reservation-replay-browser-checks.mjs` 复现判定。
- **共同检查。** `validate`、`check:consistency`、`test:pdf-smoke` 和 CLI 论文导出均通过。服务器通用／论文／Skill／GB 为 3／2／2／20 页，CLI 论文 2 页。全量 Web 对照 main 与基线均为 455 过／36 败（退出 1）；按文件、用例名和首个错误相同，无新增失败。
- **复跑。** 在 MBP16 性能工作树运行 `node tests/local-drafts-fallback-browser-checks.mjs --twins-only`，检查两版同 ID、原页无需刷新可继续保存、真实分叉保留、已删除 ID 不复活。去掉参数跑完整矩阵；`--recovery-only` 专测 M12。再运行 `npm run test:local-drafts` 与 `node tests/perf-preview-scheduling-browser-checks.mjs`。服务器入口 localhost:3014、静态入口 localhost:3015。
- **模型。** GPT-6.1 Terra（low，首版编码）、GPT-6.2 Sol（high，合并两条保存路径并收口）、GPT-6.2 Astra（high，原样复现与回归测试）、GPT-6.3 Astra（high，独立复核）。主会话负责集成、最终验证和交付。
- **性能验收。** MBP16 arm64、Chrome 159.0.8154.59、Node v26.13.1；与其他浏览器回归分开，每种部署各 30 轮短稿热编辑。最终完整预览 P95 服务器／静态为 **316.6／301.0 ms**（均低于 350 ms），下一帧 P95 为 18.5／18.6 ms。预览调度专项两版通过；这项修复针对正确性，不将测试波动解读为提速。

## 九次复审 M14：保留交接前主动清空的草稿（2026-12-15，北京时间）

基线 `9e9b7f5`，实现与回归 `5ac2cf8`，仅处理 `codex/main-performance`；不改 main 或 AI，不执行 I 组，不开 PR、不合并、不发版。

- **原因和修复。** 带预留 ID 的草稿在启动恢复时，旧条件只识别非空正文或带删除来源的恢复稿，跳过了明确空稿状态，结果误载默认示例。现在空稿也沿同一预留身份恢复；正常首次访问仍载入示例，无预留 ID 的新建空稿不额外落库。仅改草稿逻辑，不改界面与 IndexedDB schema。
- **两版原附录。** 冻结基线 8/12，服务器与静态两版分别在「新稿第二页先接手」和「原页刷新中断写入」误载示例。候选 12/12。双页共用同一 ID，单页刷新后也仍是原 ID 的空稿；仍只有一条目标草稿，A、另一活动稿及摘要不变。
- **附加的写入时序。** 独立复现子页先读到无记录、原页随后写 v1，子页再试首写时可能多建一份空 B。现在初读和首写冲突后的重查共享同一套回执规则：只有能证明来自同一首存的快照才可在 v1 上接续；原页随后遇到相同回执时沿用同一 ID，不覆盖不同编辑。关联稿已删不复活；后续真实的独立修改另存。新增闸门测试等待真实 IndexedDB 事务，不靠固定延时。
- **复跑。** 在 MBP16 性能工作树运行 `node tests/local-drafts-fallback-browser-checks.mjs --clear-before-only`；两版专项合计 24 项（包括原反向对照），并核对清空、交接、刷新和再次写入。去掉参数跑完整草稿矩阵；另运行 `node tests/local-drafts-reservation-replay-browser-checks.mjs`、`npm run test:local-drafts`、`node tests/perf-preview-scheduling-browser-checks.mjs`。验收入口 localhost:3014／3015。
- **模型。** GPT-6.1 Terra（low，编码），GPT-6.2 Astra（high，复现和回归），GPT-6.3 Astra（high，独立复核）；主会话负责整合、全量验证与交付。
- **独立完整复核。** 隔离 Chrome 双版共 78/78 项交接、分叉、删除、输入法和广播用例；另有 6/6 项正常首次访问和无 ID 空稿对照。36 项重点并发用例已含在 78 项内，不重复计数。
- **整合验证。** 最终完整草稿矩阵 140/140；第八次附录 12/12，M13 回执重放、草稿管理、预览调度两版通过。独立重点复核 36/36，包括强制广播的组词确认／取消、已删目标无新编辑不产生副本、有新编辑从新 ID 保留。主动强制保存遇到远端变化且仍在组词时可暂报冲突，结束后继续保存。全量 Web 对照 main 与基线为 455 过、36 败（退出 1），文件、用例名和首个错误逐项相同。项目校验、一致性、服务器 PDF 与 CLI 论文通过；页数通用／论文／技能／GB 为 3／2／2／20，CLI 论文 2 页。使用隔离 Chrome 与合成稿，未使用私有草稿、实体输入法、手机或生产。
- **性能。** MBP16 arm64，Google Chrome 159.0.8154.59、Node v26.13.1。双版分别独立运行 30 轮短稿热编辑，完整预览 P95 **316.6／301.2 ms**（服务器／静态，均低于 350），下一帧 P95 为 17.9／18.3 ms。修复针对正确性，不将测试波动视为提速。

## 十次复审 M15：同一空稿相同续写沿用原版本（2026-12-15，北京时间）

基线 `c45c32a`，实现与回归 `85b2a43`，M15 仅处理 `codex/main-performance`；不改 main 或 AI，不执行 I 组，不开 PR、不合并、不发版。

- **原因与边界。** 后续保存产生版本冲突时，旧代码只将原页和库中最新版分别与其先前的空稿比较。现有回执证明同一次清空，而同 ID 最新记录仍存在、输入法组词结束时，再比较当前与最新记录的完整草稿签名（正文、排版选项、模板、预览类型、文件名）。完全一致直接沿用已写好的版本，不新建或多写一版。没有回执、不相同、已删除 ID、不同 ID 的同文稿以及未确认组词，仍沿原规则处理。不改界面或数据库结构。
- **原附录。** 冻结基线 8/12，服务器与静态两版的新稿、删除恢复稿各一项较晚保存的相同续写多出 v1。候选 12/12，这四项只保留原 ID v3；两次刷新不变。真正不同的正文仍保留两份。第九次附录 12/12。
- **持久回归。** 两版各 12 项，覆盖两种接手时序、新稿及删除恢复稿、真实分叉、同文异排版选项、同文异模板、不同 ID 的相同草稿；两次刷新不变，再编辑一次同 ID 版本正常加一。原稿 A、另一页活动稿均未改动。
- **复跑。** MBP16 性能工作树运行 `node tests/local-drafts-fallback-browser-checks.mjs --matching-only`；去掉参数跑完整矩阵。回执重放、草稿管理、预览调度可分别运行 `node tests/local-drafts-reservation-replay-browser-checks.mjs`、`npm run test:local-drafts`、`node tests/perf-preview-scheduling-browser-checks.mjs`。验收入口 localhost:3014／3015。
- **模型。** GPT-6.1 Terra（low，编码）、GPT-6.2 Astra（high，复现与回归）、GPT-6.3 Astra（high，独立复核）；主会话负责集成、完整验证和交付。
- **整合与独立复核。** 完整草稿矩阵 164/164；其中新增专项 24/24。独立复核双版 44/44（按唯一场景计）；包括无回执同签名仍提示冲突，同文但模板、排版、预览类型或文件名不同，以及模拟中文组词确认、取消与删除。一次 Chrome DevTools 启动超时未进入应用，同一批用例原样复跑通过。回执重放、草稿管理、预览调度也通过。仅用隔离 Chrome、真实 IndexedDB 和合成稿；未测试实际用户草稿、实体输入法、手机或线上部署。
- **全量及一致性。** `main@b671620`、基线与候选 Web 测试均为 455 过／36 败，退出 1；文件、用例名和首个错误逐项一致。项目校验、三端一致性、服务器 PDF 实测及 CLI 论文导出通过，服务器通用／论文／技能／GB 为 3／2／2／20 页，CLI 论文 2 页。
- **性能。** MBP16 arm64，Google Chrome 159.0.8154.59、Node v26.13.1。两版分别独立运行 30 轮短稿热编辑，完整预览 P95 **316.7／301.8 ms**（服务器／静态），下一帧 P95 18.7／18.3 ms。此轮是正确性修复，不将性能波动解读为提速。
