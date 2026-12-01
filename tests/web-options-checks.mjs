import test from 'node:test';
import assert from 'node:assert/strict';
// 前端 UI 行为测试（配置错误提示条 / 保留上次预览 / 禁止导出 / 乱序响应）单独成文件；
// 这里显式加载，使其随本文件一起被 `npm run test:web` 执行（package.json 由他人维护，不在此改动）。

import { PROFILES } from '../src/profiles.mjs';
import {
  webPolicyDocument, policyForType, effectiveOptions, assertOptionsAllowed, resolveWebType,
  frontmatterOverrides, normalizeSelections, LINE_HEIGHT_RANGE, GB_LINE_HEIGHT, WEB_OPTION_SPEC,
} from '../src/web-options.mjs';

const gb = PROFILES.gb.defaults;

test('policy document exposes every type and the auto policy', () => {
  const doc = webPolicyDocument();
  assert.equal(doc.version, 1);
  assert.deepEqual(doc.types.map(t => t.id), ['general', 'skill', 'paper', 'gb', 'jjf']);
  for (const id of doc.types.map(t => t.id)) assert.ok(doc.policy[id], '缺少类型策略：' + id);
  assert.equal(doc.autoPolicy.type, 'auto');
});

test('gb policy locks everything except toc and inherits original profile defaults', () => {
  const policy = policyForType('gb');
  assert.equal(policy.locked, true);
  assert.deepEqual(policy.availableKeys, ['type', 'toc']);
  for (const key of ['theme', 'numberScheme', 'numbering', 'fontSize', 'lineHeight', 'margin']) {
    assert.equal(policy.controls[key].available, false, key + ' 应为锁定的控件');
    assert.ok(policy.lockedKeys.includes(key), key + ' 应出现在 lockedKeys');
  }
  // 固定值来自 profiles.gb（未被强制改写）
  assert.equal(policy.fixed.theme, gb.theme);
  assert.equal(policy.fixed.numberScheme, gb.numberScheme);
  assert.equal(policy.fixed.numbering, gb.numbering);
  assert.equal(policy.fixed.marginTop, gb.marginTop);
  assert.equal(policy.fixed.marginBottom, gb.marginBottom);
  assert.equal(policy.fixed.marginLeft, gb.marginLeft);
  assert.equal(policy.fixed.marginRight, gb.marginRight);
  assert.equal(policy.controls.fontSize.fixedValue, 10.5);
  // GB 行距固定为内置模板值，与 themes/gb.css 的 1.62 一致
  assert.equal(policy.controls.lineHeight.fixedValue, GB_LINE_HEIGHT);
  assert.equal(policy.controls.lineHeight.fixedValue, 1.62);
  assert.equal(policy.controls.toc.available, true);
  assert.equal(policy.controls.type.available, true);
});

test('lineHeight is an unsettable number control with the documented range and default', () => {
  const c = policyForType('general').controls.lineHeight;
  assert.equal(c.available, true);
  assert.equal(c.kind, 'number');
  assert.equal(c.unsettable, true);
  assert.equal(c.allowEmpty, true);
  assert.equal(c.min, 1);
  assert.equal(c.max, 2.5);
  assert.equal(c.step, 0.05);
  assert.equal(c.defaultValue, 1.9);
  assert.equal(c.fixedValue, 1.9);
  // 自动识别阶段与 paper 等通用能力类型同样开放行距
  assert.equal(policyForType('').controls.lineHeight.available, true);
  assert.equal(policyForType('paper').controls.lineHeight.available, true);
});

test('policy document advertises the lineHeight range, baseline and http whitelist', () => {
  const doc = webPolicyDocument();
  assert.deepEqual(LINE_HEIGHT_RANGE, { min: 1, max: 2.5, step: 0.05 });
  assert.equal(doc.lineHeight.min, 1);
  assert.equal(doc.lineHeight.max, 2.5);
  assert.equal(doc.lineHeight.step, 0.05);
  assert.equal(doc.lineHeight.defaultValue, 1.9);
  assert.equal(doc.lineHeight.unsettable, true);
  assert.equal(doc.lineHeight.gbValue, GB_LINE_HEIGHT);
  assert.equal(doc.baseline.lineHeight, 1.9);
  assert.ok(WEB_OPTION_SPEC.numbers.lineHeight, 'HTTP 白名单应包含 lineHeight');
  assert.deepEqual(WEB_OPTION_SPEC.numbers.lineHeight, [1, 2.5]);
});

