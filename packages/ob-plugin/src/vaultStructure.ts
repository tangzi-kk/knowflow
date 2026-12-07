/**
 * KnowFlow Vault 的固定目录边界。
 *
 * 这些规则来自本地 Vault 的 S08 · AI 编程规范：入口目录是稳定的
 * 结构层，不应被自动编码器改名；真正可编码的文件夹从各业务区规定的
 * 层级开始。所有自动、手动和索引入口都应复用本模块，避免出现一处放行
 * 另一处拦截的分叉行为。
 */

export type FixedVaultArea =
  | 'guide'
  | 'input'
  | 'knowledge'
  | 'output'
  | 'attachments'
  | 'other';

/** 当前 Vault 的固定根目录；保留旧名称别名只用于识别，不会主动改名。 */
export const FIXED_ROOTS = Object.freeze({
  guide: ['🧭导引', '🪧导引', '导引'],
  input: ['0️⃣输入'],
  knowledge: ['1️⃣📚知识池', '1️⃣🗃知识池', '1️⃣知识池', '2️⃣🗃知识池'],
  output: ['2️⃣输出', '1️⃣输出'],
  attachments: ['3️⃣附件文件'],
} as const);

export const DEFAULT_INPUT_DIR = '0️⃣输入/💡碎片输入_闪念';

export const PROTECTED_EXTENSIONS = Object.freeze(['.canvas', '.excalidraw.md', '.drawing.md']);

export const CONFLICT_COPY_RE = /(?:\s*\(\d+\)|_conflict|sync-conflict|副本)\.md$/i;
export const UNTITLED_DRAFT_RE = /^(?:未命名|Untitled)(?:\s*\d+)?$/i;

const FIXED_ROOT_BY_NAME = new Map<string, FixedVaultArea>([
  ...FIXED_ROOTS.guide.map((name) => [name, 'guide'] as const),
  ...FIXED_ROOTS.input.map((name) => [name, 'input'] as const),
  ...FIXED_ROOTS.knowledge.map((name) => [name, 'knowledge'] as const),
  ...FIXED_ROOTS.output.map((name) => [name, 'output'] as const),
  ...FIXED_ROOTS.attachments.map((name) => [name, 'attachments'] as const),
]);

/** 归一化相对 Vault 路径；非法路径返回空字符串。 */
export function normalizeStructurePath(path: string): string {
  const raw = String(path ?? '').trim();
  if (!raw || raw === '/') return '';
  if (
    raw.includes('\0')
    || /^\//.test(raw)
    || /^[A-Za-z]:[\\/]/.test(raw)
    || /%(?:2f|5c|00|2e)/i.test(raw)
  ) return '';
  const normalized = raw
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return '';
  return normalized;
}

export function fixedVaultArea(path: string): FixedVaultArea {
  const normalized = normalizeStructurePath(path);
  if (!normalized) return 'other';
  return FIXED_ROOT_BY_NAME.get(normalized.split('/')[0]) ?? 'other';
}

/** 检测是否多端同步冲突副本（熔断过滤） */
export function isConflictCopy(path: string): boolean {
  return CONFLICT_COPY_RE.test(path);
}

/** 检测是否未命名草稿（静默期） */
export function isUntitledDraft(basename: string, content?: string): boolean {
  const cleanName = basename.replace(/\.md$/i, '').trim();
  if (UNTITLED_DRAFT_RE.test(cleanName)) return true;
  if (content !== undefined && content.trim().length === 0) return true;
  return false;
}

/** 检测 Frontmatter 是否声明豁免标记 */
export function hasExemptionFlag(frontmatter?: Record<string, unknown> | null): boolean {
  if (!frontmatter) return false;
  const flag = frontmatter['豁免标记'] ?? frontmatter['豁免'] ?? frontmatter['exempt'] ?? frontmatter['exemption'];
  return flag === true || String(flag).toLowerCase() === 'true';
}

import type { Tag } from '@sync/shared';

