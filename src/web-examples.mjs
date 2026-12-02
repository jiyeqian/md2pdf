import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * web-examples —— /examples 页面与默认示例的固定白名单。
 *
 * - 每条示例指向**本模块内写死的相对路径**，HTTP 请求只能传 id，且 id 必须命中白名单；
 *   不存在「把请求参数拼进文件路径」的路由，因此不会出现任意文件读取。
 * - 示例 Markdown 已适配在线环境：不使用本机相对图片或远程图片，
 *   需要插图时统一内嵌受支持的 data raster（PNG）。
 * - type 显式给定，确保模板使用对应类型。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const EXAMPLES = [
  {
    id: 'general', type: 'general',
    title: '仿生机械手控制方案',
    summary: '通用文档：数学公式与交叉引用、Mermaid 流程图、栅格插图、表格题注、代码高亮与 BibTeX 参考文献。',
    tags: ['公式编号', 'Mermaid', '图表题注', '参考文献'],
    file: 'web/examples/general.md',
  },
  {
    id: 'skill', type: 'skill',
    title: '日志分析技能说明书',
    summary: '技能文档：frontmatter 的 name / description 触发自动识别，报头带「技能文档」标识、参数表与输出说明。',
    tags: ['frontmatter 识别', '参数表', '命令示例'],
    file: 'web/examples/skill.md',
  },
  {
    id: 'paper', type: 'paper',
    title: '面向非结构化环境的仿生抓取控制方法',
    summary: '学术论文：作者行、摘要与关键词三件套，公式编号、图表题注与按首次引用顺序编号的参考文献。',
    tags: ['摘要关键词', '公式引用', '三线表'],
    file: 'web/examples/paper.md',
  },
  {
    id: 'gb', type: 'gb',
    title: '仿生机械手抓取控制系统技术要求（国家标准样例）',
    summary: '国家标准：依赖方正书宋、黑体、小标宋 GBK 及 Times New Roman 普通／粗体，共5款字体，未随软件分发。预览需浏览器本机具备字体，服务端 PDF 导出需服务器具备；缺失会报错，两端字体不同不能保证效果一致。封面部分西文字形仍为近似，不能据此认定完全符合正式标准。全面展示前言、术语、图表、公式、附录与中英索引。',
    tags: ['GB 封面', '章条编号', '附录 A'],
    file: 'web/examples/gb.md',
  },
  { id: 'jjf', type: 'jjf', title: '教学用数字电压指示器校准规范（国家规范样例）', summary: '基于国家标准模板的派生模板。', tags: ['JJF', '校准'], file: 'web/examples/jjf.md' },
];

export const EXAMPLE_IDS = EXAMPLES.map(example => example.id);
export const DEFAULT_EXAMPLE_ID = 'general';

let cache;
async function loadAll() {
  cache ||= Promise.all(EXAMPLES.map(async example => ({ ...example, md: await readFile(path.join(ROOT, example.file), 'utf8') })));
  return cache;
}

/** 不带 md 的目录（列表用） */
export async function exampleCatalog() {
  return (await loadAll()).map(({ md, ...meta }) => meta);
}

/** 带 md 的完整目录；key === false 时只返回元数据 */
export async function examplesWithSource() {
  return (await loadAll()).map(({ file, ...example }) => example);
}

/** 按 id 取一条（未知 id → undefined） */
export async function findExample(id) {
  return (await loadAll()).find(example => example.id === id);
}

/** 默认示例正文，供 /api/example 的既有契约使用 */
export async function defaultExampleSource() {
  return (await findExample(DEFAULT_EXAMPLE_ID)).md;
}
