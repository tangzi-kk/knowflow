import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('./') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const typescriptUrl = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(typescriptUrl)) return nextResolve(typescriptUrl.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  containerDefaultTag,
  DEFAULT_INPUT_DIR,
  hasExemptionFlag,
  isAlwaysProtectedPath,
  isConflictCopy,
  isProtectedDocumentPath,
  isScatterDropPath,
  isUntitledDraft,
} = await import('../src/vaultStructure.ts');

const {
  CLOSED_TAGS,
  DEFAULT_DOMAINS,
  DEFAULT_TYPES,
  isValidDomain,
  isValidType,
  loadDictionary,
} = await import('../src/dictionary.ts');

const {
  findTombstoneByDocumentId,
  loadTombstoneCodes,
  loadTombstones,
  recordTombstone,
} = await import('../src/tombstoneRegistry.ts');

const {
  captureAuditLogs,
  captureSaveLogs,
  logAuditEvent,
  logSaveEvent,
} = await import('../src/saveLogger.ts');

const {
  computeBodyFingerprint,
  findDuplicateCanonicalDocument,
} = await import('../src/deduplication.ts');

const {
  commitKnowledgePlan,
  previewKnowledgeTargets,
} = await import('../src/encodingWorkflow.ts');

// --- 内存适配器辅助 ---
class MockAdapter {
  files = new Map();
  directories = new Set();

  async exists(path) {
    return this.directories.has(path) || this.files.has(path);
  }
  async mkdir(path) {
    this.directories.add(path);
  }
  async read(path) {
    const content = this.files.get(path);
    if (content === undefined) throw new Error(`File not found: ${path}`);
    return content;
  }
  async write(path, content) {
    this.files.set(path, content);
  }
}

// 1. SSOT: 七标签封闭固化与领域/类型字典
test('KnowFlow 4.6: Closed Tag & Open Domain/Type dictionary', async () => {
  assert.deepEqual([...CLOSED_TAGS], ['S', 'X', 'L', 'Z', 'Q', 'J', 'D']);
  assert.equal(isValidDomain('开发'), true);
  assert.equal(isValidDomain('媒体'), true);
  assert.equal(isValidDomain('私自创造的非法领域'), false);

  assert.equal(isValidType('文稿'), true);
  assert.equal(isValidType('SOP'), true);
  assert.equal(isValidType('未知类型'), false);

  const adapter = new MockAdapter();
  await adapter.write('.feishu-sync/dictionary.json', JSON.stringify({
    domains: ['开发', '媒体', '区块链'],
    types: ['SOP', '白皮书'],
  }));
  const customDict = await loadDictionary(adapter);
  assert.equal(isValidDomain('区块链', customDict), true);
  assert.equal(isValidType('白皮书', customDict), true);
  assert.equal(isValidDomain('运营', customDict), false);
});

