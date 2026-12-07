/**
 * 内容 hash（轻核验）。依据 `00_同步方案设计_v2.md` §6.2 步骤 2。
 * 用 sha256，只 hash 正文（不含 frontmatter 的 sync_* 字段，避免自指）。
 *
 * 跨环境：优先用 Web Crypto API（浏览器 + Node 18+ 都有 globalThis.crypto.subtle），
 * fallback 到 node:crypto（OB 插件 node 环境保险）。
 */

/** 同步版 sha256 hex（仅 Node 环境）。浏览器用 bodyHashAsync。 */
export function bodyHash(body: string): string {
  const canonicalBody = normalizeBodyForHash(body);
  // Node 环境
  try {
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    return createHash('sha256').update(canonicalBody, 'utf8').digest('hex');
  } catch {
    // 浏览器环境无 require，走 async 版（这里同步返回 fallback，调用方应用 async 版）
    return syncFallbackHash(canonicalBody);
  }
}

/**
 * 元数据同步 hash。
 *
 * 正文 hash 不能发现“只改 YAML 编码/标签”的变更。这里单独对用户可见
 * 的知识元数据做稳定规范化，供 pushback 进行三方判断；同步绑定、文档
 * ID 和两个 hash 字段不参与，避免把本地身份字段误当成远端内容。
 */
export function metadataHash(meta: Record<string, unknown>): string {
  const keys = [
    '标签',
    '编码',
    '短编码',
    '输入',
    '日期',
    '日期索引',
    '关键词',
    '概述',
    '评分',
    '评分_显示',
    '状态',
    '索引_知识库',
    '索引_颜色',
    '索引_操作&反馈',
    '索引_块',
    '索引_风险',
    '关联项目',
    '关联文档',
    '关联人物',
  ];
  const canonical: Record<string, unknown> = {};
  for (const key of keys) canonical[key] = normalizeMetadataValue(meta[key]);
  return bodyHash(JSON.stringify(canonical));
}

function normalizeMetadataValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return [...new Set(value.flatMap((item) => splitMetadataItems(item)))].sort();
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  if (value === undefined || value === null) return '';
  const items = splitMetadataItems(value);
  return items.length > 1 ? items.sort() : (items[0] ?? '');
}

function splitMetadataItems(value: unknown): string[] {
  return String(value ?? '')
    .split(/[、,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 异步 sha256 hex（浏览器 + Node 通用）。推荐使用。
 */
export async function bodyHashAsync(body: string): Promise<string> {
  const canonicalBody = normalizeBodyForHash(body);
  const crypto = globalThis.crypto as { subtle?: { digest: (alg: string, data: ArrayBuffer) => Promise<ArrayBuffer> } };
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalBody).buffer as ArrayBuffer);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return syncFallbackHash(canonicalBody);
}

/**
 * 飞书 Markdown 会丢弃图片 alt 文本，而 Obsidian 会保留它。
 * alt 只影响可读性，不是远端资源身份；hash 时统一为空，避免无变化回写被误判。
 */
function normalizeBodyForHash(body: string): string {
  return body
    .replace(/\r\n/g, '\n')
    .replace(
      /!\[[^\]]*\]\(feishu:\/\/([A-Za-z0-9]+)\)/g,
      (_full, token: string) => `![](feishu://${token})`,
    )
    // 飞书 Markdown 导出不带文件末尾换行，Obsidian 文件通常带一个；
    // 末尾空行不属于正文语义，hash 时统一去掉。
    .replace(/\n+$/g, '');
}

/**
 * 简易同步 fallback（非加密级，仅当 crypto API 都不可用时用）。
 * 用 djb2 变种，保证一致性即可（轻核验场景）。
 */
function syncFallbackHash(body: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + 0x9e3779b9), 0x85ebca77);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + '_fallback';
}

/**
 * 比对是否变化。
 * @param current 当前正文 hash
 * @param last 上次同步写入的 sync_hash
 */
export function isChanged(current: string, last?: string): boolean {
  if (!last) return true;
  return current !== last;
}
