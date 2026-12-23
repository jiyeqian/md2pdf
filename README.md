<p align="center">
  <img src="https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/readme-icon.svg" alt="md2pdf 图标" width="96">
</p>

<p align="center"><strong>md2pdf：Markdown 驱动的专业 PDF 排版工具</strong></p>

<p align="center">
  <a href="https://cnb.cool/jiyeqian/md2pdf/-/build"><img src="https://cnb.cool/jiyeqian/md2pdf/-/badge/git/latest/ci/status/push?branch=main" alt="CNB main 构建状态"></a>
  <a href="https://github.com/jiyeqian/md2pdf/actions/workflows/pages.yml"><img src="https://img.shields.io/github/actions/workflow/status/jiyeqian/md2pdf/pages.yml?label=Pages%20deploy&logo=github" alt="GitHub Pages 部署状态"></a>
  <a href="https://www.npmjs.com/package/@jiyeqian/md2pdf"><img src="https://img.shields.io/npm/v/@jiyeqian/md2pdf" alt="npm 最新版本"></a>
  <a href="https://github.com/jiyeqian/md2pdf/blob/main/LICENSE"><img src="https://img.shields.io/github/license/jiyeqian/md2pdf" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/%40jiyeqian/md2pdf?logo=node.js&logoColor=white" alt="所需 Node.js 版本"></a>
  <a href="https://www.npmjs.com/package/@jiyeqian/md2pdf"><img src="https://img.shields.io/npm/dm/%40jiyeqian/md2pdf?label=downloads%2Fmonth&logo=npm" alt="npm 月下载量"></a>
</p>

---

> md2pdf 将 Markdown 转为适合阅读、打印和分享的 PDF，支持 CLI、在线工作台和静态网页三种使用方式。

## 选择适合你的版本