// 2. 新增文件防御与路径收拢
test('KnowFlow 4.6: Scatter drop detection & untitled draft quarantine', () => {
  assert.equal(DEFAULT_INPUT_DIR, '0️⃣输入/💡碎片输入_闪念');

  // 散落路径拦截（根目录或非法一级入口）
  assert.equal(isScatterDropPath('未命名.md'), true);
  assert.equal(isScatterDropPath('新笔记.md'), true);
  assert.equal(isScatterDropPath('临时文件夹/新笔记.md'), true);
  assert.equal(isScatterDropPath('AGENTS.md'), false); // 根目录保护文件不拦截
  assert.equal(isScatterDropPath('0️⃣输入/未命名.md'), true); // 散落在0️⃣输入根级直接拦截
  assert.equal(isScatterDropPath('1️⃣📚知识池/未命名.md'), true); // 散落在知识池根级直接拦截
  assert.equal(isScatterDropPath('0️⃣输入/💡碎片输入_闪念/新笔记.md'), false);
  assert.equal(isScatterDropPath('2️⃣输出/🧩 项目/测试.md'), false);
  assert.equal(isScatterDropPath('🧭导引/导引指南.md'), false);
  assert.equal(isScatterDropPath('3️⃣附件文件/图片.png'), false);

  // 容器默认标签
  assert.equal(containerDefaultTag('0️⃣输入/💡碎片输入_闪念/笔记.md'), 'S');
  assert.equal(containerDefaultTag('2️⃣输出/🧩 项目/笔记.md'), 'X');
  assert.equal(containerDefaultTag('2️⃣输出/📚 经验/笔记.md'), 'J');
  assert.equal(containerDefaultTag('2️⃣输出/🛠 方法/笔记.md'), 'L');
  assert.equal(containerDefaultTag('2️⃣输出/💡观点/笔记.md'), 'Q');
  assert.equal(containerDefaultTag('1️⃣📚知识池/🔵工作_正财/笔记.md'), 'Z');

  // 未命名静默期
  assert.equal(isUntitledDraft('未命名'), true);
  assert.equal(isUntitledDraft('未命名 1'), true);
  assert.equal(isUntitledDraft('Untitled'), true);
  assert.equal(isUntitledDraft('Untitled 2'), true);
  assert.equal(isUntitledDraft('实质笔记标题', ''), true); // 空内容
  assert.equal(isUntitledDraft('实质笔记标题', '有内容正文'), false);
});

// 3. 防第三方插件死循环生殖与白名单
test('KnowFlow 4.6: Whitelist extensions and exemption flag', () => {
  // 画板与白板扩展名免死
  assert.equal(isAlwaysProtectedPath('0️⃣输入/白板.canvas'), true);
  assert.equal(isProtectedDocumentPath('0️⃣输入/白板.canvas'), true);
  assert.equal(isAlwaysProtectedPath('0️⃣输入/绘图.excalidraw.md'), true);
  assert.equal(isAlwaysProtectedPath('0️⃣输入/Excalidraw/图.md'), true);

  // 多端同步冲突副本熔断
  assert.equal(isConflictCopy('笔记 (1).md'), true);
  assert.equal(isConflictCopy('笔记_conflict.md'), true);
  assert.equal(isConflictCopy('笔记 副本.md'), true);
  assert.equal(isAlwaysProtectedPath('0️⃣输入/笔记 (1).md'), true);
  assert.equal(isAlwaysProtectedPath('0️⃣输入/正常笔记.md'), false);

  // 豁免标记
  assert.equal(hasExemptionFlag({ 豁免标记: true }), true);
  assert.equal(hasExemptionFlag({ 豁免: 'true' }), true);
  assert.equal(hasExemptionFlag({ exempt: true }), true);
  assert.equal(hasExemptionFlag({}), false);
  assert.equal(hasExemptionFlag(null), false);
});

// 4. 墓碑持久化锁定（废号绝不回收）
test('KnowFlow 4.6: Tombstone permanent locking', async () => {
  const adapter = new MockAdapter();
  assert.deepEqual(await loadTombstones(adapter), []);

  await recordTombstone(adapter, {
    code: '26_1030_J_01_a1',
    shortCode: 'J01.a1',
    documentId: '11111111-2222-4333-8444-555555555555',
    originalPath: '0️⃣输入/废弃文档.md',
    deletedAt: '2026-10-30T10:00:00.000Z',
  });

  const codes = await loadTombstoneCodes(adapter);
  assert.equal(codes.has('26_1030_J_01_a1'), true);
  assert.equal(codes.has('J01.a1'), true);
  assert.equal(codes.has('26_1030_J_01_a2'), false);

  const found = await findTombstoneByDocumentId(adapter, '11111111-2222-4333-8444-555555555555');
  assert.equal(found?.code, '26_1030_J_01_a1');
  assert.equal(found?.shortCode, 'J01.a1');
});

