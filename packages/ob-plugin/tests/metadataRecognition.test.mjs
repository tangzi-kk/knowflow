import assert from 'node:assert/strict';
import test from 'node:test';

const { buildAutomaticMetadata } = await import('../src/metadataRecognition.ts');

test('automatic metadata uses the Feishu knowledge-base mapping for a local path', () => {
  const result = buildAutomaticMetadata({
    path: '1️⃣🗃知识池/🔵工作_正财/S08 · AI 编程/文档.md',
    title: 'KnowFlow 同步项目迭代验收',
    body: '项目需求、里程碑、交付和迭代记录。',
    frontmatter: {},
    mapping: {
      generatedAt: '2026-08-05T00:00:00.000Z',
      spaceId: 'space',
      topNodes: [],
      mappings: [
        {
          obPath: '1️⃣🗃知识池/🔵工作_正财',
          feishuNodeToken: 'node',
          feishuTitle: '🔵 工作_正财',
        },
        {
          obPath: '1️⃣🗃知识池/🔵工作_正财/S08 · AI 编程',
          feishuNodeToken: 's08',
          feishuTitle: 'S08 · AI 编程',
        },
      ],
    },
  });

  assert.equal(result.索引_知识库, '正财');
  assert.equal(result.索引_颜色, '#📂索引/🎨颜色索引/🔵蓝色工作');
  assert.ok(Array.isArray(result.关键词));
  assert.ok(result.关键词.includes('项目'));
  assert.match(String(result.概述), /项目需求/);
});

test('existing metadata is never overwritten by automatic inference', () => {
  const result = buildAutomaticMetadata({
    path: '1️⃣🗃知识池/🔵工作_正财/文档.md',
    title: '项目需求',
    body: '项目交付。',
    frontmatter: {
      关键词: ['用户已有关键词'],
      概述: '用户已有概述',
      索引_知识库: '偏财',
      索引_颜色: '#📂索引/🎨颜色索引/🟡黄色社交',
    },
  });

  assert.equal(result.关键词, undefined);
  assert.equal(result.概述, undefined);
  assert.equal(result.索引_知识库, undefined);
  assert.equal(result.索引_颜色, undefined);
});
