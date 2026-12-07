import test from 'node:test';
import assert from 'node:assert/strict';

import { metadataHash } from '../../shared/src/hash.ts';
import {
  MAPPING_FILE,
  rebaseMappingPaths,
} from '../src/metadataMapping.ts';

function makeApp(initial) {
  const files = new Map([[MAPPING_FILE, JSON.stringify(initial)]]);
  return {
    files,
    vault: {
      adapter: {
        async exists(path) { return files.has(path); },
        async read(path) { return files.get(path); },
        async write(path, content) { files.set(path, content); },
        async mkdir() {},
      },
    },
  };
}

test('rebasing a renamed folder also records the successful Feishu title', async () => {
  const app = makeApp({
    generatedAt: 'old',
    spaceId: 'space',
    topNodes: [],
    mappings: [
      { obPath: '0️⃣输入/容器', feishuNodeToken: 'node-1', feishuTitle: '旧名称' },
      { obPath: '0️⃣输入/容器/子目录', feishuNodeToken: 'node-2', feishuTitle: '子目录' },
    ],
  });

  await rebaseMappingPaths(app, [{
    oldPath: '0️⃣输入/容器',
    newPath: '0️⃣输入/S01 · 新名称',
    feishuTitle: 'S01 · 新名称',
  }]);

  const cache = JSON.parse(app.files.get(MAPPING_FILE));
  assert.equal(cache.mappings[0].obPath, '0️⃣输入/S01 · 新名称');
  assert.equal(cache.mappings[0].feishuTitle, 'S01 · 新名称');
  assert.equal(cache.mappings[1].obPath, '0️⃣输入/S01 · 新名称/子目录');
  assert.equal(cache.mappings[1].feishuTitle, '子目录');
});

test('metadata hash is stable for reordered arrays and changes for encoding edits', () => {
  const first = metadataHash({ 编码: '26_0805_X_01_a1', 关键词: ['项目', '迭代'] });
  const reordered = metadataHash({ 编码: '26_0805_X_01_a1', 关键词: ['迭代', '项目'] });
  const changed = metadataHash({ 编码: '26_0805_X_02_a1', 关键词: ['项目', '迭代'] });
  assert.equal(first, reordered);
  assert.notEqual(first, changed);
});
