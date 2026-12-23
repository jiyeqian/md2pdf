# P1 终审证据：布局引擎、边界、错误恢复和离线

**结果：** 在 MBP16 的 `codex/diagrams@2e55298cc68391b2855809a2c803a8c2996df7f8` 重新运行 6 套浏览器/导出测试。ELK 未回退到 Dagre。同一完整人物图三种布局的分页 SVG 外框均水平居中。坏图不阻塞后图，可以修复后继续；有一项**诊断措辞限制**，见下文。没有更改产品逻辑。

**证据目录**（相对工作树）：`output/diagram-evidence-20261223/final-review-p1/`，下文路径均以此为根。六套均为**本轮实跑**，不是复用历史结果。MBP16 arm64 / macOS 27.3.1 / Chrome 159.0.8154.113 / Node 26.15.1 / Poppler 26.11.0。所有输入都是公开的项目测试夹具；仅使用隔离的随机回环端口和新 Chrome 用户目录，未占用 3016/3017，未访问外部模型。修订范围是测试观测、错误输入用例和文档。

## 1. ELK 的双断点，而不是配置截图

同一份 `tests/fixtures/diagrams/b.md`（SHA-256 `88b37fe7ab7664185b4b0931a1691cd8674e204e65987cb13ed82a13486b884e`），只改或省略 `layout`。CDP 用 **scriptHash** 给未修改的 vendor 文件设断点。以下行、列为 **CDP 零基实际暂停位置**（不是源文件的编辑器行号；Chrome 可把请求位置解析到下一可执行列）。

| 用例 | 实际暂停事件（解压后为原始 WebSocket 消息） | 意义 |
|---|---|---|
| 服务器显式 Dagre | `engines/cdp/pause-005.json.gz`，598:81461，栈 `layout ← runDagreGraphLayout ← runDagreLayoutCore` | 命中 Mermaid 11.17.2 内嵌 Dagre 实现 |
| 服务器显式 ELK | `pause-009.json.gz`，31:6179：实际调用 `await o5.layout(Rs)` | 命中 @mermaid-js/layout-elk 0.2.2 的适配器 |
| **同一次 ELK 渲染** | `pause-010.json.gz`，5:77919，栈 `value ← render`，正在 elkjs 0.9.3 内将 `cmd:"layout"` 和图交给 worker | 已经过适配器，进入真正 elkjs 布局 API；此次无 Dagre 命中，调用完成后确有 8 节点、11 边、7 箭头和 PDF |

`engines/cdp/case-index.ndjson` 映射 20 个用例和 34 个暂停事件：18 次 Dagre、8 次 ELK 适配器、8 次对应 elkjs 调用。每个原包包括原始 `hitBreakpoints`、`callFrames`、`scriptId`；`parsed-scripts.ndjson` 保存同次 `Debugger.scriptParsed` 的脚本 ID、hash、起止位置及长度，不收集无关脚本。Dagre 产物 SHA-256 为 `581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8`；ELK 两个断点同属 `a2ac1fae2d6fbe09a7eae4d62b566b0c787ac9b59887523b2e463d670ab38860`，均与本地 vendor 来源记录相符。

这证明进入了真实布局调用并完成渲染，不是仅凭 `requested:"elk"`、模块已加载或两图外形不同推断；不主张给 worker 内部每个算法步骤均设了断点。

## 2. 完整人物关系与 SVG 边界

原 B 和语义等价的完整 DOT 有相同的 8 人、11 条关系、7 个定向箭头；逐边核对两端、关系标签、虚实线和实际箭头，不用只有 5 人的 C 子图替代。两列 box 格式均为 `x,y,width,height`，单位为 SVG 坐标；左右间距相对于实际分页预览的图容器，单位为 CSS px。

| 引擎 | 实测根 SVG getBBox() | viewBox | 左 / 右 | 外水平中心差 |
|---|---|---|---|---|
| Dagre | 8, 8, 398, 576 | 0, 0, 414, 592 | 121.8125 / 121.8125 | 0 px |
| ELK | 12, 12, 388, 716 | 4, 4, 404, 732 | 126.8125 / 126.8125 | 0 px |
| Graphviz DOT | 0, 0, 437, 303.4000 | 0, 0, 437, 303 | 37.484375 / 37.484375 | 0 px |

两种 Mermaid 的内容/视口中心在横、纵轴均重合；DOT 外层白色背景多边形底缘比整数 viewBox 多约 0.4 SVG 单位，纵向中心差约 0.2，不能误报为右侧大片空白。带图题、超高自动缩放、双工作台分页/流式均另测；12 个几何样例中最大水平外中心误差为 0.0078125 CSS px。旧基线与修后对照另见 [上轮实测](diagram-family-comparison-2026-12-23.md)，未将旧测量算作本轮样本。

原始坐标和真图：`family/comparison.json`、`centering/mermaid-centering.json`、`family/three-engines.png`、`family/{dagre,elk,dot}.pdf`。对比板三图取自实际分页预览，使用共同倍率，不是三份独立 PDF 的替代。DOT 的父母层 y=140.80，三位子女 y=259.60，各自齐平；非约束关系仍有可见线。独立 A/B 只将 B→C 的 `constraint=false` 改为 `true`，无 `rank=same`；B/C 从 95/95 变为 95/183.80，标签和箭头均保留，见 `family/dot-constraint-control.json`。此图并非零交叉，不将美观当作语义验收。

