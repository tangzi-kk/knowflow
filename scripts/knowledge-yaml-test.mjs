import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assembleFile,
  calloutXmlToMeta,
  convertRawCalloutsInMarkdown,
  convertRawCalloutsInNote,
  convertRawGridsInMarkdown,
  inspectFrontmatter,
  metaToCalloutXml,
} from '../packages/shared/dist/index.js';

test('strict frontmatter inspection distinguishes absent valid and invalid YAML', () => {
  const absent = inspectFrontmatter('# 无头部\n');
  assert.equal(absent.status, 'none');
  assert.equal(absent.body, '# 无头部\n');

  const valid = inspectFrontmatter('---\n标签: S\n---\n正文\n');
  assert.equal(valid.status, 'valid');
  assert.equal(valid.frontmatter?.标签, 'S');
  assert.equal(valid.body, '正文\n');

  const invalid = inspectFrontmatter('---\n标签: [\n---\n正文\n');
  assert.equal(invalid.status, 'invalid');
  assert.match(invalid.error ?? '', /flow (?:sequence|collection)|YAML/i);
});

test('BOM and CRLF survive a valid knowledge metadata rewrite', () => {
  const original = '\uFEFF---\r\n标签: S\r\n---\r\n正文\r\n';
  const inspected = inspectFrontmatter(original);
  assert.equal(inspected.status, 'valid');
  assert.equal(inspected.hasBom, true);
  assert.equal(inspected.lineEnding, '\r\n');

  const rewritten = assembleFile(
    { ...inspected.frontmatter, 编码: '26_0726_S_01_a1', 短编码: 'S01.a1' },
    inspected.body,
    { hasBom: inspected.hasBom, lineEnding: inspected.lineEnding },
  );
  assert.equal(rewritten.startsWith('\uFEFF---\r\n'), true);
  assert.equal(rewritten.includes('\n') && !rewritten.replaceAll('\r\n', '').includes('\n'), true);
  assert.equal(rewritten.endsWith('正文\r\n'), true);
});

test('new YAML output contains the complete metadata contract', () => {
  const parsed = inspectFrontmatter(assembleFile({ feishu_id: 'node', feishu_doc_id: 'doc' }, '# 正文'));
  assert.equal(parsed.status, 'valid');
  for (const field of [
    '协议版本', '标签', '编码', '短编码', '输入', '日期', '日期索引', '关键词', '概述',
    '评分', '评分_显示', '状态', '索引_知识库', '索引_颜色', '索引_操作&反馈',
    '索引_块', '索引_风险', '关联项目', '关联文档', '关联人物',
  ]) {
    assert.ok(Object.hasOwn(parsed.frontmatter ?? {}, field), `missing YAML field: ${field}`);
  }
});

test('Feishu metadata callout round-trips all human fields without leaking XML', () => {
  const input = {
    协议版本: 1,
    文档ID: '11469ce3-8a7e-46d8-82c0-5cd3f9291c22',
    标签: 'X',
    编码: '26_0805_X_02_a1',
    短编码: 'X02.a1',
    状态: '收集',
    概述: '包含 < 和 & 的概述',
    关键词: ['项目', '互通'],
    日期: '2026-08-05',
    日期索引: ['2026-Q3'],
    评分: 3,
    评分_显示: '🌟🌟🌟·实践',
    索引_知识库: '正财',
    索引_颜色: '工作',
    '索引_操作&反馈': ['规划', '初稿'],
    索引_块: ['具象', '简单'],
    索引_风险: ['知识'],
    关联项目: ['KnowFlow'],
    关联文档: ['格式规范'],
    关联人物: ['测试用户'],
  };
  const xml = metaToCalloutXml(input);
  assert.match(xml, /KnowFlow 元数据/);
  assert.match(xml, /系统信息/);
  assert.match(xml, /&lt; 和 &amp; 的概述/);
  assert.equal(xml.includes('< 和 & 的概述'), false);
  const output = calloutXmlToMeta(xml);
  assert.equal(output.标签, 'X');
  assert.deepEqual(output.关键词, ['项目', '互通']);
  assert.deepEqual(output['索引_操作&反馈'], ['规划', '初稿']);
  assert.deepEqual(output.关联人物, ['测试用户']);
  assert.equal(output.概述, '包含 < 和 & 的概述');
  assert.equal(output.文档ID, input.文档ID);
});