| 对比项 | CLI | 服务器版 | 静态版 |
| --- | --- | --- | --- |
| **推荐场景** | 本地批量转换、脚本自动化、需要直接生成 PDF | 临时使用或在不同设备上快速编辑，无需安装 | 重视本地处理、希望浏览器离线使用 |
| **运行位置** | 自己的电脑；需安装 Node.js 和 Chrome、Edge 或 Chromium | 浏览器访问在线服务 | 浏览器本地运行；无需安装 |
| **文档处理** | 在本机处理 | 排版请求发送到服务端；服务不保存文档 | 在浏览器本地处理，文档不离开当前设备 |
| **PDF 导出** | 本机生成 PDF | 服务端生成并下载 PDF | 打开浏览器打印窗口，由用户保存 PDF |
| **字体方案** | 使用运行 CLI 的设备上已安装的字体 | 预览使用浏览器设备的字体；PDF 使用服务器的字体，两端需分别配置 | 预览与 PDF 均使用浏览器设备的字体；托管服务器安装字体不会自动提供给浏览器 |
| **开始使用** | `md2pdf 文档.md --open` | `md2pdf webapp`（[在线试用](https://md2pdf.app.workbuddy.host/?sharecode=YD24U7EHBM)） | `md2pdf webapp --static`（[在线试用](https://md2pdf.qianjiye.de/)） |

各模板可通过 frontmatter 的 `fonts` 映射设置正文、标题、西文及代码字体，CLI 也可用对应选项覆盖，详见[自定义字体](docs/fonts.md)。

GB 模板所需字体不随项目分发；使用替代字体可能改变分页和版式，正式用途建议安装完整字体。详见[字体配置说明](docs/gb-fonts.md)。

WebApp 只记录软件使用情况，不上传用户文档；可选统计可在页面底部的“隐私与统计”中管理。详见[完整隐私说明](https://md2pdf.qianjiye.de/privacy.html)。

## 特色功能

- **论文排版**：整理作者与单位、摘要和关键词，支持 LaTeX 公式、图表编号、交叉引用及参考文献。
- **国家标准排版**：生成标准封面、页眉、章条编号、目次和附录版式。
- **LaTeX 风格参考文献**：支持 BibTeX 与 DOI 元数据插入，按正文引用顺序编排，生成 GB/T 7714—2025 格式并提供正文与文末双向跳转。
- **多种文档模板**：通用文档、技能文档、学术论文、国家标准和国家计量校准规范，可从模板或完整示例开始。
- **边写边看**：编辑 Markdown 时查看分页预览，公式、Mermaid 图表、表格和代码块均可参与排版。
- **多设备工作台**：支持桌面与窄屏布局；草稿保存在当前浏览器，可下载 Markdown 备份。

## 工作台布局模式

- **通用模式**：同时显示 Markdown 编辑与 PDF 预览。宽屏时左右排列，窄屏时上下排列；点击面板左上角的 M 或 P 可交换位置。
- **专注模式**：点击面板右上角、全屏按钮左侧的专注按钮，隐藏顶部栏、底部栏和工具栏，保留两个面板。点击 M 或 P 右侧的工具栏按钮可展开操作；再次点击专注按钮退出。专注模式也可与全屏组合使用。
- **全屏模式**：点击面板右上角的全屏按钮，放大当前面板；点击 M 或 P 在编辑和预览之间切换，再次点击全屏按钮退出。退出专注模式时，全屏状态保持不变。
- **双屏模式**：点击面板右上角的独立窗口按钮，将编辑或预览移到另一个浏览器窗口，可分别放在两个显示器上；点击 M 或 P 可交换两个窗口中的面板。关闭独立窗口或点击全屏按钮可恢复单窗口布局。浏览器若拦截弹窗，需允许本站打开窗口。

面板之间的同步定位按钮可开启或关闭编辑区与预览区的位置联动。

## 看看排版效果

**支持论文排版**

![论文排版：Markdown 编辑与分页预览](https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/paper-layout.png)

**支持国标排版**

![国家标准封面与 Markdown 编辑](https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/gb-layout.png)

**支持 LaTeX 参考文献**

![LaTeX 风格参考文献与双向引用](https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/latex-references.png)

## 开始使用

### npm 安装

需要 Node.js 18 或更高版本及 Bash；CLI 导出和服务器版 PDF 还需要 Chrome、Edge 或 Chromium。Windows 用户可在支持 Bash 的环境中使用。

```bash
npm install -g @jiyeqian/md2pdf
md2pdf 你的文档.md --open
```

启动本地服务器版或静态版工作台（二选一）：

```bash
md2pdf webapp
# 或：md2pdf webapp --static
```

打开 <http://localhost:3000>，按 `Ctrl+C` 停止。两种模式默认占用同一端口；可用 `--port 3001` 指定其他端口。静态版在浏览器打印窗口选择“保存为 PDF”。

### 源码运行

需要 Git、Node.js 18 或更高版本及 Bash；生成 PDF 还需要本机 Chrome、Edge 或 Chromium。

```bash
git clone https://github.com/jiyeqian/md2pdf.git
cd md2pdf
./bin/md2pdf 你的文档.md --open
./bin/md2pdf webapp
```

也可用 `./bin/md2pdf webapp --static` 启动静态版。源码中的依赖已随仓库提供，以上命令无需先执行 `npm install`；Windows 用户可在支持 Bash 的环境中运行。

### Docker 部署静态版

需要 Docker；镜像支持 `amd64` 和 `arm64`。任选一个镜像源：

```bash
docker run -d --name md2pdf -p 127.0.0.1:3000:3000 ghcr.io/jiyeqian/md2pdf:latest
# 或使用 CNB：docker run -d --name md2pdf -p 127.0.0.1:3000:3000 docker.cnb.cool/jiyeqian/md2pdf:latest
```

打开 <http://localhost:3000>，在浏览器打印窗口保存 PDF。此镜像是静态版，不提供服务端 PDF 生成；预览和打印使用访问设备上的字体。`latest` 是滚动版本，也可将其替换为具体版本标签，例如 `v1.17.7`。

停止服务：`docker stop md2pdf`；重新启动：`docker start md2pdf`。更新时先下载 Markdown 备份，再拉取新镜像并重新创建容器（以 GHCR 为例）：

```bash
docker pull ghcr.io/jiyeqian/md2pdf:latest
docker stop md2pdf
docker rm md2pdf
docker run -d --name md2pdf -p 127.0.0.1:3000:3000 ghcr.io/jiyeqian/md2pdf:latest
```

浏览器草稿按访问地址保存在浏览器中；`localhost` 与 `127.0.0.1` 是不同来源，更换地址或端口前请先下载 Markdown 备份。

## 图表排版

Markdown 中可直接写 Mermaid 和 Graphviz DOT 图表，CLI、服务器版和静态版使用相同的图表排版逻辑。

- Mermaid 默认采用 Dagre，无向连线（`---`、`-.-`）不带箭头，有向连线（`-->`、`-.->`）带箭头。
- 复杂关系图可在 Mermaid 图块自己的 YAML 中显式设置 `config.layout: elk`（见下例）；其余图块仍使用各自的配置。
- 需要严格同层的图可使用 `dot` 图块，以 `{ rank=same; A; B; }` 声明。已有 `dot` 围栏现在会渲染图形；若只展示 DOT 源码，请改用 `text` 围栏。

````markdown
```mermaid
---
config:
  layout: elk
---
flowchart TB
    A --- B
    B --> C
```

```dot
digraph {
    { rank=same; A; B; }
    A -> C
    B -> C
}
```
````

引擎及资源随应用提供，无需访问第三方图表服务；静态版完成离线资源准备后可离线排版。DOT 使用本地 Worker 与系统字体进行布局，不继承文档网络字体；不允许外部文件或网络资源。每图源码不超过 32 KiB、SVG 不超过 1 MiB、边操作符不超过 500，每文档最多 24 个 DOT 图块；计算超时或输入不合法时明确提示，避免导出不完整 PDF。ELK 加载或计算失败也不会静默回退至 Dagre。

更多实际可运行的中文关系图见 [图表专项示例](examples/diagrams.md)；同一人物关系的三引擎展示见 [三引擎展示样例](examples/diagrams-showcase.md)，选型、可复制语法和布局约束见 [图表布局引擎使用指南](docs/diagram-engine-guide.md)。

## OneDrive 部署配置

普通使用者只需登录自己的 Microsoft 账户并授权，**无需注册微软应用**。以下设置仅由部署者完成一次。

部署者需要注册 Microsoft 单页应用（SPA），使用公开的客户端 ID，无需客户端密钥。每个实际访问地址都须精确注册对应回调，例如 `http://localhost:3000/onedrive-callback.html`；自定义端口或 HTTPS 域名、子路径也需分别注册匹配的回调。

源码部署时，从 `web/onedrive-config.example.json` 复制为被 Git 忽略的 `web/onedrive-config.json`，填入公开配置后重启 Node 服务。静态版和 Docker 镜像须在构建后向产物注入对应配置；每次重建都会生成空白模板。[OneDrive 配置及 Docker 挂载说明](docs/onedrive.md)。

## 继续了解

- [CLI 使用与参数](docs/cli.md)
- [WebApp 使用说明](docs/webapp.md)
- [静态版部署说明](docs/static-webapp.md)
- [国家标准模板说明](docs/gb-template.md)
- [国家计量校准规范模板说明](docs/jjf-template.md)
- [模板与示例库](examples/README.md)
- [开发与发布说明](docs/development.md)
- [排版设计原则](docs/design-principles.md)