// 5. 日志抓取与保存（save.log / audit.log）
test('KnowFlow 4.6: Save and audit logging capture', async () => {
  const adapter = new MockAdapter();
  await logSaveEvent(adapter, {
    action: 'file-created',
    path: '0️⃣输入/💡碎片输入_闪念/闪念1.md',
    bytes: 42,
  });
  await logAuditEvent(adapter, {
    kind: 'tombstone',
    action: 'lock',
    path: '0️⃣输入/删除文档.md',
    status: 'committed',
    details: '长编码锁定',
  });

  const saveLogs = await captureSaveLogs(adapter);
  assert.match(saveLogs, /\[SAVE:SUCCESS\] \[file-created\] \[0️⃣输入\/💡碎片输入_闪念\/闪念1\.md\] \[42B\]/);

  const auditLogs = await captureAuditLogs(adapter);
  assert.match(auditLogs, /\[AUDIT:COMMITTED\] \[tombstone:lock\]/);
});

// 6. 特征指纹与去重认领
test('KnowFlow 4.6: Deduplication fingerprint matching', async () => {
  const body1 = '# 读后感\n这是一本非常深刻的关于阿德勒心理学的书籍，讨论了共同体感觉与自我接纳。';
  const body2 = '# 读后感\n这是一本非常深刻的关于阿德勒心理学的书籍，讨论了共同体感觉与自我接纳。';
  const fp1 = computeBodyFingerprint(body1);
  const fp2 = computeBodyFingerprint(body2);
  assert.equal(fp1, fp2);

  const mockApp = {
    vault: {
      getMarkdownFiles() {
        return [
          {
            path: '1️⃣📚知识池/Z01.a1 · 被讨厌的勇气.md',
            name: 'Z01.a1 · 被讨厌的勇气.md',
            basename: 'Z01.a1 · 被讨厌的勇气',
            extension: 'md',
          },
        ];
      },
      async read(file) {
        if (file.path.includes('被讨厌的勇气')) {
          return `---\n标签: Z\n编码: 26_1030_Z_01_a1\nfeishu_id: doccn12345\n---\n${body1}`;
        }
        return '';
      },
    },
  };

  // 通过外部 ID 匹配
  const dupById = await findDuplicateCanonicalDocument(
    mockApp,
    '0️⃣输入/新建.md',
    `---\nfeishu_id: doccn12345\n---\n测试内容`,
  );
  assert.notEqual(dupById, null);
  assert.equal(dupById?.canonicalPath, '1️⃣📚知识池/Z01.a1 · 被讨厌的勇气.md');
  assert.equal(dupById?.matchType, 'external_id');

  // 通过标题 + 正文指纹匹配
  const dupByFp = await findDuplicateCanonicalDocument(
    mockApp,
    '0️⃣输入/被讨厌的勇气.md',
    `---\n---\n${body2}`,
  );
  assert.notEqual(dupByFp, null);
  assert.equal(dupByFp?.canonicalPath, '1️⃣📚知识池/Z01.a1 · 被讨厌的勇气.md');
  assert.equal(dupByFp?.matchType, 'fingerprint');
});

// 7. Aliases 双链别名自动注入与输入路径自愈
test('KnowFlow 4.6: Aliases preservation and relative path self-healing', async () => {
  const directory = { path: '0️⃣输入', name: '0️⃣输入', children: [] };
  const initialContent = '---\n标签: S\n日期: 2026-10-30\n状态: 收集\n---\n# 原始标题内容\n';
  const file = {
    path: '0️⃣输入/原始标题.md',
    name: '原始标题.md',
    basename: '原始标题',
    extension: 'md',
    parent: directory,
    content: initialContent,
  };
  directory.children.push(file);

  const mockAdapter = new MockAdapter();
  const mockApp = {
    vault: {
      adapter: mockAdapter,
      getAbstractFileByPath(p) {
        if (p === file.path) return file;
        return null;
      },
      getMarkdownFiles() {
        return [file];
      },
      async read(f) {
        return f.content;
      },
    },
  };

  const plan = await previewKnowledgeTargets(mockApp, [file.path], {
    kind: 'file',
    depth: 'direct',
    mode: 'organize',
  });

  assert.equal(plan.items.length, 1);
  const item = plan.items[0];
  // 注入 aliases 确保原纯净标题保留
  assert.match(item.newContent, /aliases:\s*\n\s*-\s*原始标题/);
  // 自愈输入路径
  assert.match(item.newContent, /输入:\s*0️⃣输入\/S\d{2}\.a1\s*·\s*原始标题/);
});