test('multi-modal YAML inspection extracts fenced codeblock frontmatter and normalizes to Scheme A standard frontmatter', () => {
  const realVaultSample = [
    '# L16.a1 · 个人工作伙伴系统设计（时伴 + 6 伙伴）',
    '',
    '```yaml',
    '---',
    '协议版本: 1',
    '文档ID: "562f5f41-1f21-4bca-a562-33be8ce5f11e"',
    '标签: "#🌐L_领域"',
    '编码: 26_0830_L_16_a1',
    '短编码: L16.a1',
    '来源: "2️⃣输出/石柯然小队"',
    '日期: "2026-08-30"',
    '日期索引: "#周日"',
    '关键词: ["#个人工作伙伴系统设计", "#时伴"]',
    '评分: "#3"',
    '状态: "#进行中"',
    '索引_操作: "#想法"',
    '索引_反馈: "#初稿"',
    '飞书记录ID: "EwnPwKMxFiPO0NkuPSvcIWIjn7f"',
    '---',
    '```',
    '',
    '正文段落内容',
  ].join('\n');

  const inspected = inspectFrontmatter(realVaultSample);
  assert.equal(inspected.status, 'valid');
  assert.equal(inspected.frontmatter?.标签, 'L');
  assert.equal(inspected.frontmatter?.输入, '2️⃣输出/石柯然小队');
  assert.equal(inspected.frontmatter?.feishu_id, 'EwnPwKMxFiPO0NkuPSvcIWIjn7f');
  assert.equal(inspected.frontmatter?.状态, '整理中');
  assert.equal(inspected.frontmatter?.评分, 3);
  assert.deepEqual(inspected.frontmatter?.日期索引, ['#周日']);
  assert.deepEqual(inspected.frontmatter?.['索引_操作&反馈'], ['想法', '初稿']);
  assert.equal('飞书记录ID' in (inspected.frontmatter ?? {}), false);
  assert.equal('来源' in (inspected.frontmatter ?? {}), false);

  // 方案 A：保存时在第 0 行写入标准 --- Frontmatter，去除 ```yaml 代码块包裹，且保留原 # 标题于正文首行
  const saved = assembleFile(inspected.frontmatter ?? {}, inspected.body);
  assert.equal(saved.startsWith('---\n协议版本: 1\n'), true);
  assert.equal(saved.includes('```yaml'), false);
  assert.match(saved, /\n---\n\n# L16\.a1 · 个人工作伙伴系统设计（时伴 \+ 6 伙伴）\n\n正文段落内容$/);
});

test('raw metadata callout becomes a metadata card and keeps every line', () => {
  const md = [
    '正文前',
    '<callout emoji="📋">',
    '**元数据-精简**',
    '- 标签：🪧D_导引',
    '- **状态**：已消化',
    '**系统信息**',
    '- 编码：26_1027_D_35',
    '</callout>',
    '正文后',
  ].join('\n');
  const result = convertRawCalloutsInMarkdown(md);
  assert.equal(result.converted, 1);
  assert.equal(result.metadata, 1);
  assert.equal(result.content, [
    '正文前',
    '',
    '> [!metadata]+ 📋 元数据-精简 · 系统信息',
    '> - 标签：🪧D_导引',
    '> - **状态**：已消化',
    '> **系统信息**',
    '> - 编码：26_1027_D_35',
    '',
    '正文后',
  ].join('\n'));
});

test('raw markdown body callout keeps blank lines, headings and nested quotes', () => {
  const md = '<callout emoji="💡" background-color="medium-red">\n## 小标题\n\n- [[双链]]\n> 引用\n</callout>\n';
  const result = convertRawCalloutsInMarkdown(md);
  assert.equal(result.converted, 1);
  assert.equal(result.metadata, 0);
  assert.equal(result.content, '> [!warning] 💡\n> ## 小标题\n>\n> - [[双链]]\n>> 引用\n');
});

test('raw HTML callout is flattened to quoted text lines with default tip type', () => {
  const md = '<callout emoji="✅"><p>第一段 <b>粗</b></p><ul><li>条目</li></ul></callout>';
  const result = convertRawCalloutsInMarkdown(md);
  assert.equal(result.content, '> [!tip] ✅\n> 第一段 粗\n> 条目');
});

test('callouts inside code fences or inline code are left untouched', () => {
  const md = [
    '```xml',
    '<callout emoji="💡">',
    '代码',
    '</callout>',
    '```',
    '行内 `<callout emoji="x">a</callout>` 示例',
  ].join('\n');
  const result = convertRawCalloutsInMarkdown(md);
  assert.equal(result.converted, 0);
  assert.equal(result.skipped.inCode, 2);
  assert.equal(result.content, md);
});

test('raw callout conversion is idempotent', () => {
  const md = 'A\n<callout emoji="🎯">\n目标\n</callout>\nB\n';
  const first = convertRawCalloutsInMarkdown(md);
  assert.equal(first.converted, 1);
  assert.equal(first.content, 'A\n\n> [!tip] 🎯\n> 目标\n\nB\n');
  const second = convertRawCalloutsInMarkdown(first.content);
  assert.equal(second.converted, 0);
  assert.equal(second.content, first.content);
});

test('unclosed and nested callouts keep their original text', () => {
  const unclosed = '<callout emoji="❌">\n没有闭合\n';
  const a = convertRawCalloutsInMarkdown(unclosed);
  assert.equal(a.content, unclosed);
  assert.equal(a.skipped.unclosed, 1);

  const nested = '<callout emoji="1">\n外\n<callout emoji="2">\n内\n</callout>\n</callout>\n';
  const b = convertRawCalloutsInMarkdown(nested);
  assert.equal(b.content, nested);
  assert.equal(b.skipped.nested, 1);
});

test('note-level conversion never touches frontmatter and preserves CRLF', () => {
  const note = '---\r\n概述: "<callout>"\r\n---\r\n<callout emoji="💡">\r\n提示\r\n</callout>\r\n';
  const result = convertRawCalloutsInNote(note);
  assert.equal(result.converted, 1);
  assert.equal(result.content, '---\r\n概述: "<callout>"\r\n---\r\n> [!tip] 💡\r\n> 提示\r\n');
});

test('raw grid conversion transforms standard 2-column Cornell layout to native Obsidian callout', () => {
  const md = [
    '正文前',
    '<grid>',
    '<column width-ratio="0.200000">',
    '**★闪记（要点｜总计）**',
    '- **要点1**',
    '',
    '  - 核心内容',
    '**总计：**总结内容',
    '</column>',
    '<column width-ratio="0.800000">',
    '# 详细正文',
    '第一段正文',
    '',
    '## 二级标题',
    '第二段正文',
    '</column>',
    '</grid>',
    '正文后',
  ].join('\n');

  const result = convertRawGridsInMarkdown(md);
  assert.equal(result.converted, 1);
  assert.equal(result.content.includes('<grid>'), false);
  assert.equal(result.content.includes('</column>'), false);
  assert.equal(result.content.includes('> [!cornell-37]'), true);
  assert.equal(result.content.includes('>> [!cue] ★闪记（要点｜总计）'), true);
  assert.equal(result.content.includes('>> [!note] 详细正文'), true);
  // 验证 callout 内部空行带 >> 前缀，不中断引用
  assert.equal(result.content.includes('\n>>\n'), true);
});

test('raw grid conversion converts HTML tags and nested callouts inside columns', () => {
  const md = [
    '<grid>',
    '<column width-ratio="0.200000">',
    '<p><b>★闪记（本区定位）</b></p>',
    '<p>说明文字</p>',
    '<hr/>',
    '<ul><li>条目一</li><li>条目二</li></ul>',
    '</column>',
    '<column width-ratio="0.800000">',
    '<callout emoji="🎯"><p><b>定位：</b>目标描述</p></callout>',
    '<p><b>正文段落</b></p>',
    '</column>',
    '</grid>',
  ].join('\n');

  const result = convertRawGridsInMarkdown(md);
  assert.equal(result.converted, 1);
  assert.equal(result.content.includes('<p>'), false);
  assert.equal(result.content.includes('<ul>'), false);
  assert.equal(result.content.includes('<callout'), false);
  assert.equal(result.content.includes('>> [!cue] ★闪记（本区定位）'), true);
  assert.equal(result.content.includes('>>> [!tip] 🎯'), true);
  assert.equal(result.content.includes('>>> **定位：**目标描述'), true);
});

test('convertRawCalloutsInMarkdown handles both callout and grid and is idempotent', () => {
  const md = [
    '<callout emoji="📋">',
    '**元数据-精简**',
    '- 标签：S',
    '</callout>',
    '',
    '<grid>',
    '<column width-ratio="0.200000">',
    '**★闪记**',
    '- 线索',
    '</column>',
    '<column width-ratio="0.800000">',
    '正文内容',
    '</column>',
    '</grid>',
  ].join('\n');

  const first = convertRawCalloutsInMarkdown(md);
  assert.equal(first.converted, 2);
  assert.equal(first.metadata, 1);
  assert.equal(first.grids, 1);
  assert.equal(first.content.includes('<callout'), false);
  assert.equal(first.content.includes('<grid>'), false);

  const second = convertRawCalloutsInMarkdown(first.content);
  assert.equal(second.converted, 0);
  assert.equal(second.content, first.content);
});