test('paper policy does not offer the cjk numbering scheme', () => {
  const policy = policyForType('paper');
  assert.deepEqual(policy.controls.numberScheme.values, ['arabic', 'chapter']);
});

test('assertOptionsAllowed rejects forbidden overrides', () => {
  const bad = (opts, type) => assert.throws(() => assertOptionsAllowed(opts, type), { status: 400 });
  // 非 gb 类型不得使用 gb 专属取值
  bad({ theme: 'gb' }, 'general');
  bad({ numberScheme: 'gb' }, 'general');
  // 未开放的编号方案（paper 无 cjk）
  bad({ numberScheme: 'cjk' }, 'paper');
  // gb：除 toc 外全部锁定，哪怕取值恰好等于模板默认也拒绝覆盖
  bad({ theme: 'gb' }, 'gb');
  bad({ numberScheme: 'gb' }, 'gb');
  bad({ numbering: 'force' }, 'gb');
  bad({ fontSize: 12 }, 'gb');
  bad({ lineHeight: 2 }, 'gb');
  bad({ marginTop: 25 }, 'gb');
  bad({ margin: 20 }, 'gb');
  bad({ marginLeft: 25 }, 'gb');
  bad({ landscape: true }, 'gb');
});

test('assertOptionsAllowed accepts the legitimate selections', () => {
  assert.doesNotThrow(() => assertOptionsAllowed({ theme: 'minimal', numberScheme: 'cjk', numbering: 'force' }, 'general'));
  assert.doesNotThrow(() => assertOptionsAllowed({ numberScheme: 'chapter' }, 'paper'));
  assert.doesNotThrow(() => assertOptionsAllowed({ lineHeight: 2.1 }, 'general'));
  assert.doesNotThrow(() => assertOptionsAllowed({ lineHeight: 1 }, 'paper'));
  assert.doesNotThrow(() => assertOptionsAllowed({ toc: true, landscape: false }, 'gb'));
  assert.doesNotThrow(() => assertOptionsAllowed({}, 'gb'));
});

test('resolveWebType detects the effective type from frontmatter and explicit override', () => {
  assert.equal(resolveWebType('# 普通\n\n正文'), 'general');
  assert.equal(resolveWebType('---\nname: 日志分析\n---\n# 技能'), 'skill');
  assert.equal(resolveWebType('---\nauthor: 作者\n---\n# 论文\n\n## 摘要 {role=abstract}\n\n摘要正文'), 'paper');
  assert.equal(resolveWebType('---\n标准号: GB/T 1234-2020\n---\n# 标准\n\n## 范围'), 'gb');
  assert.equal(resolveWebType('---\nstandard: GB 1\n---\n# 标准'), 'gb');
  // 显式类型优先于自动探测
  assert.equal(resolveWebType('---\n标准号: GB 1\n---\n# 标准', 'general'), 'general');
  // 无文件名时 README 不会被自动识别
  assert.equal(resolveWebType('# 项目说明'), 'general');
});

test('effectiveOptions inherits gb template defaults without mutating opts', () => {
  const opts = {};
  const effective = effectiveOptions(opts, 'gb');
  assert.equal(effective.theme, gb.theme);
  assert.equal(effective.numberScheme, gb.numberScheme);
  assert.equal(effective.numbering, gb.numbering);
  assert.equal(effective.marginTop, gb.marginTop);
  assert.equal(effective.marginRight, gb.marginRight);
  assert.equal(effective.fontSize, 10.5);
  assert.deepEqual(opts, {}, 'effectiveOptions 不得回写调用方的 opts');
});

test('effectiveOptions reports lineHeight; GB is fixed at the template value', () => {
  assert.equal(effectiveOptions({}, 'general').lineHeight, 1.9);
  assert.equal(effectiveOptions({ lineHeight: 2.2 }, 'general').lineHeight, 2.2);
  assert.equal(effectiveOptions({}, 'paper').lineHeight, 1.9);
  assert.equal(effectiveOptions({}, 'gb').lineHeight, GB_LINE_HEIGHT);
  // 即便调用方误传 GB 行距，有效值仍是模板固定值（服务端会先拒绝该请求）
  assert.throws(() => effectiveOptions({ lineHeight: 2 }, 'gb'), { status: 400 });
});