// 8. 跨区跃迁重新审计与旧号入墓碑
test('KnowFlow 4.6: Cross-area transition re-audits tag and retires old code', async () => {
  const directory = { path: '2️⃣输出/🧩 项目', name: '🧩 项目', children: [] };
  const initialContent = '---\n标签: S\n编码: 26_1030_S_01_a1\n短编码: S01.a1\n日期: 2026-10-30\n文档ID: 22222222-3333-4444-8555-666666666666\n状态: 整理中\n---\n# 我的新项目\n';
  const file = {
    path: '2️⃣输出/🧩 项目/S01.a1 · 我的新项目.md',
    name: 'S01.a1 · 我的新项目.md',
    basename: 'S01.a1 · 我的新项目',
    extension: 'md',
    parent: directory,
    content: initialContent,
  };
  directory.children.push(file);

  const mockAdapter = new MockAdapter();
  const mockApp = {
    vault: {
      adapter: mockAdapter,
      getAbstractFileByPath(p) {
        if (p === file.path) return file;
        return null;
      },
      getMarkdownFiles() {
        return [file];
      },
      async read(f) {
        return f.content;
      },
    },
  };

  const plan = await previewKnowledgeTargets(mockApp, [file.path], {
    kind: 'file',
    depth: 'direct',
    mode: 'auto',
    crossAreaPaths: [file.path],
  });

  assert.equal(plan.items.length, 1);
  const item = plan.items[0];
  // 标签由 S 重审为 X
  assert.match(item.newContent, /标签:\s*X/);
  // 分配新的 X 编码
  assert.match(item.newContent, /编码:\s*26_1030_X_01_a1/);
  assert.match(item.newContent, /短编码:\s*X01\.a1/);
  assert.equal(item.newPath, '2️⃣输出/🧩 项目/X01.a1 · 我的新项目.md');
  // 旧编号写入墓碑
  const tombstones = await loadTombstones(mockAdapter);
  assert.equal(tombstones.some((t) => t.code === '26_1030_S_01_a1'), true);
});

// 9. 误删短编码防御：自愈找回短编码
test('KnowFlow 4.6: Misdeleted short-code auto-healing', async () => {
  const directory = { path: '0️⃣输入/💡碎片输入_闪念', name: '💡碎片输入_闪念', children: [] };
  // 用户误将文件名改成纯标题，但 YAML 保留短编码
  const fileContent = '---\n标签: J\n短编码: J01.a1\n日期: 2026-10-30\n状态: 整理中\n---\n# 学习笔记\n';
  const file = {
    path: '0️⃣输入/💡碎片输入_闪念/学习笔记.md',
    name: '学习笔记.md',
    basename: '学习笔记',
    extension: 'md',
    parent: directory,
    content: fileContent,
  };
  directory.children.push(file);

  const mockAdapter = new MockAdapter();
  const mockApp = {
    vault: {
      adapter: mockAdapter,
      getAbstractFileByPath(p) {
        if (p === file.path) return file;
        return null;
      },
      getMarkdownFiles() {
        return [file];
      },
      async read(f) {
        return f.content;
      },
    },
  };

  const plan = await previewKnowledgeTargets(mockApp, [file.path], {
    kind: 'file',
    depth: 'direct',
    mode: 'auto',
  });

  assert.equal(plan.items.length, 1);
  const item = plan.items[0];
  // 自动从短编码恢复长编码并补回短编码文件名前缀
  assert.equal(item.newPath, '0️⃣输入/💡碎片输入_闪念/J01.a1 · 学习笔记.md');
  assert.match(item.newContent, /编码:\s*26_1030_J_01_a1/);
  assert.match(item.newContent, /aliases:\s*\n\s*-\s*学习笔记/);
});
