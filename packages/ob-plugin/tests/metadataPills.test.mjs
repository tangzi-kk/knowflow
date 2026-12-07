import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const compiledDirectory = await mkdtemp(path.join(tmpdir(), 'metadata-pills-test-'));

after(async () => {
  await rm(compiledDirectory, { recursive: true, force: true });
});

const source = (await readFile(path.resolve(testDirectory, '../src/metadataPills.ts'), 'utf8'))
  .replace(/import \{ Menu, Notice, TFile \} from 'obsidian';\r?\n/, 'const Menu = class {}; const Notice = class {}; const TFile = class {};\n')
  .replace(
    /import \{ TAG_NAMES, type Tag \} from '@sync\/shared';\r?\n/,
    `const TAG_NAMES = { S: '📥收集', X: '🎯项目', L: '🌳领域', Z: '📚资源', Q: '💡灵感', J: '🛠️技能', D: '🪧导引' };\n`,
  )
  .replace(/import \{ openClearEncodingPanel, openTagAssignmentPanel, isProtectedPath \} from '\.\/encodingUi\.js';\r?\n/, 'const openClearEncodingPanel = () => {}; const openTagAssignmentPanel = async () => {}; const isProtectedPath = () => false;\n');

const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;

const modulePath = path.join(compiledDirectory, 'metadataPills.js');
await writeFile(modulePath, compiled);

const { buildMetadataPillModel, stripEncodingFromPath } = await import(pathToFileURL(modulePath).href);

test('stripEncodingFromPath removes trailing document filename and keeps folder path', () => {
  assert.equal(
    stripEncodingFromPath('🧭导引/导引规范架构/知识库规范/知识库 · 规范/P2_通道与端适配/Obsidian 插件规范/KnowFlow'),
    '🧭导引 / 导引规范架构 / 知识库规范 / 知识库 · 规范 / P2_通道与端适配 / Obsidian 插件规范',
  );
  assert.equal(stripEncodingFromPath('S02.a2b1 · 丙子'), '丙子');
});

test('buildMetadataPillModel formats user custom 6-zone layout without shortCode', () => {
  const model = buildMetadataPillModel({
    编码: '26_1207_D_216',
    短编码: 'D216',
    日期: '2026-12-07',
    状态: '有效',
    关联人物: ['@时伴', '知伴'],
    关键词: ['#KnowFlow', 'Obsidian'],
    输入: '🧭导引/导引规范架构/知识库规范/知识库 · 规范/P2_通道与端适配/Obsidian 插件规范/KnowFlow',
    标签: '#🪧D_导引',
    评分_显示: '#🌟🌟🌟🌟🌟',
  });

  assert.equal(model.longCode, '26_1207_D_216');
  assert.equal(model.date, '2026-12-07');
  assert.equal(model.isValidStatus, true);
  assert.deepEqual(model.people, ['@时伴', '@知伴']);
  assert.deepEqual(model.keywords, ['#KnowFlow', '#Obsidian']);
  assert.equal(model.shortPath, 'Obsidian 插件规范');
  assert.equal(model.cleanPath, '🧭导引 / 导引规范架构 / 知识库规范 / 知识库 · 规范 / P2_通道与端适配 / Obsidian 插件规范');
  assert.equal(model.tagLabel, '🪧 D · 导引');
  assert.equal(model.ratingLabel, '🌟🌟🌟🌟🌟');
  assert.equal('shortCode' in model, false);

  const archived = buildMetadataPillModel({ 状态: '已归档' });
  assert.equal(archived.isValidStatus, false);
});