// ---------- frontmatter 覆盖与类型策略联动（防 GB 绕过 / 回显反映 FM） ----------

test('frontmatterOverrides 映射 kebab/camel 字段与 enable/disable 功能名', () => {
  assert.deepEqual(frontmatterOverrides({ theme: 'minimal', 'number-scheme': 'cjk' }), { theme: 'minimal', numberScheme: 'cjk' });
  assert.deepEqual(frontmatterOverrides({ fontSize: 12, lineHeight: 2.1 }), { fontSize: 12, lineHeight: 2.1 });
  assert.deepEqual(frontmatterOverrides({ enable: ['landscape', 'toc'] }), { landscape: true, toc: true });
  assert.deepEqual(frontmatterOverrides({ disable: ['outline'] }), { outline: false });
  assert.deepEqual(frontmatterOverrides({ 未知字段: 1 }), {}, '无关元数据被忽略');
});

test('assertOptionsAllowed 把 frontmatter 覆盖与显式覆盖同等约束', () => {
  const bad = (opts, type, fm) => assert.throws(() => assertOptionsAllowed(opts, type, fm), { status: 400 });
  bad({}, 'gb', frontmatterOverrides({ 'font-size': 12 }));
  bad({}, 'gb', frontmatterOverrides({ enable: ['landscape'] }));
  bad({}, 'gb', frontmatterOverrides({ theme: 'elegant' }));
  bad({}, 'general', frontmatterOverrides({ theme: 'gb' }));
  assert.doesNotThrow(() => assertOptionsAllowed({}, 'general', frontmatterOverrides({ theme: 'minimal', 'number-scheme': 'cjk' })));
  assert.doesNotThrow(() => assertOptionsAllowed({}, 'gb', frontmatterOverrides({ toc: true })));
});

test('policyForType 回显生效值（含 frontmatter），不再灌默认', () => {
  const fromFm = policyForType('general', { theme: 'minimal', numberScheme: 'cjk', numbering: 'force', toc: true });
  assert.equal(fromFm.controls.theme.fixedValue, 'minimal');
  assert.equal(fromFm.controls.numberScheme.fixedValue, 'cjk');
  assert.equal(fromFm.controls.toc.fixedValue, true);
  assert.equal(fromFm.fixed.theme, 'minimal');
  assert.equal(policyForType('general').controls.theme.fixedValue, 'elegant');
});

test('effectiveOptions 反映 frontmatter，且显式优先', () => {
  const fm = { theme: 'minimal', 'font-size': 12 };
  assert.equal(effectiveOptions({}, 'general', fm).theme, 'minimal');
  assert.equal(effectiveOptions({}, 'general', fm).fontSize, 12);
  assert.equal(effectiveOptions({ theme: 'elegant' }, 'general', fm).theme, 'elegant');
  assert.throws(() => effectiveOptions({}, 'gb', { 'line-height': 2 }), { status: 400 });
});


test('页面方向在普通类型可切换、国标锁定，生效值可从文档继承并显式覆盖', () => {
  for (const type of ['', 'general', 'paper', 'skill']) {
    const control = policyForType(type, { landscape: true }).controls.landscape;
    assert.equal(control.available, true);
    assert.equal(control.fixedValue, true);
  }
  assert.equal(policyForType('gb').controls.landscape.available, false);
  assert.equal(normalizeSelections({ landscape: 'true' }, 'gb').landscape, '');
  assert.equal(effectiveOptions({}, 'general', { landscape: true }).landscape, true);
  assert.equal(effectiveOptions({ landscape: false }, 'general', { landscape: true }).landscape, false);
});

test('通用文档策略默认中文编号，并保留有效配置覆盖', () => {
  assert.equal(policyForType('general').controls.numberScheme.fixedValue, 'cjk');
  assert.equal(policyForType('general', {numberScheme:'arabic'}).controls.numberScheme.fixedValue, 'arabic');
  assert.equal(policyForType('paper').controls.numberScheme.fixedValue, 'arabic');
});