## 3. 哪些路径实际测过

| 路径 | 本轮结果 / 对应证据 |
|---|---|
| 默认/显式 Dagre、显式 ELK、同文三图 | CLI 的 HTML 打印源、服务器 API 预览 HTML、静态 renderer 预览 HTML 分别用真实 Chrome 运行，再生成 PDF；三图均得到 2 个 Dagre + 1 个 ELK（含 elkjs）调用。另实跑单图 CLI 命令、HTTP PDF 下载、静态打印路径并提取 PDF 中文。见 `engines/matrix.json`、`cli.pdf` 和 `server-download.pdf`（后二者位于 `engines/`）。 |
| ELK 加载/计算故障 | 在服务器与静态测试 HTML 中分别注入确定性的 loader/render 错误：第一图有警告，不回退，第二张 Dagre 图正常；隔离 CLI 中使 loader 不可用，实际退出非零，见 `engines/cli-failure.log`。这不是自然发生的网络故障。 |
| 真实 Mermaid 错误源码与恢复 | 破坏原 B 的首个节点语法，后接合法图：两版生成文档中首图为 0 节点，后图为 2 节点、1 箭头；两图总计仅后图命中 Dagre 一次。两版真实编辑器改回正常 B 后均报「预览排版完成」。见 `engines/{server,static}-syntax-next.json`、`ui/workbenches.json`。 |
| 缓存后离线 / 慢结果 | 真实静态工作台等待离线资源就绪，然后 CDP 断开全部网络（包括 localhost），当前会话改回合法 ELK 图和 DOT 图分别成功；两类工作台脚本均禁止外站、记录为空。ELK 延迟的旧结果也未覆盖新文档。见 `ui/workbenches.json`、`dot-ui/dot-workbenches.json`。不是未缓存的首次离线打开、物理断网重启或移动设备实测；服务器工作台未假称断网可用。 |
| DOT、混排、故障隔离 | `dot-core/dot-matrix.json` 有 13 个浏览器用例，覆盖真实 Graphviz、Mermaid + DOT 混排、普通/嵌套围栏不误渲染、坏 DOT 后好图正常、受控 Worker 超时后终止并重建。两版工作台均先看到第 1 图的语法警告，修复后恢复。另实跑 CLI 的 C、mixed、bad、公开例、HTTP 下载、静态打印以及 PDF 读回；详见 `dot-core/`。C 只用于这一既有回归，完整人物图另按第 2 节验收。 |

**已知诊断限制：** 若源码在 `mermaid.parse()` 返回前已损坏，即便 YAML 声明 ELK，首图仍可能显示「请求 dagre 布局」。原因是初始化标识先填了 dagre；这是诊断文案，不是实际回退。上表坏源的断点和后续图证明二者区别。本轮保留现有行为；改进时应区分「布局尚未确定」和「确实请求 Dagre」，不靠关键词猜测。

## 4. 独立复核

完整原始目录含 159 个校验文件；在证据目录运行 `shasum -a 256 -c SHA256SUMS`。轻量 `p1-audit.zip` 含 88 个日志/JSON/原始 CDP 压缩包和自己的 SHA 清单，**不含 PNG/PDF**。ZIP 的 SHA-256：`62c6ee0ad1de7f1147c55be8d726c85b14cbcca46fd518decc3782cf089ec8ce`。解压后：

```sh
shasum -a 256 -c SHA256SUMS
gzip -dc engines/cdp/pause-010.json.gz | jq '.params | {hitBreakpoints, frames:[.callFrames[] | {functionName,location}]}'
```

重跑时用单独检出或以下临时副本，不在运行 3017 的工作树里直接 buildStatic；保留产物到新目录，不覆盖上面的原证据：

```sh
repo="$PWD"; run=$(mktemp -d); out=$(mktemp -d)
git archive HEAD | tar -x -C "$run"
ln -s "$repo/node_modules" "$run/node_modules"
cd "$run"
for entry in engines:diagram-engines-browser-checks ui:diagram-engine-ui-browser-checks centering:mermaid-centering-browser-checks family:diagram-family-comparison-checks dot-core:dot-diagrams-browser-checks dot-ui:dot-workbenches-browser-checks; do
  group=${entry%%:*}; test=${entry#*:}
  if [ "$group" = engines ]; then
    MD2PDF_DIAGRAM_EVIDENCE="$out/$group" MD2PDF_DIAGRAM_CDP_TRACE_DIR="$out/$group/cdp" node "tests/$test.mjs" || exit 1
  else
    MD2PDF_DIAGRAM_EVIDENCE="$out/$group" node "tests/$test.mjs" || exit 1
  fi
done
printf '本次产物：%s\n' "$out"
```

以上命令从包含本轮测试改动的提交运行。本轮实际使用基准产品代码加当前测试，测试/输入的逐文件摘要见 `provenance.json`。发布、生产部署与业务数据未纳入这次验收。
