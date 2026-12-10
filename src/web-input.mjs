import { imageBudget, IMAGE_DATA_URL, IMAGE_SINGLE_BYTES, IMAGE_TOTAL_BYTES } from './image-budget.mjs';
import { FAILURE_CODES } from './external-images.mjs';
export { imageBudget } from './image-budget.mjs';
import { CHAPTER_START_VALUES, TOC_DEPTH_VALUES } from './frontmatter-fields.mjs';
import { parseFrontmatter } from './config.mjs';
import { detectProfile, PROFILE_NAMES } from './profiles.mjs';
import { effectiveOptions, assertOptionsAllowed, frontmatterOverrides, policyForType } from './web-options.mjs';
import { sanitizeDownloadFileName } from '../web/editor-files.mjs';
const error = (status, message) => Object.assign(new Error(message), { status });

const formatMiB = bytes => (bytes / (1024 * 1024)).toFixed(1); // 仅用于错误提示的粗略显示

export function validateInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['md', 'opts', 'filename', 'allowFontFallback', 'imageAssets', 'imageFailures'].includes(k))) throw error(400, '请求必须包含 md 和可选 opts');
  if (typeof body.md !== 'string' || !body.md.trim()) throw error(400, '请输入 Markdown 正文');
  // 合法内嵌图片的 Data URL 不计入正文字符预算；其余（含代码内假图片、非图片/非法 Data URL）照常计入。
  const imageAssets = Object.create(null);
  if (body.imageAssets !== undefined) {
    if (!body.imageAssets || typeof body.imageAssets !== 'object' || Array.isArray(body.imageAssets) || Object.keys(body.imageAssets).length > 100) throw error(400, '云端图片资源无效');
    for (const [href, data] of Object.entries(body.imageAssets)) {
      if (!href || href.length > 2048 || typeof data !== 'string' || !IMAGE_DATA_URL.test(data)) throw error(400, '云端图片资源无效');
      const payload = data.slice(data.indexOf(',') + 1);
      if (payload.length % 4) throw error(400, '云端图片资源无效');
      imageAssets[href] = data;
    }
  }
  const imageFailures = Object.create(null);
  if (body.imageFailures !== undefined) {
    if (!body.imageFailures || typeof body.imageFailures !== 'object' || Array.isArray(body.imageFailures) || Object.keys(body.imageFailures).length > 500) throw error(400, '图片状态无效');
    for (const [href, code] of Object.entries(body.imageFailures)) {
      if (!href || href.length > 2048 || !FAILURE_CODES.has(code)) throw error(400, '图片状态无效');
      imageFailures[href] = code;
    }
  }
  const images = imageBudget(body.md);
  for (const data of Object.values(imageAssets)) {
    const payload = data.slice(data.indexOf(',') + 1);
    const size = payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
    images.totalBytes += size; images.largestBytes = Math.max(images.largestBytes, size);
  }
  if (images.largestBytes > IMAGE_SINGLE_BYTES) throw error(413, `单张图片约 ${formatMiB(images.largestBytes)} MiB，超过 10 MiB 上限，请压缩或降低分辨率后重试`);
  if (images.totalBytes > IMAGE_TOTAL_BYTES) throw error(413, `内嵌图片合计约 ${formatMiB(images.totalBytes)} MiB，超过 16 MiB 上限，请删减或压缩图片后重试`);
  const bodyChars = body.md.length - images.excluded;
  if (bodyChars > 200000 || body.md.split('\n').length > 5000 || (body.md.match(/^#{1,6}\s/gm) || []).length > 300 || (body.md.match(/^\s*```mermaid\b/gm) || []).length > 50) throw error(413, '文档过大或过于复杂');
  // TeX-generated URLs bypass the Markdown link renderer; omit resource/link macros in the web version.
  if (/\\(?:href|url|includegraphics|require|def|gdef|edef|xdef|newcommand|renewcommand|let|csname)\b/i.test(body.md)) throw error(400, '在线版本不支持公式中的链接、外部资源或自定义宏');
  const opts = body.opts ?? {};
  if (typeof opts !== 'object' || !opts || Array.isArray(opts)) throw error(400, 'opts 必须是对象');
  const enums = { chapterStart: CHAPTER_START_VALUES, type: ['general', 'skill', 'paper', 'gb', 'jjf'], theme: ['elegant', 'minimal', 'gb', 'jjf'], numbering: ['auto', 'force', 'none'], numberScheme: ['arabic', 'gb', 'cjk', 'chapter'] };
  if (opts.tocDepth !== undefined && !TOC_DEPTH_VALUES.includes(opts.tocDepth)) throw error(400, '无效选项：tocDepth（可用：1、2、3）');
  const booleans = ['toc', 'landscape'];
  const numbers = { tocDepth: [TOC_DEPTH_VALUES[0], TOC_DEPTH_VALUES.at(-1)], fontSize: [8, 24], lineHeight: [1, 2.5], marginTop: [10, 40], marginBottom: [10, 40], marginSide: [10, 40], marginLeft: [10, 40], marginRight: [10, 40] };
  for (const [key, value] of Object.entries(opts)) {
    if (Object.hasOwn(enums, key)) { if (!enums[key].includes(value)) throw error(400, `无效选项：${key}`); }
    else if (booleans.includes(key)) { if (typeof value !== 'boolean') throw error(400, `无效选项：${key}`); }
    else if (Object.hasOwn(numbers, key)) { if (typeof value !== 'number' || !Number.isFinite(value) || value < numbers[key][0] || value > numbers[key][1]) throw error(400, `无效选项：${key}`); }
    else throw error(400, `不支持的选项：${key}`);
  }
  // 可选：前端提交的下载基名（filename_version.pdf）。只接受字符串，服务端再次净化；
  // 非法 / 空值直接拒绝，避免把任意文本带进 Content-Disposition。
  let filename = '';
  if (body.filename !== undefined) {
    if (typeof body.filename !== 'string') throw error(400, 'filename 必须是字符串');
    filename = sanitizeDownloadFileName(body.filename, 'pdf');
    if (!filename) throw error(400, 'filename 非法');
  }
  if (body.allowFontFallback !== undefined && typeof body.allowFontFallback !== 'boolean') throw error(400, 'allowFontFallback 必须是布尔值');
  return { allowFontFallback: body.allowFontFallback === true, md: body.md, imageAssets, imageFailures, opts: { ...opts, pagedHtml: true }, filename };
}


// 在线接口与静态适配器共用解析、优先级及可调选项校验。
export function resolveWebInput(body, { autoPreview = false } = {}) {
  const { md, opts, filename, allowFontFallback, imageAssets, imageFailures } = validateInput(body);
  const parsedFrontmatterResult = parseFrontmatter(md);
  const { fm, positions, warnings = [] } = parsedFrontmatterResult;
  const explicitType = opts.type ?? fm.type;
  if (explicitType !== undefined && explicitType !== '' && !PROFILE_NAMES.includes(explicitType)) throw error(400, `未知文档类型：${explicitType}（可用：${PROFILE_NAMES.join(', ')}）`);
  const type = detectProfile({ body:parsedFrontmatterResult.body, basename:'', fm, explicit:explicitType || undefined }).name;
  const resetOptions = [];
  if (autoPreview && !opts.type) {
    const controls = policyForType(type).controls;
    const controlName = key => key.startsWith('margin') ? 'margin' : key === 'tocDepth' ? 'toc' : key;
    for (const key of Object.keys(opts)) {
      const control = controls[controlName(key)];
      if (control && (control.available === false || (['theme', 'numbering', 'numberScheme'].includes(key) && control.values && !control.values.includes(opts[key])))) resetOptions.push(key);
    }
    // A scheme change resets the combined heading selection, as the UI menu does.
    if (resetOptions.includes('numberScheme') && Object.hasOwn(opts, 'numbering')) resetOptions.push('numbering');
    for (const key of new Set(resetOptions)) delete opts[key];
  }
  const effective = effectiveOptions(opts, type, fm, positions);
  assertOptionsAllowed(opts, type, frontmatterOverrides(fm));
  return { md, opts, filename, allowFontFallback, imageAssets, imageFailures, type, effective, resetOptions: [...new Set(resetOptions)], parsedFrontmatter: { source: md, parsed: parsedFrontmatterResult }, authorDiagnostics: warnings.filter(message => message.includes('未被任何作者引用')).map(message => ({ severity:'warning', message, line:positions.affiliations?.line })), policy:policyForType(type, effective) };
}
