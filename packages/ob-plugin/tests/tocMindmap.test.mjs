import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const compiledDirectory = await mkdtemp(path.join(tmpdir(), 'toc-mindmap-test-'));

after(async () => {
  await rm(compiledDirectory, { recursive: true, force: true });
});

const source = (await readFile(path.resolve(testDirectory, '../src/tocMindmap.ts'), 'utf8'))
  .replace(/import \{ MarkdownView, TFile \} from 'obsidian';\r?\n/, 'const MarkdownView = class {}; const TFile = class {};\n')
  .replace(/import \{ RangeSetBuilder \} from '@codemirror\/state';\r?\n/, 'const RangeSetBuilder = class {};\n')
  .replace(
    /import \{\s*[\s\S]*?\} from '@codemirror\/view';\r?\n/,
    'const Decoration = { line: () => ({}), replace: () => ({}), none: {} }; const EditorView = class { static scrollIntoView() { return {}; } }; const ViewPlugin = { fromClass: () => ({}) }; const WidgetType = class {};\n',
  );

const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;

const modulePath = path.join(compiledDirectory, 'tocMindmap.js');
await writeFile(modulePath, compiled);

const {
  extractHeadingsFromMarkdown,
  buildHeadingTree,
  layoutMindmapTree,
  renderMindmapSvg,
} = await import(pathToFileURL(modulePath).href);

test('extractHeadingsFromMarkdown skips YAML and code fences', () => {
  const md = `---
title: 测试文档
---

[TOC]

# 一、总览
\`\`\`bash
# 这不是标题
\`\`\`

## 1.1 [[内部链接|显示名]]
### **加粗小节**

> [!cornell-37]
>
>> [!note] 详细正文
>> ## 二、左右分栏标题
>> ### 2.1 分栏子标题`;

  const headings = extractHeadingsFromMarkdown(md);
  assert.deepEqual(headings.map(({ level, text }) => ({ level, text })), [
    { level: 1, text: '一、总览' },
    { level: 2, text: '1.1 显示名' },
    { level: 3, text: '加粗小节' },
    { level: 2, text: '二、左右分栏标题' },
    { level: 3, text: '2.1 分栏子标题' },
  ]);
  assert.ok(headings.every((h) => typeof h.line === 'number' && h.line > 0));
});

test('buildHeadingTree and renderMindmapSvg create nested nodes and edges', () => {
  const headings = [
    { level: 1, text: '一、准则' },
    { level: 2, text: '双轨编码' },
    { level: 2, text: '墓碑锁定' },
    { level: 1, text: '二、交互' },
  ];
  const tree = buildHeadingTree('KnowFlow', headings);
  assert.equal(tree.children.length, 2);
  assert.equal(tree.children[0].children.length, 2);

  const layout = layoutMindmapTree(tree);
  assert.equal(layout.nodes.length, 5);

  const svg = renderMindmapSvg(tree);
  assert.match(svg, /^<svg class="kf-toc-mindmap-svg"/);
  assert.match(svg, /data-heading="双轨编码"/);
  assert.match(svg, /class="kf-toc-mm-edge"/);
});
