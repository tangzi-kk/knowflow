/**
 * 同源特征指纹去重认领（Deduplication & Anti-Proliferation）。
 *
 * 针对第三方插件（如微信读书、剪藏工具）重放生成旧原名文档时的防死循环机制：
 * 通过前 1000 字符指纹或外部关联 ID（如书籍 ID、飞书 Token）比对；
 * 若 Vault 内已有对应编号正本，自动合并认领，绝不分配新编码，彻底熔断生殖循环。
 */
import { inspectFrontmatter } from '@sync/shared';
import { FILE_PREFIX_RE, SHORT_FILE_PREFIX_RE } from './knowledgeContract.js';

interface VaultFileLike {
  path: string;
  name: string;
  basename: string;
  extension: string;
}

interface VaultAppLike {
  vault: {
    getMarkdownFiles(): VaultFileLike[];
    read(file: VaultFileLike): Promise<string>;
  };
}

const EXTERNAL_ID_KEYS = ['feishu_id', 'weread_id', 'book_id', 'isbn', 'doc_token', 'wiki_token'];

export interface DuplicateMatchResult {
  canonicalPath: string;
  matchType: 'external_id' | 'fingerprint';
  matchedKey?: string;
}

export function computeBodyFingerprint(body: string): string {
  return body
    .slice(0, 1000)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/[#*`_~\s\r\n]/g, '')
    .toLowerCase();
}

export async function findDuplicateCanonicalDocument(
  app: VaultAppLike,
  targetPath: string,
  targetContent: string,
): Promise<DuplicateMatchResult | null> {
  const targetInspected = inspectFrontmatter(targetContent);
  const targetFm = targetInspected.frontmatter ?? {};
  const targetBodyFingerprint = computeBodyFingerprint(targetInspected.body);
  const targetCleanTitle = targetPath.split('/').pop()?.replace(/\.md$/i, '')
    .replace(FILE_PREFIX_RE, '')
    .replace(SHORT_FILE_PREFIX_RE, '')
    .trim() ?? '';

  // 提取 target 的外部 ID
  const targetIds = new Map<string, string>();
  for (const key of EXTERNAL_ID_KEYS) {
    const val = targetFm[key];
    if (typeof val === 'string' && val.trim()) {
      targetIds.set(key, val.trim());
    }
  }

  const allFiles = app.vault.getMarkdownFiles();
  for (const file of allFiles) {
    if (file.path === targetPath) continue;

    // 只与已有编码的正本文档做认领对比
    const hasCode = FILE_PREFIX_RE.test(file.basename) || SHORT_FILE_PREFIX_RE.test(file.basename);
    let content = '';
    try {
      content = await app.vault.read(file);
    } catch {
      continue;
    }
    const inspected = inspectFrontmatter(content);
    const fm = inspected.frontmatter ?? {};
    const hasYamlCode = typeof fm.编码 === 'string' && fm.编码.trim().length > 0;
    if (!hasCode && !hasYamlCode) continue;

    // 1. 外部 ID 匹配
    for (const [key, targetVal] of targetIds.entries()) {
      const existingVal = fm[key];
      if (typeof existingVal === 'string' && existingVal.trim() === targetVal) {
        return {
          canonicalPath: file.path,
          matchType: 'external_id',
          matchedKey: key,
        };
      }
    }

    // 2. 标题 + 前 1000 字符指纹匹配
    const existingCleanTitle = file.basename
      .replace(FILE_PREFIX_RE, '')
      .replace(SHORT_FILE_PREFIX_RE, '')
      .trim();

    if (targetCleanTitle && targetCleanTitle === existingCleanTitle && targetBodyFingerprint.length > 30) {
      const existingBodyFingerprint = computeBodyFingerprint(inspected.body);
      if (
        existingBodyFingerprint.includes(targetBodyFingerprint.slice(0, 100))
        || targetBodyFingerprint.includes(existingBodyFingerprint.slice(0, 100))
      ) {
        return {
          canonicalPath: file.path,
          matchType: 'fingerprint',
          matchedKey: 'title_and_body_fingerprint',
        };
      }
    }
  }

  return null;
}
