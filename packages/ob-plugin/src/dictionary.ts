/**
 * KnowFlow 4.6 动态外部字典与封闭标签契约。
 *
 * 核心准则：
 * 1. 知识标签固定死：S/X/L/Z/Q/J/D 为封闭法定枚举；
 * 2. 领域（Domain）与类型（Type）可扩展：解耦为动态外部字典；
 * 3. 系统严禁算法私自创造字典外的领域，避免分类漂移与失真。
 */

export const CLOSED_TAGS = Object.freeze(['S', 'X', 'L', 'Z', 'Q', 'J', 'D'] as const);
export type ClosedTag = typeof CLOSED_TAGS[number];

export const DEFAULT_DOMAINS = Object.freeze([
  '媒体', '开发', '国学', '设计', '运营', '商业', '生活', '研究', '个人', '管理',
] as const);

export const DEFAULT_TYPES = Object.freeze([
  '文稿', 'SOP', '字幕', '笔记', '规约', '方案', '清单', '复盘', '台账', '代码',
] as const);

export const DICTIONARY_FILE = '.feishu-sync/dictionary.json';

export interface KnowledgeDictionary {
  domains: string[];
  types: string[];
}

interface VaultAdapterLike {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
}

export async function loadDictionary(adapter?: VaultAdapterLike | null): Promise<KnowledgeDictionary> {
  if (!adapter) {
    return {
      domains: [...DEFAULT_DOMAINS],
      types: [...DEFAULT_TYPES],
    };
  }
  try {
    if (await adapter.exists(DICTIONARY_FILE)) {
      const raw = await adapter.read(DICTIONARY_FILE);
      const parsed = JSON.parse(raw) as Partial<KnowledgeDictionary>;
      const domains = Array.isArray(parsed?.domains) && parsed.domains.length
        ? [...new Set(parsed.domains.map(String).map((s) => s.trim()).filter(Boolean))]
        : [...DEFAULT_DOMAINS];
      const types = Array.isArray(parsed?.types) && parsed.types.length
        ? [...new Set(parsed.types.map(String).map((s) => s.trim()).filter(Boolean))]
        : [...DEFAULT_TYPES];
      return { domains, types };
    }
  } catch (error) {
    console.warn('[KnowFlow] Failed to load custom dictionary, using defaults:', error);
  }
  return {
    domains: [...DEFAULT_DOMAINS],
    types: [...DEFAULT_TYPES],
  };
}

export function isValidDomain(domain: string, dictionary?: KnowledgeDictionary): boolean {
  const allowed = dictionary?.domains ?? DEFAULT_DOMAINS;
  return (allowed as readonly string[]).includes(domain.trim());
}

export function isValidType(type: string, dictionary?: KnowledgeDictionary): boolean {
  const allowed = dictionary?.types ?? DEFAULT_TYPES;
  return (allowed as readonly string[]).includes(type.trim());
}