/** 导引、附件、白板、画板、隐藏路径和 AGENTS 相关路径永远不进入自动文档编码。 */
export function isAlwaysProtectedPath(path: string): boolean {
  const normalized = normalizeStructurePath(path);
  if (!normalized) return true;
  const lower = normalized.toLowerCase();
  for (const ext of PROTECTED_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment.startsWith('.'))) return true;
  if (segments.some((segment) => /^_?assets$/i.test(segment))) return true;
  if (segments.some((segment) => segment === 'AGENTS' || segment === 'AGENTS.md')) return true;
  if (segments.some((segment) => segment.toLowerCase() === 'excalidraw')) return true;
  if (isConflictCopy(normalized)) return true;
  const area = fixedVaultArea(normalized);
  return area === 'guide' || area === 'attachments';
}

/** 检查新建文件是否位于根目录或禁止散落处 */
export function isScatterDropPath(path: string): boolean {
  const normalized = normalizeStructurePath(path);
  if (!normalized) return false;
  if (isAlwaysProtectedPath(normalized)) return false;

  const segments = normalized.split('/');
  // 1. 根目录下的孤立文档（排除根目录保护文件如 AGENTS.md）
  if (segments.length === 1) return true;

  const area = fixedVaultArea(normalized);
  // 2. 非法一级根目录（不在五大核心区内）
  if (area === 'other') return true;

  // 3. 散落在 0️⃣输入 或 1️⃣📚知识池 根级，未进入二级语义容器的孤立文件
  if ((area === 'input' || area === 'knowledge') && segments.length === 2) {
    return true;
  }

  return false;
}

/** 根据所在容器推断所属协议标签（用于跨区跃迁与容器落点审计） */
export function containerDefaultTag(path: string): Tag | null {
  const normalized = normalizeStructurePath(path);
  if (!normalized) return null;
  const segments = normalized.split('/');
  if (segments.length < 2) return null;
  const container = segments[1];

  if (container.includes('闪念') || container.includes('待筛选')) return 'S';
  if (container.includes('项目')) return 'X';
  if (container.includes('经验') || container.includes('技能')) return 'J';
  if (container.includes('方法') || container.includes('成长')) return 'L';
  if (container.includes('观点') || container.includes('灵感')) return 'Q';
  if (
    container.includes('知识池')
    || container.includes('正财')
    || container.includes('偏财')
    || container.includes('正印')
    || container.includes('偏印')
    || container.includes('正宫')
    || container.includes('伤宫')
  ) {
    return 'Z';
  }
  return null;
}

/**
 * 返回文件夹不能自动/手动编码的原因；undefined 表示允许进入编码预览。
 *
 * - 根目录下一级入口固定，不编码；
 * - 输入、知识池的二级目录是固定语义入口，从三级目录开始编码；
 * - 输出的二级目录可以编码；
 * - 导引和附件整棵目录树保护。
 */
export function folderEncodingBlockedReason(path: string): string | undefined {
  const normalized = normalizeStructurePath(path);
  if (!normalized) return 'Vault 根目录或非法路径不允许编码';
  const segments = normalized.split('/');
  if (isAlwaysProtectedPath(normalized)) {
    const area = fixedVaultArea(normalized);
    if (area === 'guide') return '🪧导引及其全部子目录是固定保护区';
    if (area === 'attachments') return '3️⃣附件文件及其全部子目录是固定保护区';
    if (segments.some((segment) => segment === 'AGENTS' || segment === 'AGENTS.md')) {
      return 'AGENTS 保护路径不允许编码';
    }
    return '隐藏目录及其子目录不允许编码';
  }
  if (segments.length === 1) return 'Vault 一级目录是固定入口，不允许编码';

  const area = fixedVaultArea(normalized);
  if ((area === 'input' || area === 'knowledge') && segments.length < 3) {
    return '输入与知识池的二级目录是固定入口，从三级目录开始编码';
  }
  return undefined;
}

/**
 * 输入与知识池的二级语义入口本身不编码，但它们是目录编码容器。
 * 容器内的三级直接子文件夹才是结构编码对象。
 */
export function isFolderEncodingContainer(path: string): boolean {
  const normalized = normalizeStructurePath(path);
  if (!normalized) return false;
  const segments = normalized.split('/');
  const area = fixedVaultArea(normalized);
  return (area === 'input' || area === 'knowledge') && segments.length === 2;
}

/** 文档自动编码和编码索引共用的保护判断。 */
export function isProtectedDocumentPath(path: string): boolean {
  return isAlwaysProtectedPath(path);
}
